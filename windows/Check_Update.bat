@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  python -B "jaan_update.py"
) else (
  py -B "jaan_update.py"
)
pause
