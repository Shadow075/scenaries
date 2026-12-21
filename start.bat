@echo off
setlocal
cd /d "%~dp0"

set PORT=8765
set URL=http://localhost:8765

title STOP-VODA (%URL%)

echo ==========================================
echo   STOP-VODA - Shorts Script Generator
echo ==========================================
echo.

powershell -NoProfile -Command "try { Invoke-WebRequest -Uri 'http://localhost:8765' -UseBasicParsing -TimeoutSec 1 | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if %ERRORLEVEL%==0 (
  echo Server is already running. Opening browser...
  start "" "%URL%"
  exit /b 0
)

echo Starting local server at %URL% ...
echo Keep this window open while using the app.
echo.

start "" /min powershell -NoProfile -Command "Start-Sleep -Milliseconds 1000; Start-Process 'http://localhost:8765'"

where python >nul 2>&1
if %ERRORLEVEL%==0 (
  python -m http.server %PORT% --bind 127.0.0.1
  goto end
)

where py >nul 2>&1
if %ERRORLEVEL%==0 (
  py -m http.server %PORT% --bind 127.0.0.1
  goto end
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port %PORT%

:end
echo.
echo Server stopped.
pause
