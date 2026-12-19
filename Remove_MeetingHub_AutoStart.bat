@echo off
setlocal
title Meeting Hub - Turn OFF auto start
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Meeting Hub Server.lnk"
if exist "%LNK%" (
  del "%LNK%"
  echo DONE. Meeting Hub will no longer start by itself.
) else (
  echo Auto start was not turned on. Nothing to remove.
)
echo The portal running now keeps running. Use Stop_MeetingHub.bat to stop it.
echo.
pause
