"""Stable Windows bootstrap. Only the signed server runtime is hot-swapped."""
import hashlib
import io
import json
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
from urllib.request import Request, urlopen
import zipfile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

ROOT = Path(__file__).resolve().parent
BASE = '13.1.0'
REPO = 'rope-r/nakladnaya'
PUBLIC_KEY = bytes.fromhex('c7ffd4ab531370f9d9bddc78c63774d067f03238440d70221ceb9f17e75912c3')
RUNTIME = ('jaan_print_server.py', 'jaan_catalog_pdf.py', 'jaan_cloud_estimate.py',
           'jaan_secure_print.py', 'jaan_status.py')
FILENAME = 'JAAN-Print-Windows.zip'
INTERVAL = 6 * 3600
INSTALL_ID = hashlib.sha256(os.path.normcase(str(ROOT)).encode()).hexdigest()[:16]
STATE = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'Jaan Print' / 'versions' / INSTALL_ID


def number(version):
    if not re.fullmatch(r'(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}', version, re.ASCII):
        raise ValueError('Invalid stable version')
    return tuple(map(int, version.split('.')))


def get(url, limit):
    request = Request(url, headers={'User-Agent': 'JAAN-Print-Updater', 'Cache-Control': 'no-cache'})
    with urlopen(request, timeout=15) as response:
        if not response.url.startswith('https://'):
            raise ValueError('HTTPS required')
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError('Download too large')
    return data


def latest():
    release = json.loads(get(f'https://api.github.com/repos/{REPO}/releases/latest', 512_000))
    tag = release['tag_name']
    if release['draft'] or release['prerelease'] or not tag.startswith('v'):
        raise ValueError('Not a stable release')
    number(tag[1:])
    return tag[1:]


def verify(files, version):
    number(version)
    manifest = files['manifest.json']
    Ed25519PublicKey.from_public_bytes(PUBLIC_KEY).verify(files['manifest.sig'], manifest)
    meta = json.loads(manifest)
    if meta['version'] != version or meta['product'] != 'jaan-win-v1':
        raise ValueError('Unexpected package version or product')
    for name in RUNTIME:
        if hashlib.sha256(files[name]).hexdigest() != meta['sha256'][name]:
            raise ValueError('Invalid file: ' + name)
        compile(files[name], name, 'exec')
    if f"APP_VERSION = '{version}'".encode() not in files[RUNTIME[0]]:
        raise ValueError('Unexpected server version')


def unpack(data, version):
    # No extractall or remote filenames. The ZIP can also contain one-time setup tools.
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        files = {}
        for name in (*RUNTIME, 'manifest.json', 'manifest.sig'):
            if archive.getinfo(name).file_size > 1_000_000:
                raise ValueError('Oversized update file')
            files[name] = archive.read(name)
    verify(files, version)
    return files


def download(version):
    number(version)
    path = f'dist/{FILENAME}'
    try:
        data = get(f'https://raw.githubusercontent.com/{REPO}/v{version}/{path}', 4_000_000)
    except OSError:
        data = get(f'https://rope-r.github.io/nakladnaya/{path}', 4_000_000)
    return unpack(data, version)


