"""Paired application-layer encryption for LAN and Supabase estimate requests.

The HTTP bridge only forwards ciphertext. Pairing material is never served over
HTTP. Windows DPAPI binds the stored key/replay cache to the current OS user.
"""
import base64
import json
import os
import re
import threading
import time
from pathlib import Path
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

PAIR_FILE = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'Jaan Print' / 'secure-printer-v1.bin'


def encode(data):
    return base64.urlsafe_b64encode(data).decode('ascii').rstrip('=')


def decode(text, maximum):
    if not isinstance(text, str) or len(text) > maximum * 1.4 or not re.fullmatch(r'[A-Za-z0-9_-]*', text):
        raise ValueError('Некорректный защищённый запрос.')
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


def persist(data, path=PAIR_FILE):
    import win32crypt
    protected = win32crypt.CryptProtectData(json.dumps(data).encode('utf-8'), 'JAAN secure printer', None, None, None, 0)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix('.tmp')
    try:
        temp.write_bytes(protected)
        os.replace(temp, path)
    finally:
        if temp.exists():
            temp.unlink()


class SecurePrinter:
    def __init__(self, raw_key, seen=None, save=None, clock=time.time):
        if len(raw_key) != 32:
            raise ValueError('Invalid printer key')
        self.raw_key = raw_key
        self.seen = dict(seen or {})
        self.save = save
        self.clock = clock
        self.lock = threading.Lock()

    @property
    def pairing_code(self):
        return encode(self.raw_key)

    def open(self, packet, action):
        try:
            if not isinstance(packet, dict) or packet.get('format') != 'jaan-print-secure-v1':
                raise ValueError('Подключите защищённую печать в JAAN Print 12.')
            request_id, box = packet.get('id'), packet.get('box')
            if not isinstance(request_id, str) or not re.fullmatch(r'[a-f0-9-]{36}', request_id):
                raise ValueError('Некорректный номер запроса.')
            if not isinstance(box, dict) or box.get('v') != 1:
                raise ValueError('Неверный формат шифрования.')
            iv = decode(box.get('iv'), 12)
            if len(iv) != 12:
                raise ValueError('Некорректный запрос.')
            plain = AESGCM(self.raw_key).decrypt(iv, decode(box.get('ct'), 2200000),
                                               ('jaan-print-v1|' + action + '|' + request_id).encode())
            data = json.loads(plain)
            now = self.clock()
            issued = data.get('issuedAt')
            if data.get('id') != request_id or type(issued) not in (int, float) or not abs(now - issued / 1000) <= 300:
                raise ValueError('Запрос истёк. Проверьте время на телефоне и ПК и отправьте заново.')
            payload = data.get('payload')
            if not isinstance(payload, dict):
                raise ValueError('Некорректный документ.')
            with self.lock:
                self.seen = {key: value for key, value in self.seen.items() if value > now - 900}
                if request_id in self.seen:
                    raise ValueError('Этот запрос уже был принят. Повторная печать заблокирована.')
                self.seen[request_id] = now
                if self.save:
                    self.save({'key': encode(self.raw_key), 'seen': self.seen})
            return payload
        except ValueError:
            raise
        except Exception:
            raise ValueError('Не удалось проверить защищённый запрос. Проверьте ключ подключения.') from None


def load_printer(rotate=False):
    if os.name != 'nt':
        raise RuntimeError('Ключ сервера должен храниться через Windows DPAPI.')
    import win32crypt
    if PAIR_FILE.exists() and not rotate:
        data = json.loads(win32crypt.CryptUnprotectData(PAIR_FILE.read_bytes(), None, None, None, 0)[1])
        raw = decode(data['key'], 32)
    else:
        raw = os.urandom(32)
        data = {'key': encode(raw), 'seen': {}}
        persist(data)
    return SecurePrinter(raw, data.get('seen'), persist)


def bridge_page(action):
    # Contains neither a key nor a decoder for document contents. A modified
    # bridge cannot change the authenticated action or encrypted document.
    from jaan_status import status_page
    if not action:
        raise ValueError('Unsupported action')
    return status_page(action)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--rotate', action='store_true')
    args = parser.parse_args()
    if args.rotate and input('Сменить ключ и отключить все ранее подключённые телефоны? YES: ') != 'YES':
        raise SystemExit(0)
    printer = load_printer(args.rotate)
    print('Ключ подключения (введите в настройках печати JaanPrint):\n' + printer.pairing_code)
