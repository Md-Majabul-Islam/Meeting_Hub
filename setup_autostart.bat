@echo off
setlocal
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo ERROR: Right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
  echo ERROR: Run start.bat once first to install the packages.
  pause
  exit /b 1
)

echo [1/4] Creating auto-start task for %USERDOMAIN%\%USERNAME% ...
schtasks /Create /TN "Meeting Hub Server" /TR "\"%~dp0run_meetinghub.bat\"" /SC ONLOGON /RU "%USERDOMAIN%\%USERNAME%" /IT /RL HIGHEST /F
if errorlevel 1 (echo Task creation failed & pause & exit /b 1)

echo [2/4] Opening firewall port 5001 (Private/Domain networks only) ...
netsh advfirewall firewall delete rule name="Meeting Hub 5001" >nul 2>&1
netsh advfirewall firewall add rule name="Meeting Hub 5001" dir=in action=allow protocol=TCP localport=5001 profile=private,domain

echo [3/4] Keeping this laptop awake (no sleep, lid close does nothing) ...
powercfg /change standby-timeout-ac 0
powercfg /change standby-timeout-dc 0
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
powercfg /setactive SCHEME_CURRENT

echo [4/4] Starting the server now ...
schtasks /Run /TN "Meeting Hub Server"

echo.
echo DONE. The portal now starts automatically whenever you sign in to Windows.
echo Link for all users: http://10.55.33.115:5001
pause
