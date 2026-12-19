@echo off
setlocal
cd /d "%~dp0"
title Meeting Hub Server - do not close
if not exist logs mkdir logs

rem --- Do not start twice: if port 5001 is already in use, the portal is running ---
netstat -ano | findstr /R /C:":5001 .*LISTENING" >nul
if not errorlevel 1 (
  echo Meeting Hub is already running on port 5001. Nothing to do.
  echo [%date% %time%] Already running, second start skipped >> logs\server.log
  ping -n 4 127.0.0.1 >nul
  exit /b 0
)

if not exist ".venv\Scripts\python.exe" (
  echo [%date% %time%] ERROR: .venv missing, run start.bat once >> logs\server.log
  exit /b 1
)

echo Waiting for network and MySQL to be ready...
ping -n 31 127.0.0.1 >nul

rem --- Wait for the database (up to about 3 minutes) ---
set tries=0
:dbwait
".venv\Scripts\python.exe" -c "from server import initialize_database; initialize_database(); print('Database ready')" >> logs\server.log 2>&1
if not errorlevel 1 goto loop
set /a tries+=1
if %tries% GEQ 12 goto loop
echo Database not ready yet, trying again in 15 seconds... (%tries%/12)
ping -n 16 127.0.0.1 >nul
goto dbwait

:loop
echo [%date% %time%] Starting Meeting Hub on port 5001 >> logs\server.log
echo Meeting Hub is running on port 5001. Keep this window open (you can minimize it).
"%~dp0.venv\Scripts\python.exe" -m waitress --listen=0.0.0.0:5001 server:app >> logs\server.log 2>&1
echo [%date% %time%] Server stopped. Restarting in 10 seconds... >> logs\server.log
ping -n 11 127.0.0.1 >nul
goto loop
