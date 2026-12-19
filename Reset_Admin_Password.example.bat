@echo off
setlocal
cd /d "%~dp0"
title Meeting Hub - Reset admin password
rem Copy this file to Reset_Admin_Password.bat and put the admin's email below.
".venv\Scripts\python.exe" reset_password.py admin@example.com
if errorlevel 1 echo ERROR: The password was not changed.
echo.
pause
