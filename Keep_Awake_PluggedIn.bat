@echo off
title Meeting Hub - Keep laptop awake when charger is plugged in
echo When the charger is plugged in: the laptop will not sleep, and closing the lid does nothing.
echo The screen can still turn off (that is fine, the portal keeps working).
echo On battery nothing changes.
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
powercfg /setactive SCHEME_CURRENT
echo.
echo DONE.
pause
