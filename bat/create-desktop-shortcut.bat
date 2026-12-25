@echo off
rem Double-click to put the Desktop icon there again (setup.bat already does it).
rem Needed after moving this folder. No administrator rights needed.
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\create-shortcut.ps1" %*
if not defined CI pause
