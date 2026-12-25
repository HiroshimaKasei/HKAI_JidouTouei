<#
.SYNOPSIS
  Install AI自動投影 on this PC and put its icon on the Desktop. Run it again to repair.

.DESCRIPTION
  1. Windows programs it needs (git, Node.js, Visual C++ runtime, WebView2, Python), through WinGet when missing
  2. connection of this folder to GitHub, for the automatic update
  3. private Python environment (.venv) with the packages
  4. screens
  5. Desktop icon
  data\ (inspections, settings, calibration) and models\ are never touched.

.PARAMETER Repository
  Where updates come from. Only used when this folder is not connected yet (unpacked from a ZIP).
#>
param(
    [switch]$NoShortcut,
    [string]$ShortcutFolder,
    [string]$Repository = 'https://github.com/HiroshimaKasei/HKAI_JidouTouei.git'
)
. "$PSScriptRoot\_common.ps1"

function Install-Tool([string]$Id, [string]$What) {
    if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { throw "$What is missing and WinGet is not available. Install $What with your approved installer, then run setup again." }
    Write-Host "Installing $What with Windows Package Manager. Approve the Windows prompts."
    & winget.exe install --id $Id --exact --source winget
    if ($LASTEXITCODE -ne 0) { throw "$What could not be installed (WinGet code $LASTEXITCODE)." }
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path
}

function Assert-Tool([scriptblock]$Test, [string]$Id, [string]$What) {
    if (& $Test) { Write-Host "  $What : OK"; return }
    Install-Tool $Id $What
    if (-not (& $Test)) { throw "$What was installed but is not found yet. Close this window and run setup again." }
}

$PyOk = "sys.implementation.name == 'cpython' and (3, 10) <= sys.version_info[:2] <= (3, 13) and struct.calcsize('P') == 8"
function Find-Python {
    # A 64-bit python.org Python; not Conda, whose older runtime files stop PyTorch.
    $check = "import sys, struct, pathlib; sys.exit(not ($PyOk) or (pathlib.Path(sys.base_prefix) / 'conda-meta').is_dir())"
    foreach ($v in '3.11', '3.12', '3.13', '3.10') { if (Test-Native 'py.exe' @("-$v", '-c', $check)) { return @('py.exe', "-$v") } }
    if (Test-Native 'python.exe' @('-c', $check)) { return @('python.exe') }
    return $null
}

