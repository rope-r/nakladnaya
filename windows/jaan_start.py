"""Local launcher. No router credentials or unverified reboot commands are used."""
import json
import socket
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent

def wait_for_network(host, seconds, probe=None, sleep=time.sleep, clock=time.monotonic):
    def connect():
        try:
            with socket.create_connection((host, 80), timeout=2):
                return True
        except OSError:
            return False
    probe = probe or connect
    deadline = clock() + seconds
    while True:
        if probe():
            return True
        if clock() >= deadline:
            return False
        sleep(min(2, max(0, deadline-clock())))

def main():
    # Prevent repeated login shortcuts/manual launches from opening duplicate servers.
    guard = socket.socket()
    try:
        guard.bind(('127.0.0.1', 18765))
    except OSError:
        print('JAAN launcher is already running.', flush=True)
        return 0
    try:
        with socket.create_connection(('127.0.0.1', 8765), timeout=1):
            print('Port 8765 is already in use. Server not started twice.', flush=True)
            return 0
    except OSError:
        pass
    try:
        cfg = json.loads((ROOT/'startup_config.json').read_text(encoding='utf-8-sig'))
        if not isinstance(cfg, dict):
            raise ValueError('Expected a JSON object')
        host = str(cfg.get('router_host', '192.168.31.1'))
        seconds = max(0, min(600, int(cfg.get('wait_seconds',120))))
    except (ValueError, TypeError, OverflowError, OSError) as exc:
        print('Invalid startup_config.json:', exc, flush=True)
        return 1
    if cfg.get('reboot_enabled'):
        print('Router reboot is NOT configured. No reboot command will be sent.', flush=True)
    print(f'Waiting up to {seconds}s for local network ({host})...', flush=True)
    if not wait_for_network(host, seconds):
        print('Router unavailable. Starting local server; connect to the work network when available.', flush=True)
    # The router wait runs only once, not on each server recovery.
    from jaan_update import supervise
    return supervise()

if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
