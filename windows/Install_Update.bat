@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  python -B "install_update.py"
) else (
  py -B "install_update.py"
)
pause
