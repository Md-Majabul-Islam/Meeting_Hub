@echo off
setlocal
set TASK=Meeting Hub Monthly Restore Verification
set SCRIPT=%~dp0test_restore_database.ps1
schtasks /Create /TN "%TASK%" /TR "PowerShell.exe -NoProfile -ExecutionPolicy Bypass -File ^"%SCRIPT%^"" /SC MONTHLY /D 1 /ST 03:00 /RL HIGHEST /F
if errorlevel 1 (echo Task creation failed. Run this file as Administrator. exit /b 1)
echo Monthly restore verification task created for day 1 at 03:00.
pause
