@echo off
setlocal
cd /d "%~dp0"
title Meeting Hub - Turn ON auto start
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LNK=%STARTUP%\Meeting Hub Server.lnk"

if not exist ".venv\Scripts\python.exe" (
  echo ERROR: Run start.bat once first to install the packages, then run this file again.
  pause
  exit /b 1
)

echo [1/2] Creating auto start (runs hidden in the background)...
if exist "%LNK%" del "%LNK%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath=\"$env:WINDIR\System32\wscript.exe\"; $s.Arguments='\"%~dp0start_hidden.vbs\"'; $s.WorkingDirectory='%~dp0'; $s.Description='Starts Meeting Hub in the background when you sign in'; $s.Save()"
if not exist "%LNK%" (
  echo ERROR: Could not create the shortcut.
  pause
  exit /b 1
)

echo [2/2] Starting the portal now in the background...
wscript.exe "%~dp0start_hidden.vbs"

echo.
echo DONE. Meeting Hub now runs in the background (no window to close).
echo It starts by itself every time you sign in to this laptop.
echo Wait about 1 minute, then open the portal link.
echo.
echo Stop it:        Stop_MeetingHub.bat
echo Turn auto off:  Remove_MeetingHub_AutoStart.bat
echo.
pause
