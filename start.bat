@echo off
setlocal
cd /d "%~dp0"
title Meeting Hub - Secure MySQL
if not exist ".env" (echo ERROR: Copy .env.example to .env and configure it. & pause & exit /b 1)
if not exist ".venv\Scripts\python.exe" (py -3 -m venv .venv || (echo Install Python 3.10+ & pause & exit /b 1))
".venv\Scripts\python.exe" -m pip install -r requirements.txt || (echo Package installation failed & pause & exit /b 1)
".venv\Scripts\python.exe" -c "from server import initialize_database; initialize_database(); print('Database ready')" || (echo Database initialization failed & pause & exit /b 1)
echo Starting Meeting Hub on port 5001 for the company LAN.
"%~dp0.venv\Scripts\python.exe" -m waitress --listen=0.0.0.0:5001 server:app
pause
