# Shared by the scripts of this folder (Windows PowerShell 5.1). Modelled on HKAI_AIKENSA.
$ErrorActionPreference = 'Stop'

$AppName  = 'AI自動投影'
$Root     = Split-Path -Parent $PSScriptRoot
$Backend  = Join-Path $Root 'backend'
$Frontend = Join-Path $Root 'frontend'
$DataDir  = Join-Path $Root 'data'
$LogDir   = Join-Path $Root 'logs'
$Venv     = Join-Path $Root '.venv'
$VenvPy   = Join-Path $Venv 'Scripts\python.exe'
$VenvPyW  = Join-Path $Venv 'Scripts\pythonw.exe'
$Port     = 8020   # not 8000: HKAI_AIKENSA uses that one, also on the same PC
if ($env:HKAI_PORT -match '^\d+$') { $Port = [int]$env:HKAI_PORT }

function Write-Step([string]$Message) {
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Invoke-Native {
    # Run a program and fail on a non-zero exit code. PowerShell 5.1 would otherwise stop at the first line that
    # the program writes to its error output, also when that is only progress.
    param([string]$WorkDir, [string]$Exe, [string[]]$Arguments)
    Push-Location -LiteralPath $WorkDir
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & $Exe @Arguments 2>&1 | ForEach-Object { "$_" }; $code = $LASTEXITCODE }
    finally { $ErrorActionPreference = $eap; Pop-Location }
    if ($code -ne 0) { throw "$Exe $($Arguments -join ' ') failed (exit $code)" }
}

function Test-Native([string]$Exe, [string[]]$Arguments) {
    if (-not (Get-Command $Exe -ErrorAction SilentlyContinue)) { return $false }
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & $Exe @Arguments 2>&1 | Out-Null; return $LASTEXITCODE -eq 0 } catch { return $false } finally { $ErrorActionPreference = $eap }
}

function Read-Settings {
    # What the user chose in the program (data\settings.json); $null when there is none.
    try { return [IO.File]::ReadAllText((Join-Path $DataDir 'settings.json')) | ConvertFrom-Json } catch { return $null }
}

# --- start-up progress: data\startup.json, shown by the program window while it waits -----------------------
# Same format as backend\app\desktop\startup_status.py. Never throws: progress must never stop a start.
$StatusFile = Join-Path $DataDir 'startup.json'

function Write-StatusFile($Data) {
    New-Item -ItemType Directory -Force $DataDir | Out-Null
    $tmp = "$StatusFile.$PID.tmp"
    [IO.File]::WriteAllText($tmp, ($Data | ConvertTo-Json -Depth 6 -Compress), (New-Object System.Text.UTF8Encoding $false))
    for ($i = 0; $i -lt 5; $i++) {   # the window may be reading it at this moment
        try { Move-Item -LiteralPath $tmp -Destination $StatusFile -Force -ErrorAction Stop; return } catch { Start-Sleep -Milliseconds 50 }
    }
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
}

function Get-UnixTime { return [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() / 1000.0 }

function Reset-Status {
    try { $now = Get-UnixTime; Write-StatusFile @{ session = $now; updated = $now; steps = @{} } } catch { }
}

function Set-Status([string]$Step, [string]$State, [string]$Code = '', [hashtable]$Values = @{}) {
    try {
        $now = Get-UnixTime; $session = $now; $steps = @{}
        try {
            $old = [IO.File]::ReadAllText($StatusFile) | ConvertFrom-Json
            if ($old.session) { $session = [double]$old.session }
            foreach ($p in $old.steps.PSObject.Properties) { $steps[$p.Name] = $p.Value }
        } catch { }
        $texts = @{}
        foreach ($k in $Values.Keys) { $texts[$k] = "$($Values[$k])" }
        $steps[$Step] = @{ state = $State; code = $Code; args = $texts }
        Write-StatusFile @{ session = $session; updated = $now; steps = $steps }
    } catch { }
}

# --- log of updates and installs: logs\update.log -----------------------------------------------------------
function Write-Log([string]$Level, [string]$Message) {
    $color = 'Gray'
    if ($Level -eq 'WARN') { $color = 'Yellow' } elseif ($Level -eq 'OK') { $color = 'Green' }
    Write-Host "  $Message" -ForegroundColor $color
    try {
        New-Item -ItemType Directory -Force $LogDir | Out-Null
        $file = Join-Path $LogDir 'update.log'
        $item = Get-Item -LiteralPath $file -ErrorAction SilentlyContinue
        if ($item -and $item.Length -gt 1MB) { Move-Item -LiteralPath $file "$file.1" -Force }
        Add-Content -LiteralPath $file -Encoding UTF8 -Value ('{0} {1,-5} {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Message)
    } catch { }
}

# --- what is installed belongs to the files of this folder ---------------------------------------------------
# Each result carries the hash of what it was made from. A start compares them, so an update that could not be
# finished (no internet, PC switched off) is finished by the next start.
function Get-FilesHash([string[]]$Files) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $all = New-Object Text.StringBuilder
    foreach ($f in ($Files | Sort-Object)) {
        # Line endings depend on the git settings of the PC, so they do not count.
        $bytes = [Text.Encoding]::UTF8.GetBytes(([IO.File]::ReadAllText($f, [Text.Encoding]::GetEncoding(28591)) -replace "`r`n", "`n"))
        [void]$all.Append($f.Substring($Root.Length)).Append([BitConverter]::ToString($sha.ComputeHash($bytes)))
    }
    return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($all.ToString()))) -replace '-', ''
}

