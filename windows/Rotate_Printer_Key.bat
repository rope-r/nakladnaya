@echo off
cd /d "%~dp0"
echo Stop JAAN Print Server before changing the key.
where py >nul 2>nul
if errorlevel 1 (
  python jaan_secure_print.py --rotate
) else (
  py jaan_secure_print.py --rotate
)
pause
