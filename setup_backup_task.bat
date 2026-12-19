@echo off
setlocal
cd /d "%~dp0"
echo This creates a daily 2:00 AM task under the current Windows account.
echo The account must have write access to BOTH configured UNC backup shares.
echo You will be prompted for the Windows account password; it is not saved in this script.
echo.
schtasks /Create /SC DAILY /ST 02:00 /TN "Meeting Hub Database Backup" /TR "%~dp0backup_database.bat" /RU "%USERDOMAIN%\%USERNAME%" /RP * /RL HIGHEST /F
if errorlevel 1 (
  echo Task creation failed. Check the Windows account and permissions.
  pause
  exit /b 1
)
echo.
echo Scheduled task created. Test it now using:
echo schtasks /Run /TN "Meeting Hub Database Backup"
echo Then check logs\database-backup.log and all three backup folders.
pause
