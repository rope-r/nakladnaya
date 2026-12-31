"""Run with python -B -m unittest discover -s .github/tests. No Windows device needed."""
import ast
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
import zipfile

from cryptography.exceptions import InvalidSignature

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'windows'))
import jaan_update as u
import install_update as installer


class UpdateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.zip = ROOT / 'dist' / u.FILENAME
        state = patch.object(u, 'STATE', self.state)
        state.start()
        self.addCleanup(state.stop)

    def test_only_stable_versions(self):
        self.assertGreater(u.number('13.10.0'), u.number('13.9.9'))
        for value in ('../14.0.0', '14.2.0-rc', '01.1.1', '14.2', 'v14.2.0'):
            with self.assertRaises(ValueError):
                u.number(value)
        with patch.object(u, 'get', return_value=json.dumps(dict(tag_name='v14.0.0', draft=False, prerelease=True))):
            with self.assertRaises(ValueError):
                u.latest()
        with patch.object(u, 'latest', return_value='13.0.2'), patch.object(u, 'download') as dl:
            self.assertIsNone(u.check(u.BASE))
            dl.assert_not_called()

    def test_offline(self):
        stop = threading.Event()

        def no_connection():
            stop.set()
            raise OSError()

        with patch.object(u, 'latest', side_effect=no_connection):
            pending = u.queue.Queue()
            u.monitor(u.BASE, pending, stop)
            self.assertTrue(pending.empty())
            self.assertEqual(u.selected(), u.BASE)

    def test_signature_and_hash(self):
        files = u.unpack(self.zip.read_bytes(), u.BASE)
        with self.assertRaises(ValueError):
            u.verify(files, '99.0.0')
        files[u.RUNTIME[0]] += b'#CHANGED'
        with self.assertRaises(ValueError):
            u.verify(files, u.BASE)
        files['manifest.json'] += b' '
        with self.assertRaises(InvalidSignature):
            u.verify(files, u.BASE)

    def test_stage_accepts_real_package_only_and_preserves_base(self):
        version = u.BASE
        with patch.object(u, 'BASE', '13.0.2'), patch.object(u, 'get', return_value=self.zip.read_bytes()):
            u.stage(version)
            self.assertEqual(u.selected(), '13.0.2')
            self.assertFalse((u.folder(version) / 'startup_config.json').exists())
            u.atomic(self.state / 'current', version.encode())
            self.assertEqual(u.selected(), version)
            (u.folder(version) / 'jaan_status.py').write_bytes(b'changed')
            self.assertEqual(u.selected(), '13.0.2')

    def test_rollback_and_suppress_failed_release(self):
        seen = []

        def trial(version, session):
            seen.append(version)
            if len(seen) == 1:
                return '99.0.0'
            if len(seen) == 2:
                raise RuntimeError()

        with patch.object(u, 'run_server', trial), patch.object(time, 'sleep'):
            u.supervise()
        self.assertEqual(seen, [u.BASE, '99.0.0', u.BASE])
        self.assertEqual(u.selected(), u.BASE)
        with patch.object(u, 'latest', return_value='99.0.0'), patch.object(u, 'stage') as stage:
            self.assertIsNone(u.check(u.BASE))
            stage.assert_not_called()
            self.assertEqual(u.check(u.BASE, manual=True), '99.0.0')

    def test_installer_preserves_settings_and_recovers_after_io_failure(self):
        src, dest = self.state / 'new', self.state / 'old'
        dest.mkdir()
        with zipfile.ZipFile(self.zip) as package:
            package.extractall(src)
        for name in ('jaan_print_server.py', installer.LAUNCHER, *installer.SETTINGS, 'saved.xlsx'):
            (dest / name).write_bytes(b'original')
        replace = os.replace

        def fail(file, target):
            if target.name == installer.LAUNCHER:
                raise OSError()
            replace(file, target)

        with patch.object(u, 'ROOT', src):
            with patch.object(os, 'replace', fail), self.assertRaises(OSError):
                installer.install(dest)
            self.assertEqual((dest / 'jaan_print_server.py').read_bytes(), b'original')
            self.assertFalse((dest / 'jaan_update.py').exists())
            backup = installer.install(dest)
        self.assertEqual((backup / installer.LAUNCHER).read_bytes(), b'original')
        for n in (*installer.SETTINGS, 'saved.xlsx'):
            self.assertEqual((dest / n).read_bytes(), b'original')
        for n in (*u.RUNTIME, *installer.TOOLS):
            self.assertEqual((dest / n).read_bytes(), (src / n).read_bytes())

    def test_running_job_drains_before_exit(self):
        # Only the actual HTTP lifecycle is needed. The printer driver runs on Windows.
        tree = ast.parse((u.ROOT / 'jaan_print_server.py').read_text('utf-8'))
        node = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'RobustHTTPServer')
        ns = dict(globals(), APP_VERSION=u.BASE)
        exec(compile(ast.Module(body=[node], type_ignores=[]), '<server>', 'exec'), ns)
        busy, done = threading.Event(), threading.Event()

        class Job(BaseHTTPRequestHandler):
            def do_POST(self):
                busy.set()
                done.wait(8)
                self.request.sendall(b'completed')

        server = ns['RobustHTTPServer'](('127.0.0.1', 0), Job)

        def serve():
            with server:
                server.serve(self.state)

        (self.state / 'serve').touch()
        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        with socket.create_connection(server.server_address, timeout=10) as client:
            client.sendall(b'POST /print HTTP/1.0\r\n\r\n')
            self.assertTrue(busy.wait(5))
            (self.state / 'drain').touch()
            thread.join(1.5)
            self.assertTrue(server.draining)
            self.assertTrue(thread.is_alive())
            done.set()
            self.assertEqual(client.recv(64), b'completed')
        thread.join(5)
        self.assertFalse(thread.is_alive())

    def test_subprocess_handshake_and_failed_trial(self):
        session = self.state / 'session'
        session.mkdir()
        template = self.state / u.RUNTIME[0]
        template.write_text("""import os, time
from pathlib import Path
session = Path(os.environ['JAAN_SESSION'])
(session / 'ready').write_text('""" + u.BASE + """')
while not (session / 'serve').exists():
    time.sleep(.02)
(session / 'started').touch()
""", encoding='ascii')
        with patch.object(u, 'ROOT', self.state):
            child = u.start_trial(u.BASE, session, timeout=5)
            self.assertEqual(child.wait(timeout=5), 0)
            self.assertTrue((session / 'started').is_file())
            bad = self.state / 'failed-trial'
            bad.mkdir()
            template.write_text("raise SystemExit(1)", encoding='ascii')
            with self.assertRaises(RuntimeError):
                u.start_trial(u.BASE, bad, timeout=5)
            self.assertFalse((bad / 'serve').exists())
            self.assertEqual(u.selected(), u.BASE)
