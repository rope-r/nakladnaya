"""One-time upgrade of an existing JAAN Print Server folder."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import tempfile

import jaan_update as update

LAUNCHER = 'JAAN Print Server.bat'
TOOLS = ('jaan_start.py', 'jaan_update.py', LAUNCHER, 'Check_Update.bat')
SETTINGS = ('printer_name.txt', 'startup_config.json')


def existing_folder():
    # Resolve the current user's shortcut without changing its target or arguments.
    try:
        import win32com.client
        from win32com.shell import shell, shellcon
        startup = Path(shell.SHGetFolderPath(0, shellcon.CSIDL_STARTUP, None, 0))
        wsh = win32com.client.Dispatch('WScript.Shell')
        for link in sorted(startup.glob('*.lnk'), key=lambda p: p.name != 'JAAN Print.lnk'):
            target = Path(wsh.CreateShortcut(str(link)).TargetPath)
            if target.name.lower() == LAUNCHER.lower() and target.is_file():
                return target.parent
    except Exception:
        pass
    return None


def install(target):
    source = update.ROOT
    if target.resolve() == source.resolve():
        raise ValueError('Укажите прежнюю папку сервера, а не распакованный архив.')
    for name in (LAUNCHER, 'jaan_print_server.py'):
        if not (target / name).is_file():
            raise ValueError('Не найдена прежняя установка JAAN Print Server.')
    names = (*update.RUNTIME, *TOOLS, *(n for n in SETTINGS if not (target / n).exists()))
    files = {n: (source / n).read_bytes() for n in (*names, 'manifest.json', 'manifest.sig')}
    update.verify(files, update.BASE)
    hashes = json.loads(files['manifest.json'])['sha256']
    for name in names:
        if hashes[name] != hashlib.sha256(files[name]).hexdigest():
            raise ValueError('Повреждён файл ' + name)
    backup = Path(tempfile.mkdtemp(prefix='backup-', dir=target))
    for name in names:
        if (target / name).exists():
            shutil.copy2(target / name, backup / name)
    replaced = []
    try:
        with tempfile.TemporaryDirectory(dir=target) as tmp:
            for name in names:
                file = Path(tmp) / name
                file.write_bytes(files[name])
                os.replace(file, target / name)
                replaced.append(name)
    except Exception:
        for name in reversed(replaced):
            if (backup / name).is_file():
                shutil.copy2(backup / name, target / name)
            else:
                (target / name).unlink()
        raise
    return backup


def main():
    print('Закройте JAAN Print Server после окончания печати.')
    target = existing_folder()
    if not target:
        path = input('Перетащите сюда папку прежнего сервера и нажмите Enter: ').strip().strip('"')
        if not path:
            return
        target = Path(path)
    print('Папка сервера:', target)
    if input('Установить обновление? [Y/N] ').strip().lower() not in ('y', 'д'):
        return
    with socket.socket() as guard, socket.socket() as port:
        try:
            guard.bind(('127.0.0.1', 18765))
            port.bind(('127.0.0.1', 8765))
        except OSError:
            raise RuntimeError('Сервер уже работает. Закройте его и повторите установку.')
        backup = install(target)
    print('Резервная копия:', backup)
    print('Обновлено. Ярлык автозапуска сохранён.')
    os.startfile(str(target / LAUNCHER))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Ошибка установки:', type(error).__name__, error)
        raise SystemExit(1)
