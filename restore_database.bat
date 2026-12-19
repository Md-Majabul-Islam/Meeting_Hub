@echo off
setlocal
cd /d "%~dp0"
if "%~1"=="" (
  echo Usage: restore_database.bat backups\meeting_hub_YYYYMMDD_HHMMSS.sql
  pause
  exit /b 1
)
if not exist "%~1" (echo Backup file not found: %~1 & exit /b 1)
echo WARNING: This will replace data in meeting_hub.
set /p CONFIRM=Type RESTORE to continue: 
if /I not "%CONFIRM%"=="RESTORE" (echo Cancelled. & exit /b 1)
mysql -u root -p meeting_hub < "%~1"
if errorlevel 1 (echo Restore failed. & exit /b 1)
echo Restore completed. Verify Meeting Hub before returning it to users.
