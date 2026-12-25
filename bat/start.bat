@echo off
rem The Desktop icon starts this: checks GitHub for updates, starts the server and opens the program window.
rem This black window is the server. Closing the program window ends it by itself.
rem   start.bat -NoUpdate    without looking for updates
rem   start.bat -Browser     in the web browser instead of the program window
setlocal
title AI projection - server
rem One line on purpose: an update may replace this file while it runs, and Windows reads it line by line.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\run.ps1" %* & (if errorlevel 1 pause) & exit /b
