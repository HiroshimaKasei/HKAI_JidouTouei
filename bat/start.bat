@echo off
rem The Desktop icon starts this: checks GitHub for updates, starts the server and opens the program window.
rem Without an option all of that runs in a console that is not shown; what happened is in the logs folder.
rem With an option this black window stays and shows it. Closing the program window ends the server.
rem   start.bat -NoUpdate    without looking for updates
rem   start.bat -Browser     in the web browser instead of the program window
setlocal
title AI projection - server
if "%~1"=="" if exist "%~dp0..\.venv\Scripts\pythonw.exe" (start "" /d "%~dp0..\backend" "%~dp0..\.venv\Scripts\pythonw.exe" -m app.desktop.launch & exit /b)
rem One line on purpose: an update may replace this file while it runs, and Windows reads it line by line.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\run.ps1" %* & (if errorlevel 1 pause) & exit /b
