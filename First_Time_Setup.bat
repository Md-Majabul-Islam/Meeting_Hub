@echo off
setlocal
cd /d "%~dp0"
title Meeting Hub - First time setup
set "MYSQL=C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
if not exist "%MYSQL%" set "MYSQL=mysql.exe"

if not exist "setup_meeting_hub_db.sql" goto tables
echo [1/4] Creating the new database "meeting_hub".
echo       Type the MySQL ROOT password and press Enter (nothing shows while typing).
"%MYSQL%" -h 127.0.0.1 -u root -p < "setup_meeting_hub_db.sql"
if errorlevel 1 (
  echo.
  echo ERROR: The database was not created. Check the root password and run this file again.
  pause
  exit /b 1
)

:tables
echo [2/4] Creating the tables...
".venv\Scripts\python.exe" -c "from server import initialize_database; initialize_database(); print('Database ready')"
if errorlevel 1 (
  echo ERROR: Could not connect to the new database.
  pause
  exit /b 1
)
if exist "setup_meeting_hub_db.sql" del "setup_meeting_hub_db.sql"

:admin
echo.
echo [3/4] Create the first admin user. For Username and Role just press Enter.
".venv\Scripts\python.exe" manage_user.py
if errorlevel 1 (
  choice /M "The user was not created. Try again"
  if not errorlevel 2 goto admin
)

echo.
echo [4/4] Turning on auto start...
call "%~dp0Install_MeetingHub_AutoStart.bat"
