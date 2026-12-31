"""Create the deterministic Windows release with an offline Ed25519 key."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import zipfile

from cryptography.hazmat.primitives.serialization import load_pem_private_key

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'windows'))
import jaan_update as update
from install_update import TOOLS, SETTINGS

NAMES = (*update.RUNTIME, *TOOLS, *SETTINGS, 'Install_Update.bat', 'install_update.py',
         'Install_Autostart.bat', 'Remove_Autostart.bat', 'Printer_Key.bat',
         'Rotate_Printer_Key.bat', 'Setup_Cloud_Estimate.bat', 'autostart.ps1')
DEST = ROOT / 'dist' / update.FILENAME


def source_files():
    files = {}
    for name in NAMES:
        contents = (ROOT / 'windows' / name).read_bytes().replace(b'\r\n', b'\n')
        if name.endswith(('.bat', '.ps1')):
            contents = contents.replace(b'\n', b'\r\n')
        files[name] = contents
    meta = dict(product='jaan-win-v1', version=update.BASE, sha256={
        n: hashlib.sha256(raw).hexdigest() for n, raw in files.items()
    })
    files['manifest.json'] = json.dumps(meta, sort_keys=True, indent=2).encode('ascii')
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--key', type=Path)
    mode.add_argument('--check', action='store_true')
    args = parser.parse_args()
    files = source_files()
    if args.key:
        key = load_pem_private_key(args.key.read_bytes(), password=None)
        files['manifest.sig'] = key.sign(files['manifest.json'])
        update.verify(files, update.BASE)
        DEST.parent.mkdir(exist_ok=True)
        with zipfile.ZipFile(DEST, 'w') as archive:
            for n, data in files.items():
                archive.writestr(zipfile.ZipInfo(n), data, compress_type=zipfile.ZIP_DEFLATED)
    update.unpack(DEST.read_bytes(), update.BASE)
    with zipfile.ZipFile(DEST) as archive:
        if set(archive.namelist()) != set(files) | {'manifest.sig'}:
            raise ValueError('Unexpected files in ZIP')
        for name, contents in files.items():
            if archive.read(name) != contents:
                raise ValueError('Regenerate ZIP: ' + name)
    print(update.BASE, DEST.name, hashlib.sha256(DEST.read_bytes()).hexdigest())


if __name__ == '__main__':
    main()
