@echo off
rem Double-click once on a new PC: installs everything and puts the "AI jidou touei" icon on the Desktop.
rem Run it again to repair the installation. The window stays open so that the result can be read.
rem   setup.bat -NoShortcut    without the Desktop icon
setlocal
title AI projection - setup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup.ps1" %*
set "RESULT=%errorlevel%"
echo.
if "%RESULT%"=="0" (echo SETUP OK.) else (echo SETUP FAILED - read the red message above.)
if not defined CI pause
exit /b %RESULT%
