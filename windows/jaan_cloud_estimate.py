"""Authenticated Supabase relay for page counts. No remote printing commands.

Run --setup on the print PC once. A separate auth session is protected by
Windows DPAPI under the current Windows user; passwords are never saved.
"""
import argparse
import getpass
import json
import math
import os
import socket
import threading
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

SUPABASE_URL = 'https://omarclpbvtbfoiqouxqj.supabase.co'
SUPABASE_KEY = 'sb_publishable_8pfi7vgJOsKofctflsObjw_RZyP2kLG'
SESSION_FILE = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'Jaan Print' / 'cloud-estimate-session.bin'
GUARD_PORT = 18766


class CloudError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def request_json(path, body=None, token=None, method=None):
    headers = {'apikey': SUPABASE_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    data = json.dumps(body, ensure_ascii=False, allow_nan=False).encode('utf-8') if body is not None else None
    req = Request(SUPABASE_URL + path, data=data, headers=headers, method=method or ('POST' if body is not None else 'GET'))
    try:
        with urlopen(req, timeout=10) as response:
            raw = response.read(3 * 1024 * 1024 + 1)
            if len(raw) > 3 * 1024 * 1024:
                raise CloudError(0, 'Слишком большой ответ облака.')
            return json.loads(raw) if raw else None
    except HTTPError as exc:
        # Never print auth responses, request headers, tokens or passwords.
        status = exc.code
        exc.close()
        if status in (400, 401) and '/auth/' in path:
            raise CloudError(status, 'Облачный вход не выполнен. Повторите настройку под аккаунтом телефона.') from None
        if status in (404, 400) and '/rest/' in path:
            raise CloudError(status, 'Проверьте, выполнен ли SUPABASE_PRINT_ESTIMATE.sql в нужном проекте.') from None
        raise CloudError(status, 'Ошибка облачного расчёта: HTTP ' + str(status)) from None
    except (URLError, TimeoutError, OSError):
        raise CloudError(0, 'Нет соединения с облаком. Повторная попытка будет автоматически.') from None
    except (ValueError, UnicodeError):
        raise CloudError(0, 'Некорректный ответ облака.') from None


def save_session(session):
    import win32crypt
    data = json.dumps(session, ensure_ascii=False, allow_nan=False).encode('utf-8')
    encrypted = win32crypt.CryptProtectData(data, 'JAAN page estimate', None, None, None, 0)
    SESSION_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = SESSION_FILE.with_suffix('.tmp')
    try:
        tmp.write_bytes(encrypted)
        os.replace(tmp, SESSION_FILE)
    finally:
        if tmp.exists():
            tmp.unlink()


def load_session():
    import win32crypt
    data = win32crypt.CryptUnprotectData(SESSION_FILE.read_bytes(), None, None, None, 0)[1]
    session = json.loads(data.decode('utf-8'))
    if not isinstance(session, dict) or not session.get('refresh_token') or not session.get('user', {}).get('id'):
        raise ValueError('Invalid saved session')
    uuid.UUID(session['server_id'])
    return session


def new_session(response, previous=None):
    old = previous or {}
    if not isinstance(response, dict) or not response.get('access_token') or not response.get('refresh_token'):
        raise CloudError(401, 'Не получен сеанс. Проверьте подтверждение почты и повторите настройку.')
    user = response.get('user') or old.get('user')
    if not isinstance(user, dict) or not user.get('id'):
        raise CloudError(401, 'Не получен пользователь облака.')
    if old.get('user', {}).get('id') and old['user']['id'] != user['id']:
        raise CloudError(401, 'Аккаунт облака изменился. Повторите настройку.')
    return {'access_token': response['access_token'], 'refresh_token': response['refresh_token'],
            'expires_at': time.time() + max(0, float(response.get('expires_in', 3600))),
            'user': {'id': user['id'], 'email': user.get('email', '')},
            'server_id': old.get('server_id') or str(uuid.uuid4())}


class CloudClient:
    def __init__(self, session, request=request_json, persist=save_session):
        self.session = session
        self.request = request
        self.persist = persist
        self.pending_persist = False

    def token(self):
        if self.pending_persist:
            self.persist(self.session)
            self.pending_persist = False
        if self.session.get('access_token') and self.session.get('expires_at', 0) > time.time() + 60:
            return self.session['access_token']
        response = self.request('/auth/v1/token?grant_type=refresh_token', {'refresh_token': self.session['refresh_token']})
        # Keep the newly rotated token in memory even if the disk write fails.
        self.session = new_session(response, self.session)
        self.pending_persist = True
        self.persist(self.session)
        self.pending_persist = False
        return self.session['access_token']

    def api(self, path, body=None):
        try:
            return self.request('/rest/v1/' + path, body, token=self.token())
        except CloudError as exc:
            if exc.status != 401:
                raise
            self.session['expires_at'] = 0
            return self.request('/rest/v1/' + path, body, token=self.token())

    def rpc(self, name, body):
        return self.api('rpc/' + name, body)


def acquire_guard():
    guard = socket.socket()
    try:
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            guard.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        guard.bind(('127.0.0.1', GUARD_PORT))
        return guard
    except OSError:
        guard.close()
        raise RuntimeError('Сначала остановите JAAN Print Server и другие окна настройки облачного расчёта.') from None


def validate_invoice(inv):
    if not isinstance(inv, dict) or not isinstance(inv.get('items'), list) or not 1 <= len(inv['items']) <= 1000:
        raise ValueError('Накладная должна содержать от 1 до 1000 позиций.')
    if len(json.dumps(inv, ensure_ascii=False, allow_nan=False).encode('utf-8')) > 2 * 1024 * 1024:
        raise ValueError('Накладная слишком большая.')
    total = 0.0
    for item in inv['items']:
        if not isinstance(item, dict) or not str(item.get('name') or '').strip():
            raise ValueError('В накладной есть позиция без названия.')
        try:
            qty = float(str(item.get('qty', '')).replace(' ', '').replace(',', '.'))
            price = float(str(item.get('price', '')).replace(' ', '').replace(',', '.'))
        except (ValueError, TypeError):
            raise ValueError('Проверьте количество и цену в накладной.') from None
        if not math.isfinite(qty) or not math.isfinite(price) or qty <= 0 or price < 0:
            raise ValueError('Проверьте количество и цену в накладной.')
        total += qty * price
    if not math.isfinite(total):
        raise ValueError('Сумма накладной слишком большая.')
    return inv


class EstimateWorker:
    def __init__(self, client, describe, estimate, log=print):
        self.client = client
        self.describe = describe
        self.estimate = estimate
        self.log = log
        self.stop_event = threading.Event()
        self.thread = None
        self.guard = None
        self.last_heartbeat = 0
        self.last_error = None

    def heartbeat(self):
        info = self.describe()
        self.client.rpc('jaan_estimate_heartbeat', {
            'p_server_id': self.client.session['server_id'], 'p_name': socket.gethostname(),
            'p_addresses': info['addresses'], 'p_printer': info.get('printer', ''),
            'p_ready': bool(info.get('ready')), 'p_error': info.get('error', '')[:300]})
        self.last_heartbeat = time.monotonic()
        return info

    def process(self, job):
        if job.get('owner_id') != self.client.session['user']['id'] or job.get('server_id') != self.client.session['server_id']:
            raise ValueError('Получен запрос другого аккаунта или компьютера.')
        result, error = None, ''
        try:
            result = self.estimate(job.get('invoice'))
            if not isinstance(result, dict) or any(type(result.get(p)) is not int or result[p] < 1 for p in ('A5', 'A4')):
                raise ValueError('Принтер вернул неверное число листов.')
        except Exception as exc:
            error = 'Не удалось рассчитать: ' + str(exc)[:250]
        self.client.rpc('jaan_estimate_finish', {'p_id': job['id'], 'p_server_id': self.client.session['server_id'],
            'p_claim_token': job['claim_token'], 'p_result': result if not error else None, 'p_error': error})

    def tick(self):
        if time.monotonic() - self.last_heartbeat >= 20:
            self.heartbeat()
        jobs = self.client.rpc('jaan_estimate_claim', {'p_server_id': self.client.session['server_id']})
        if jobs:
            self.process(jobs[0])
        return bool(jobs)

    def run(self):
        delay = 0
        try:
            while not self.stop_event.wait(delay):
                try:
                    busy = self.tick()
                    if self.last_error is not False:
                        self.log('Облачный расчёт листов подключён.')
                    self.last_error = False
                    delay = 0.2 if busy else 4
                except Exception as exc:
                    message = str(exc) if isinstance(exc, CloudError) else 'Проверьте настройку облачного расчёта на ПК.'
                    if message != self.last_error:
                        self.log(message)
                    self.last_error = message
                    delay = 10
        finally:
            if self.guard:
                self.guard.close()
                self.guard = None

    def start(self):
        self.guard = acquire_guard()
        self.thread = threading.Thread(target=self.run, name='JAAN-page-estimate-cloud', daemon=True)
        self.thread.start()
        return self

    def close(self):
        self.stop_event.set()
        if self.thread:
            self.thread.join(timeout=1)


def start_worker(describe, estimate, log=print):
    if not SESSION_FILE.exists():
        log('Облачный расчёт не настроен. Для подключения запустите Setup_Cloud_Estimate.bat.')
        return None
    try:
        return EstimateWorker(CloudClient(load_session()), describe, estimate, log).start()
    except Exception:
        log('Не удалось открыть сеанс облачного расчёта. Повторите Setup_Cloud_Estimate.bat под текущим пользователем Windows.')
        return None


def setup():
    print('Подключение фонового расчёта листов JAAN Print.')
    print('Сначала выполните SUPABASE_PRINT_ESTIMATE.sql в проекте Supabase.')
    print('Введите тот же облачный аккаунт, который используется в JAAN Print на телефоне.')
    with acquire_guard():
        email = input('Почта: ').strip()
        password = getpass.getpass('Пароль (символы не отображаются): ')
        if not email or not password:
            raise ValueError('Введите почту и пароль.')
        response = request_json('/auth/v1/token?grant_type=password', {'email': email, 'password': password})
        password = None
        previous = None
        if SESSION_FILE.exists():
            try:
                old = load_session()
                if old['user']['id'] == response.get('user', {}).get('id'):
                    previous = old
            except Exception:
                pass
        session = new_session(response, previous)
        client = CloudClient(session)
        client.api('jaan_estimate_servers?select=id&limit=0')
        save_session(session)
    print('Готово. Пароль не сохранён. Теперь запустите JAAN Print Server.bat.')
    print('Дождитесь строки «Облачный расчёт листов подключён», затем откройте печать на телефоне.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--setup', action='store_true')
    args = parser.parse_args()
    if args.setup:
        try:
            setup()
        except (Exception, KeyboardInterrupt) as exc:
            print(str(exc) if isinstance(exc, (CloudError, ValueError, RuntimeError)) else 'Настройка не завершена. Проверьте интернет, pywin32 и повторите попытку.')
            raise SystemExit(1)
    else:
        parser.print_help()
