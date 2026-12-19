@echo off
setlocal
title Meeting Hub - Stop
set "HUB=%~dp0"
echo Stopping Meeting Hub...
rem Only stops processes that belong to THIS folder. Other portals on this PC are not touched.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$h=$env:HUB; Get-CimInstance Win32_Process | Where-Object { $c=[string]$_.CommandLine; $here=($c.IndexOf($h,[StringComparison]::OrdinalIgnoreCase) -ge 0); $here -and (($_.Name -eq 'cmd.exe' -and $c -like '*run_meetinghub.bat*') -or ($_.Name -eq 'python.exe' -and $c -like '*-m waitress*')) } | Sort-Object { $_.Name -ne 'cmd.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo DONE. Meeting Hub is stopped. To start it again, double-click Install_MeetingHub_AutoStart.bat or restart the laptop.
echo.
pause