def atomic(path, data):
    tmp = path.with_suffix('.tmp')
    with tmp.open('wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(tmp, path)


def folder(version):
    number(version)
    return ROOT if version == BASE else STATE / version


def validate_install(version):
    path = folder(version)
    if path == ROOT:
        return
    names = (*RUNTIME, 'manifest.json', 'manifest.sig')
    if set(p.name for p in path.iterdir()) != set(names):
        raise ValueError('Unexpected content in runtime folder')
    verify({n: (path / n).read_bytes() for n in names}, version)


def stage(version):
    files = download(version)
    path = folder(version)
    if path == ROOT:
        raise ValueError('Refusing to overwrite bootstrap')
    if not path.exists():
        with tempfile.TemporaryDirectory(dir=STATE) as tmp:
            for name, data in files.items():
                (Path(tmp) / name).write_bytes(data)
            # Rename an entirely staged version on the same volume.
            os.replace(tmp, path)
    validate_install(version)


def read_marker(name):
    try:
        return (STATE / name).read_text('ascii').strip()
    except (OSError, UnicodeError):
        return ''


def installed(name):
    version = read_marker(name)
    try:
        if version and number(version) > number(BASE):
            validate_install(version)
            return version
    except Exception as exc:
        print('Invalid installed update:', type(exc).__name__)
    return BASE


def selected():
    return installed('current')


def log(text):
    print('[JAAN Update]', text, flush=True)
    try:
        atomic(STATE / 'status', text.encode('utf-8'))
    except OSError:
        pass


def check(current, manual=False):
    version = latest()
    if number(version) <= number(current):
        log('Установлена актуальная версия ' + current)
        return
    if not manual and read_marker('failed') == version:
        log('После отката оставлена версия ' + current)
        return
    stage(version)
    log('Проверена версия ' + version + '. Завершаем текущие задания.')
    return version


def monitor(current, pending, stop):
    next_check = 0
    while not stop.is_set():
        manual = (STATE / 'check').is_file()
        if manual or time.monotonic() >= next_check:
            try:
                if manual:
                    (STATE / 'check').unlink()
                version = check(current, manual)
                if version:
                    pending.put(version)
                    return
            except Exception as exc:
                log(f'Обновление недоступно ({type(exc).__name__}). Работает версия {current}.')
            next_check = time.monotonic() + INTERVAL
        stop.wait(2)


def start_trial(version, session, timeout=45):
    # A trial cannot accept jobs until the parent acknowledges successful bind.
    validate_install(version)
    env = dict(os.environ, JAAN_HOME=str(ROOT), JAAN_SESSION=str(session))
    cmd = [sys.executable, '-B', '-u', str(folder(version) / RUNTIME[0])]
    child = subprocess.Popen(cmd, cwd=ROOT, env=env)
    try:
        until = time.monotonic() + timeout
        while child.poll() is None and time.monotonic() < until:
            if (session / 'ready').is_file():
                if (session / 'ready').read_text('ascii') != version:
                    raise ValueError('Wrong server version')
                if version != BASE and read_marker('current') != version:
                    atomic(STATE / 'previous', selected().encode('ascii'))
                    atomic(STATE / 'current', version.encode('ascii'))
                (session / 'serve').touch()
                return child
            time.sleep(.15)
        raise RuntimeError('Server failed to start')
    except BaseException:
        if child.poll() is None and not (session / 'serve').exists():
            child.terminate()
            child.wait()
        raise


def run_server(version, session):
    process = start_trial(version, session)
    log('Запущена версия ' + version)
    stop, pending = threading.Event(), queue.Queue()
    thread = threading.Thread(target=monitor, args=(version, pending, stop), daemon=True)
    thread.start()
    try:
        while process.poll() is None:
            try:
                candidate = pending.get(timeout=1)
            except queue.Empty:
                continue
            # The server stops accepting connections and drains its handler threads.
            try:
                (session / 'drain').touch()
            except OSError:
                log('Не удалось запланировать перезапуск. Текущий сервер продолжает работу.')
                continue
            if process.wait() == 42:
                return candidate
            break
        if process.returncode == 0:
            return None
        raise RuntimeError(f'Server exited ({process.returncode})')
    finally:
        stop.set()


def supervise():
    try:
        STATE.mkdir(parents=True, exist_ok=True)
    except OSError:
        print('Update storage unavailable. Running the bundled version.')
        return subprocess.call([sys.executable, '-B', '-u', str(ROOT / RUNTIME[0])], cwd=ROOT)
    current = selected()
    previous = installed('previous')
    if number(previous) >= number(current):
        previous = BASE
    while current:
        try:
            with tempfile.TemporaryDirectory() as tmp:
                candidate = run_server(current, Path(tmp))
            previous, current = current, candidate
        except Exception as exc:
            log(f'Ошибка запуска {current} ({type(exc).__name__}). Возврат к {previous}.')
            if current != previous:
                try:
                    atomic(STATE / 'failed', current.encode('ascii'))
                    atomic(STATE / 'current', previous.encode('ascii'))
                except OSError:
                    pass
                current, previous = previous, BASE
            time.sleep(3)
    return 0


if __name__ == '__main__':
    STATE.mkdir(parents=True, exist_ok=True)
    (STATE / 'check').touch()
    print('Проверка запрошена. Результат появится в окне JAAN Print Server.')
    print('Если сервер выключен, запустите JAAN Print Server.bat.')
