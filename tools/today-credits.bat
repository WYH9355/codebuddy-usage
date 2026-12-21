@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install Node.js 14+ and add it to PATH.
  if /i not "%~1"=="--no-pause" pause
  exit /b 1
)

node "%~dp0today-credits.js" %*
set "rc=%ERRORLEVEL%"
echo.
if /i not "%~1"=="--no-pause" (
  echo Press any key to close...
  pause >nul
)
exit /b %rc%
