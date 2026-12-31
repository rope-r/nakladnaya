@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>nul
if not errorlevel 1 (
  set "JAAN_PY=py"
) else (
  where python >nul 2>nul
  if errorlevel 1 (
    echo Python not found. Install Python or run JAAN Print Server.bat first.
    pause
    exit /b 1
  )
  set "JAAN_PY=python"
)
%JAAN_PY% -c "import win32crypt" >nul 2>nul
if errorlevel 1 (
  echo Run JAAN Print Server.bat once to install dependencies, then stop it.
  pause
  exit /b 1
)
%JAAN_PY% -X utf8 "%~dp0jaan_cloud_estimate.py" --setup
pause
