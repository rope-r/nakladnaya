@echo off
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  python jaan_secure_print.py
) else (
  py jaan_secure_print.py
)
pause
