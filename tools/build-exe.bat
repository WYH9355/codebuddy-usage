@echo off
setlocal
cd /d "%~dp0"

set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" goto :nocsc

"%CSC%" /nologo /target:winexe /optimize+ /platform:anycpu /out:today-credits.exe ^
  /reference:System.dll /reference:System.Core.dll ^
  /reference:System.Drawing.dll /reference:System.Windows.Forms.dll ^
  /resource:today-credits.js,tc_today_js ^
  /resource:get-codebuddy-token.js,tc_token_js ^
  /resource:sqlite-reader.js,tc_sqlite_js ^
  TodayCredits.cs
if errorlevel 1 goto :failed

echo Built today-credits.exe - single file, double-click to run.
set "rc=0"
goto :end

:nocsc
echo Cannot find .NET Framework csc.exe.
set "rc=1"
goto :end

:failed
echo Build failed.
set "rc=1"
goto :end

:end
if /i not "%~1"=="--no-pause" pause
exit /b %rc%