function Test-WebView2 {
    foreach ($hive in 'HKLM:\SOFTWARE\WOW6432Node', 'HKLM:\SOFTWARE', 'HKCU:\SOFTWARE') {
        $v = (Get-ItemProperty "$hive\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -ErrorAction SilentlyContinue).pv
        if ($v -and $v -ne '0.0.0.0') { return $true }
    }
    return $false
}

function Connect-GitHub {
    # Unpacked from a ZIP: make it a git folder, so that it can update itself. Program files that differ are kept
    # in a git stash; data\ and models\ are ignored by git and stay as they are.
    if (Test-Path -LiteralPath (Join-Path $Root '.git')) { Write-Host '  Connected to GitHub.'; return }
    if (Test-Native 'git.exe' @('-C', $Root, 'rev-parse', '--show-toplevel')) { Write-Host '  This folder is part of another git folder: no automatic update.' -ForegroundColor Yellow; return }
    try {
        Invoke-Native $Root 'git.exe' @('init', '--quiet', '--initial-branch=main')
        Invoke-Native $Root 'git.exe' @('remote', 'add', 'origin', $Repository)
        Invoke-Native $Root 'git.exe' @('fetch', '--quiet', 'origin', 'main')
        Invoke-Native $Root 'git.exe' @('reset', '--quiet', '--mixed', 'origin/main')
        Invoke-Native $Root 'git.exe' @('branch', '--quiet', '--set-upstream-to=origin/main', 'main')
        if (& git.exe -C $Root status --porcelain --untracked-files=no) {
            Invoke-Native $Root 'git.exe' @('-c', 'user.name=setup', '-c', 'user.email=setup@localhost', 'stash', 'push', '--quiet', '--message', 'files before setup')
        }
        Write-Host '  Connected to GitHub.'
    } catch {
        # Without a connection the program works, only the update does not. The next setup tries again.
        Remove-Item -LiteralPath (Join-Path $Root '.git') -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host "  GitHub could not be reached, so there is no automatic update yet: $_" -ForegroundColor Yellow
    }
}

function Stop-EarlierServer {
    # The launcher before December 2026 left its server running in the background.
    $file = Join-Path $LogDir 'server.pid'
    if (-not (Test-Path -LiteralPath $file)) { return }
    $id = (Read-Stamp $file) -as [int]
    $process = if ($id) { Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue }
    if ($process -and $process.CommandLine -match 'run_server\.py' -and $process.CommandLine -match [regex]::Escape($Root)) { Stop-Process -Id $id -Force }
    Remove-Item -LiteralPath $file -Force
}

function Remove-EarlierLaunchers {
    # Until December 2026 these lay beside the program and started the server for the LAN. Unpacking a new ZIP over
    # the old folder leaves them there, where a double-click would still start something that no longer exists.
    foreach ($name in 'setup_workstation', 'prepare_lan', 'launch_operator', 'create_desktop_shortcut', 'stop_operator', 'start', 'start_lan') {
        Remove-Item -LiteralPath (Join-Path $Root "$name.bat") -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "$AppName のセットアップ / Setup" -ForegroundColor Cyan
try {
    Stop-EarlierServer
    Remove-EarlierLaunchers
    Write-Step '1/5  Windows programs'
    Assert-Tool { Test-Native 'git.exe' @('--version') } 'Git.Git' 'Git'
    Assert-Tool { (Test-Native 'node.exe' @('-e', "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)")) -and (Test-Native 'npm.cmd' @('--version')) } 'OpenJS.NodeJS.LTS' 'Node.js 20 or newer'
    Assert-Tool { Test-VCRuntime } 'Microsoft.VCRedist.2015+.x64' 'Microsoft Visual C++ runtime'
    Assert-Tool { Test-WebView2 } 'Microsoft.EdgeWebView2Runtime' 'Microsoft Edge WebView2'
    if (-not (Test-Path -LiteralPath $VenvPy)) { Assert-Tool { [bool](Find-Python) } 'Python.Python.3.11' 'Python 3.11 (64-bit)' }

    Write-Step '2/5  Connection to GitHub'
    Connect-GitHub

    Write-Step '3/5  Program packages (the first time takes several minutes)'
    if (-not (Test-Path -LiteralPath $VenvPy)) {
        if (Test-Path -LiteralPath $Venv) { throw "$Venv is incomplete. It was not removed: move it away, then run setup again." }
        $python = @(Find-Python)
        Invoke-Native $Root $python[0] (@($python | Select-Object -Skip 1) + @('-m', 'venv', '.venv'))
    }
    if (-not (Test-Native $VenvPy @('-c', "import sys, struct; sys.exit(not ($PyOk))"))) { throw "$Venv does not hold a 64-bit Python 3.10 to 3.13. Move it away, then run setup again." }
    $build = Get-TorchBuild
    if ($build) { Write-Host '  NVIDIA graphics card found: the packages for it are about 3 GB, once.' }
    Install-Packages -Gpu | ForEach-Object { Write-Host "  $_" }
    Invoke-Native $Root $VenvPy @('-c', 'import fastapi, uvicorn, multipart, cv2, ezdxf, pymupdf, pydantic_settings, torch, torchvision, imagingcontrol4, webview; from segment_anything import SamPredictor')
    Install-Sam2 | ForEach-Object { Write-Host "  $_" }
    $gpu = Test-Native $VenvPy @('-c', "import torch; x = torch.ones(64, 64, device='cuda'); assert (x @ x).sum().item() == 64 ** 3")
    if ($gpu) { Write-Host '  SAM uses the graphics card.' -ForegroundColor Green }
    elseif ($build) { Write-Host '  グラフィックボードは使えません。SAM は CPU で動きます（遅くなります）。 / The graphics card cannot be used: SAM runs on the processor, which is slower.' -ForegroundColor Yellow }
    elseif (Get-NvidiaDriver) { Write-Host '  NVIDIA のドライバーが古いため、グラフィックボードを使えません。ドライバーを更新して、もう一度実行してください。 / The NVIDIA driver is too old: update it, then run setup again.' -ForegroundColor Yellow }

    Write-Step '4/5  Screens'
    Build-Screens | ForEach-Object { Write-Host "  $_" }

    Write-Step '5/5  Desktop icon'
    if ($NoShortcut) { Write-Host '  Skipped (-NoShortcut).' }
    else { & "$PSScriptRoot\create-shortcut.ps1" -Folder $ShortcutFolder }
} catch {
    Write-Host ''
    Write-Host "セットアップは完了していません。次の内容を確認して、もう一度 bat\setup.bat を実行してください。" -ForegroundColor Red
    Write-Host "Setup is not complete. Correct this, then run bat\setup.bat again:" -ForegroundColor Red
    Write-Host "  $_" -ForegroundColor Red
    exit 1
}

Write-Host ''
Write-Host "準備ができました。デスクトップの「$AppName」から起動してください。 / Ready: start it with the Desktop icon." -ForegroundColor Green
if (-not (Get-ChildItem (Join-Path $Root 'models\*') -Include *.pt, *.pth -ErrorAction SilentlyContinue)) {
    Write-Host '輪郭の切り出しにはモデルが必要です。起動したら「設定」の「輪郭の切り出し（SAM）」で SAM ViT-B をダウンロードしてください。 / Outlines need a model: download SAM ViT-B in Settings after the start.' -ForegroundColor Yellow
}
Write-Host '撮影には、カメラのドライバー（IC4 GenTL Driver for USB3Vision Devices）が必要です。 / Live capture needs the camera driver.'
exit 0