function Read-Stamp([string]$File) { try { return [IO.File]::ReadAllText($File).Trim() } catch { return '' } }

$PackagesStamp = Join-Path $Venv '.made-from'
$ModulesStamp  = Join-Path $Frontend 'node_modules\.made-from'
$ScreensStamp  = Join-Path $Frontend 'dist\.made-from'

function Get-PackagesHash { return Get-FilesHash @((Join-Path $Root 'requirements.txt'), (Join-Path $Backend 'requirements.txt')) }
function Get-ModulesHash { return Get-FilesHash @((Join-Path $Frontend 'package.json'), (Join-Path $Frontend 'package-lock.json')) }
function Get-ScreensHash {
    $files = @(Get-ChildItem -LiteralPath $Frontend -File | Where-Object { $_.Name -notlike '*.tsbuildinfo' }) +
             @(Get-ChildItem -LiteralPath (Join-Path $Frontend 'src'), (Join-Path $Frontend 'public') -File -Recurse)
    return Get-FilesHash @($files | ForEach-Object { $_.FullName })
}

# PyTorch for the graphics card: on Windows requirements.txt alone gives a PyTorch that never uses one.
# The first build the NVIDIA driver supports is taken; the same builds and limits as HKAI_AIKENSA.
$TorchBuilds = [ordered]@{ 'cu128' = [version]'570.65'; 'cu126' = [version]'560.76' }

