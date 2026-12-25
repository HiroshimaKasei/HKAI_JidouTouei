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

function Install-Packages {
    Invoke-Native $Root $VenvPy @('-m', 'pip', 'install', '--disable-pip-version-check', '-r', 'requirements.txt')
    Invoke-Native $Root $VenvPy @('-m', 'pip', 'check')
    [IO.File]::WriteAllText($PackagesStamp, (Get-PackagesHash))
}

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
