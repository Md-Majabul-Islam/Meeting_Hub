@echo off
setlocal
PowerShell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0test_restore_database.ps1"
if errorlevel 1 (echo Restore test FAILED. Check logs
estore-test.log) else (echo Restore test PASSED.)
pause