function Get-NvidiaDriver {
    $smi = @("$env:SystemRoot\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $smi) { return $null }
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { return (& $smi '--query-gpu=driver_version' '--format=csv,noheader' 2>$null | Select-Object -First 1) -as [version] } catch { return $null } finally { $ErrorActionPreference = $eap }
}

function Get-TorchBuild {
    $driver = Get-NvidiaDriver
    if ($driver) { foreach ($build in $TorchBuilds.Keys) { if ($driver -ge $TorchBuilds[$build]) { return $build } } }
    return ''
}

function Get-InstalledTorch {
    # Such as 2.9.0+cu128; read from its file, because loading PyTorch takes seconds.
    if ((Read-Stamp (Join-Path $Venv 'Lib\site-packages\torch\version.py')) -match "__version__ = '([^']+)'") { return $Matches[1] }
    return ''
}

function Install-GpuTorch([string]$Build) {
    # About 3 GB. Without it the program works on the processor, so a failure is told and stops nothing.
    $wanted = @('torch', 'torchvision') | ForEach-Object {
        if ([IO.File]::ReadAllText((Join-Path $Backend 'requirements.txt')) -notmatch "(?m)^$_==([\d.]+)") { throw "backend\requirements.txt names no version of $_." }
        "$_==$($Matches[1])+$Build"
    }
    if ("torch==$(Get-InstalledTorch)" -eq $wanted[0]) { return }
    try {
        Remove-Item -LiteralPath $PackagesStamp -Force -ErrorAction SilentlyContinue   # interrupted here, the next start repairs the packages
        Invoke-Native $Root $VenvPy (@('-m', 'pip', 'install', '--disable-pip-version-check', '--no-deps', '--index-url', "https://download.pytorch.org/whl/$Build") + $wanted)
        Write-Log 'OK' "PyTorch for the graphics card installed ($Build)."
    } catch {
        Write-Log 'WARN' "PyTorch for the graphics card could not be installed. SAM works on the processor, only slower; run bat\setup.bat again to retry. $_"
    }
}

function Install-Packages([switch]$Gpu) {
    # Setup (-Gpu) fetches the PyTorch for the graphics card. A start does not wait for such a download, but an
    # update must not put the PyTorch without graphics card back either.
    $build = if ($Gpu -or (Get-InstalledTorch) -like '*+cu*') { Get-TorchBuild }
    if ($build) { Install-GpuTorch $build }
    Invoke-Native $Root $VenvPy @('-m', 'pip', 'install', '--disable-pip-version-check', '-r', 'requirements.txt')
    Invoke-Native $Root $VenvPy @('-m', 'pip', 'check')
    [IO.File]::WriteAllText($PackagesStamp, (Get-PackagesHash))
}

$Sam2File  = Join-Path $Backend 'requirements-sam2.txt'
$Sam2Stamp = Join-Path $Venv '.sam2-made-from'

function Install-Sam2 {
    # The package for the SAM 2.1 models. Optional: a failure is told and never stops setup or a start. A start
    # tries each version once, so that a PC without internet does not wait every time; setup always tries.
    $hash = Get-FilesHash @($Sam2File)
    try {
        $env:SAM2_BUILD_CUDA = '0'   # its CUDA part needs a compiler and only smooths masks
        # Built with the PyTorch that is installed; otherwise pip would download another one for the build.
        Invoke-Native $Root $VenvPy @('-m', 'pip', 'install', '--disable-pip-version-check', 'setuptools>=70.1')
        Invoke-Native $Root $VenvPy @('-m', 'pip', 'install', '--disable-pip-version-check', '--no-build-isolation', '-r', 'backend\requirements-sam2.txt')
        Invoke-Native $Root $VenvPy @('-c', 'from sam2.build_sam import build_sam2; from sam2.sam2_image_predictor import SAM2ImagePredictor')
        [IO.File]::WriteAllText($Sam2Stamp, $hash)
        Write-Log 'OK' 'Package for the SAM 2.1 models installed.'
    } catch {
        Write-Log 'WARN' "The package for the SAM 2.1 models could not be installed. The SAM 1 models work without it; run setup again to retry. $_"
        # A package that does not load must not look usable in the program.
        if (-not (Test-Native $VenvPy @('-c', 'from sam2.build_sam import build_sam2'))) { [void](Test-Native $VenvPy @('-m', 'pip', 'uninstall', '-y', 'SAM-2')) }
        try { [IO.File]::WriteAllText($Sam2Stamp, "tried $hash") } catch { }
    }
}

function Test-Sam2Due { return (Read-Stamp $Sam2Stamp) -notin @((Get-FilesHash @($Sam2File)), "tried $(Get-FilesHash @($Sam2File))") }

function Build-Screens {
    $env:NO_COLOR = '1'   # colour codes would only be noise in this window and in the log
    # The old screens stay until the new ones are ready.
    if ((Read-Stamp $ModulesStamp) -ne (Get-ModulesHash)) {
        Invoke-Native $Root 'npm.cmd' @('--prefix', 'frontend', 'ci', '--include=dev', '--no-audit', '--no-fund')
        [IO.File]::WriteAllText($ModulesStamp, (Get-ModulesHash))
    }
    $dist = Join-Path $Frontend 'dist'; $new = Join-Path $Frontend 'dist.new'
    if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Recurse -Force }
    Invoke-Native $Root 'npm.cmd' @('--prefix', 'frontend', 'run', 'build', '--', '--outDir', 'dist.new')
    if (-not (Test-Path -LiteralPath (Join-Path $new 'index.html'))) { throw 'The build made no screens.' }
    [IO.File]::WriteAllText((Join-Path $new '.made-from'), (Get-ScreensHash))
    if (Test-Path -LiteralPath $dist) { Remove-Item -LiteralPath $dist -Recurse -Force }
    Move-Item -LiteralPath $new $dist
}

function Test-VCRuntime {
    # An older one is not enough: with 14.25 to 14.34 PyTorch did not load on HKAI_AIKENSA PCs (WinError 1114, c10.dll).
    $vc = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue |
        Where-Object { $_.Installed -eq 1 } | Select-Object -First 1
    return [bool]($vc -and [version]"$($vc.Major).$($vc.Minor)" -ge [version]'14.38')
}
