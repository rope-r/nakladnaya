"""Static checks for the installed web app, without a network or a browser."""
import ast
import json
import re
import subprocess
import sys
import unittest
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = []
        self.labels = []
        self.assets = []
        self.feed((ROOT / path).read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.append(attrs["id"])
        if tag == "label" and "for" in attrs:
            self.labels.append(attrs["for"])
        if tag in {"script", "link"}:
            src = attrs.get("src") or attrs.get("href")
            if src:
                self.assets.append(src)


class WebRelease(unittest.TestCase):
    def test_assets_and_field_labels(self):
        worker = (ROOT / "sw.js").read_text(encoding="utf-8")
        assets = set(ast.literal_eval(re.search(r"^const ASSETS=(\[.*?\]);", worker, re.M | re.S)[1]))
        for name in ("index.html", "app.html"):
            with self.subTest(page=name):
                doc = Page(name)
                self.assertEqual(len(doc.ids), len(set(doc.ids)))
                self.assertFalse(set(doc.labels) - set(doc.ids))
                for path in [name, *doc.assets]:
                    self.assertIn("./" + path.removeprefix("./"), assets)
        manifest = json.loads((ROOT / "manifest.webmanifest").read_text(encoding="utf-8"))
        self.assertIn(manifest["start_url"], assets)
        for icon in manifest["icons"]:
            self.assertIn("./" + icon["src"].removeprefix("./"), assets)
        subprocess.run([sys.executable, str(ROOT / ".github/tools/offline.py"), "--check"], check=True)

    def test_web_version_is_consistent(self):
        app = (ROOT / "app.html").read_text(encoding="utf-8")
        version = re.search(r"const APP_VERSION='(\d+\.\d+\.\d+)'", app)[1]
        self.assertIn("v" + version + "</small>", app)
        self.assertIn("vault.css?v=" + version, (ROOT / "index.html").read_text(encoding="utf-8"))
        self.assertIn("version:'" + version + "'", (ROOT / "vault-store.js").read_text(encoding="utf-8"))
        self.assertIn("jaan-v" + version.replace(".", "-") + "-", (ROOT / "sw.js").read_text(encoding="utf-8"))
