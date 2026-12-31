"""Generate or check the offline manifest from the exact files being published."""
from pathlib import Path
import argparse
import ast
import base64
import hashlib
import json
import re
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]


def generate(source):
    assets = ast.literal_eval(re.search(r'^const ASSETS=(\[.*?\]);', source, re.M | re.S)[1])
    integrity = {}
    for asset in assets:
        url = urlsplit(asset)
        if not asset.startswith('./') or '..' in Path(url.path).parts or url.fragment:
            raise ValueError(f'Expected a relative asset: {asset}')
        if asset in integrity:
            raise ValueError(f'Duplicate URL: {asset}')
        path = ROOT / (url.path.removeprefix('./') or 'index.html')
        digest = hashlib.sha256(path.read_bytes()).digest()
        integrity[asset] = 'sha256-' + base64.b64encode(digest).decode('ascii')
    replacement = 'const INTEGRITY=' + json.dumps(integrity, indent=2) + ';'
    result, count = re.subn(r'^const INTEGRITY=\{.*?^\};', replacement, source, flags=re.M | re.S)
    if count != 1 or not integrity:
        raise ValueError('Missing or invalid offline manifest')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Fail if sw.js is out of date')
    options = parser.parse_args()
    worker = ROOT / 'sw.js'
    original = worker.read_text(encoding='utf-8')
    updated = generate(original)
    if updated != original:
        if options.check:
            raise SystemExit('Run python3 .github/tools/offline.py before publishing')
        worker.write_bytes(updated.encode('utf-8'))
    print('Offline manifest is up to date')
