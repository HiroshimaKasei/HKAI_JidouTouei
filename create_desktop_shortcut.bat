@echo off
setlocal DisableDelayedExpansion
set "HKAI_SHORTCUT_ROOT=%~dp0"
set "HKAI_SHORTCUT_FOLDER=%~1"
powershell.exe -NoProfile -Command "$ErrorActionPreference = 'Stop'; $root = $env:HKAI_SHORTCUT_ROOT; $target = (Get-Item -LiteralPath (Join-Path $root 'launch_operator.bat')).FullName; $icon = (Get-Item -LiteralPath (Join-Path $root 'frontend\public\inspection-camera.ico')).FullName; $dir = $env:HKAI_SHORTCUT_FOLDER; if (!$dir) { $dir = [Environment]::GetFolderPath('DesktopDirectory') }; $name = 'AI' + [char]0x81EA + [char]0x52D5 + [char]0x6295 + [char]0x5F71; $link = Join-Path $dir ($name + '.lnk'); $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link); $shortcut.TargetPath = $target; $shortcut.WorkingDirectory = $root; $shortcut.IconLocation = $icon + ',0'; $shortcut.Description = $name; $shortcut.Save(); Write-Host ('[OK] ' + $link)"
if errorlevel 1 exit /b 1
exit /b 0