@echo off
setlocal
cd /d "%~dp0"
if not exist .env copy /Y .env.example .env >nul
if not exist node_modules\pdf-parse\package.json call npm ci --no-audit --no-fund
if errorlevel 1 goto failed
node src\server.js --open
if not errorlevel 1 exit /b
:failed
echo.
echo The chat could not start. See the message above.
pause
