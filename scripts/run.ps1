<#
.SYNOPSIS
  Start AI自動投影: update from GitHub, server, program window. Called by bat\start.bat, without a visible console by app.desktop.launch.

.DESCRIPTION
  The window opens first and shows what is happening. Only one start runs at a time; a second double-click
  brings the window to the front. Closing the window ends the server.

.EXAMPLE
  .\scripts\run.ps1                # as from the Desktop icon
  .\scripts\run.ps1 -Browser       # in the web browser (this PC only)
  .\scripts\run.ps1 -Mode dev      # development: backend without update + Vite on http://127.0.0.1:5173
#>
param(
    [ValidateSet('prod', 'dev')][string]$Mode = 'prod',
    [switch]$Browser,
    [switch]$NoUpdate
)
. "$PSScriptRoot\_common.ps1"
# Started from the icon nobody sees this console, so an unexpected error goes to the log and to the program window.
trap { Write-Log 'WARN' "The start failed. $_ $($_.InvocationInfo.PositionMessage)"; Set-Status 'server' 'failed' 'failed' @{ code = 1 }; exit 1 }
$url = "http://127.0.0.1:$Port"

if (-not (Test-Path -LiteralPath $VenvPyW)) {
    Write-Host "準備がまだ終わっていません。bat\setup.bat をダブルクリックしてください。`nNot installed yet: double-click bat\setup.bat." -ForegroundColor Red
    exit 1
}

function Test-Running {
    # Another program may use the port, so ask who answers.
    try { return (Invoke-RestMethod -UseBasicParsing -TimeoutSec 2 "$url/api/health/").app -eq 'hkai-jidoutouei' } catch { return $false }
}

if ($Mode -eq 'dev') {
    Write-Step "Backend on $url (new window)"
    Start-Process -FilePath $VenvPy -ArgumentList 'run_server.py' -WorkingDirectory $Backend | Out-Null
    Write-Step 'Vite on http://127.0.0.1:5173 (Ctrl+C to stop)'
    $env:VITE_API_BASE = $url
    Invoke-Native $Root 'npm.cmd' @('--prefix', 'frontend', 'run', 'dev')
    return
}

function Open-Window {
    if (-not $Browser) { Start-Process -FilePath $VenvPyW -ArgumentList '-m', 'app.desktop', '--port', $Port -WorkingDirectory $Backend | Out-Null }
}

function Get-Turn([int]$Milliseconds) {
    try { return $launcher.WaitOne($Milliseconds) } catch [Threading.AbandonedMutexException] { return $true }
}

# Held until this script ends: one update and one server at a time.
$launcher = New-Object Threading.Mutex($false, 'Local\HKAI-JidouTouei-launcher')
$mine = Get-Turn 0
if (-not $mine) {
    Write-Step 'AI自動投影 is already starting or running: opening its window'
    Open-Window
    # It may also be closing right now. Then this start takes over.
    for ($i = 0; $i -lt 15 -and -not $mine -and -not (Test-Running); $i++) { $mine = Get-Turn 2000 }
    if (-not $mine) { if ($Browser) { Start-Process $url }; return }
    Reset-Status
} else {
    Reset-Status
    Open-Window
}

if ($NoUpdate) { Set-Status 'update' 'skipped' 'disabled' }
else {
    Write-Step 'Looking for updates on GitHub'
    & "$PSScriptRoot\update.ps1"
}

# After an update, and after one that could not be finished last time.
$packages = (Read-Stamp $PackagesStamp) -ne (Get-PackagesHash)
$sam2 = Test-Sam2Due
$screens = (Read-Stamp $ScreensStamp) -ne (Get-ScreensHash)
$trouble = ''
if ($packages) {
    Write-Step 'Installing program packages'
    Set-Status 'install' 'running' 'packages'
    try { Install-Packages | ForEach-Object { Write-Host "  $_" }; Write-Log 'OK' 'Program packages installed.' }
    catch { $trouble = 'packages_failed'; Write-Log 'WARN' "Program packages could not be installed; trying again at the next start. $_" }
}
if ($sam2 -and -not $trouble) {
    Write-Step 'Installing the package for the SAM 2.1 models'
    Set-Status 'install' 'running' 'packages'
    Install-Sam2 | ForEach-Object { Write-Host "  $_" }
}
if ($screens) {
    Write-Step 'Building the screens'
    Set-Status 'install' 'running' 'screens'
    try { Build-Screens | ForEach-Object { Write-Host "  $_" }; Write-Log 'OK' 'Screens built.' }
    catch { $trouble = 'screens_failed'; Write-Log 'WARN' "The screens could not be built; using the earlier ones and trying again at the next start. $_" }
}
if ($trouble) { Set-Status 'install' 'warn' $trouble }
elseif ($packages -or $sam2 -or $screens) { Set-Status 'install' 'done' 'done' }
else { Set-Status 'install' 'skipped' 'none' }
if (-not (Test-Path -LiteralPath (Join-Path $Frontend 'dist\index.html'))) {
    Set-Status 'server' 'failed' 'no_screens'
    Write-Host '画面がありません。bat\setup.bat をもう一度実行してください。 / No screens: run bat\setup.bat again.' -ForegroundColor Red
    exit 1
}

if ($Browser) {
    Start-Job -ArgumentList $url -ScriptBlock {
        param($u)
        for ($i = 0; $i -lt 240; $i++) { try { Invoke-RestMethod -UseBasicParsing -TimeoutSec 2 "$u/api/health/" | Out-Null; Start-Process $u; return } catch { Start-Sleep -Milliseconds 500 } }
    } | Out-Null
}

Write-Step "AI自動投影 on $url"
New-Item -ItemType Directory -Force $LogDir | Out-Null
Set-Location -LiteralPath $Backend
$waits = 0
do {
    & $VenvPy run_server.py
    $code = $LASTEXITCODE
    # 75 = the previous server is still closing: wait for it
    $again = $code -eq 75 -and $waits -lt 15
    if ($again) { Set-Status 'server' 'running' 'closing'; Start-Sleep -Seconds 2; $waits++ }
} while ($again)
# 76 = the program window was closed
if ($code -eq 76) { exit 0 }
if ($code -eq 75) { Set-Status 'server' 'failed' 'another' }
elseif ($code -eq 78) { Set-Status 'server' 'failed' 'port' @{ port = $Port } }
elseif ($code -ne 0) { Set-Status 'server' 'failed' 'failed' @{ code = $code } }
exit [int]($code -ne 0)
