@echo off
setlocal
cd /d "%~dp0"
title JAAN Print Server

echo ================================================
echo JAAN PRINT SERVER - AUTO UPDATE AND RECOVERY
echo ================================================
echo.

where py >nul 2>nul
if not errorlevel 1 goto use_py
where python >nul 2>nul
if not errorlevel 1 goto use_python

echo ERROR: Python was not found.
pause
exit /b 1

:use_py
set "PY=py"
goto python_ready
:use_python
set "PY=python"

:python_ready
%PY% -c "import win32print, win32ui; import PIL; import zeroconf; from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey" >nul 2>nul
if not errorlevel 1 goto modules_ready

echo Installing required Python modules...
%PY% -m pip install --user pywin32 pillow zeroconf "cryptography>=3.4"
if errorlevel 1 (
  echo ERROR: Failed to install required modules.
  pause
  exit /b 1
)

:modules_ready
%PY% -c "import pypdfium2" >nul 2>nul
if not errorlevel 1 goto catalogue_pdf_ready
echo Installing PDF catalogue support...
%PY% -m pip install --user "pypdfium2>=5,<6"
if errorlevel 1 echo WARNING: PDF catalogue printing is unavailable. Invoice printing will still start.
:catalogue_pdf_ready
echo Starting JAAN Print Server...
echo Keep this window open while printing.
echo.
%PY% -B -u "%~dp0jaan_start.py"
if errorlevel 1 pause
exit /b
