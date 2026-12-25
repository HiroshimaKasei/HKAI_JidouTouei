<#
.SYNOPSIS
  Bring this folder to the latest state on GitHub. Runs at every start of the program (run.ps1).

.DESCRIPTION
  Never blocks the start and never throws work away:
    - no git, not a git clone, or switched off in the settings       -> nothing happens
    - GitHub does not answer within -ConnectSec                      -> the present version starts
    - files changed on this PC, or commits that GitHub does not have -> not updated, with a warning
    - otherwise only `git merge --ff-only`; never force, reset, stash or rebase
  Inspections, settings, models and the calibration are in data\ and models\, which git ignores.
  New packages and screens are made afterwards by run.ps1. Log: logs\update.log

.EXAMPLE
  .\scripts\update.ps1 -DryRun    # only look
#>
param(
    [switch]$DryRun,
    [int]$ConnectSec = 45,
    [int]$DownloadSec = 600
)
. "$PSScriptRoot\_common.ps1"

function Stop-Update([string]$State, [string]$Code, [string]$Level, [string]$Message) {
    Write-Log $Level $Message
    Set-Status 'update' $State $Code
}

function Invoke-Git([string[]]$GitArgs, [int]$Timeout = 30) {
    # @{ Code; Out }. git is ended when it takes too long. Never throws, never asks for a password.
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $script:GitExe
    $psi.Arguments = (@('-c', 'credential.interactive=false') + $GitArgs | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $psi.WorkingDirectory = $Root
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8; $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    $psi.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
    $psi.EnvironmentVariables['GCM_INTERACTIVE'] = 'never'
    try {
        $p = [Diagnostics.Process]::Start($psi)
        $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($Timeout * 1000)) {
            try { & taskkill.exe /T /F /PID $p.Id 2>&1 | Out-Null } catch { }
            return @{ Code = -2; Out = "no answer within $Timeout s" }
        }
        $p.WaitForExit()
        $text = $out.Result.Trim()
        if ($p.ExitCode -ne 0) { $text = ($text + ' ' + $err.Result.Trim()).Trim() }
        return @{ Code = $p.ExitCode; Out = $text }
    } catch { return @{ Code = -1; Out = "$_" } }
}

function Update-Folder {
    $settings = Read-Settings
    if ($settings -and $settings.auto_update -eq $false) { Stop-Update 'skipped' 'disabled' 'INFO' 'Automatic update is switched off in the settings.'; return }
    $git = Get-Command git.exe -ErrorAction SilentlyContinue
    if (-not $git) { Stop-Update 'warn' 'not_git' 'WARN' 'No automatic update: git is not installed. Run bat\setup.bat.'; return }
    $script:GitExe = $git.Source

    $top = Invoke-Git @('rev-parse', '--show-toplevel')
    if ($top.Code -ne 0 -or [IO.Path]::GetFullPath($top.Out).TrimEnd('\') -ne [IO.Path]::GetFullPath($Root).TrimEnd('\')) {
        Stop-Update 'warn' 'not_git' 'WARN' "No automatic update: this folder is not connected to GitHub. Run bat\setup.bat. $(if ($top.Code -ne 0) { $top.Out })"; return
    }
    $upstream = Invoke-Git @('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}')
    if ($upstream.Code -ne 0) { Stop-Update 'skipped' 'not_git' 'INFO' 'No automatic update: this branch has no counterpart on GitHub.'; return }
    $remote = ($upstream.Out -split '/')[0]

    Set-Status 'update' 'running' 'fetch'
    # The network is often late after switching the PC on, so ask again until the time is over.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $answer = Invoke-Git @('ls-remote', '--quiet', '--heads', $remote) ([Math]::Max(5, [Math]::Min(20, [int]($ConnectSec - $clock.Elapsed.TotalSeconds))))
        if ($answer.Code -eq 0 -or $answer.Out -match 'Authentication failed|not found|could not read Username|does not appear to be a git') { break }
        if ($clock.Elapsed.TotalSeconds + 5 -ge $ConnectSec) { break }
        Start-Sleep -Seconds 5
    } while ($true)
    if ($answer.Code -eq 0) { $answer = Invoke-Git @('-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=30', 'fetch', '--quiet', $remote) $DownloadSec }
    if ($answer.Code -ne 0) { Stop-Update 'warn' 'offline' 'WARN' "GitHub cannot be reached; starting the present version. $($answer.Out)"; return }

    $head = (Invoke-Git @('rev-parse', '--short', 'HEAD')).Out
    $count = Invoke-Git @('rev-list', '--left-right', '--count', 'HEAD...@{u}')
    if ($count.Code -ne 0) { Stop-Update 'warn' 'failed' 'WARN' "Cannot compare with $($upstream.Out): $($count.Out)"; return }
    $ahead, $behind = $count.Out -split '\s+' | ForEach-Object { [int]$_ }
    if ($behind -eq 0) { Write-Log 'OK' "Up to date ($head)."; Set-Status 'update' 'done' 'up_to_date' @{ head = $head }; return }
    if ($ahead -gt 0) { Stop-Update 'warn' 'diverged' 'WARN' "NOT updated: this PC has $ahead commit(s) that $($upstream.Out) does not have. Nothing was changed."; return }
    $changed = Invoke-Git @('status', '--porcelain', '--untracked-files=no')
    if ($changed.Code -ne 0 -or $changed.Out) {
        Stop-Update 'warn' 'local_changes' 'WARN' "NOT updated: program files were changed on this PC. Nothing was thrown away. $(($changed.Out -split "`n" | Select-Object -First 8) -join ' | ')"; return
    }
    if ($DryRun) { Write-Log 'INFO' "DRY RUN: $behind update(s) would be installed on $head."; return }

    $merge = Invoke-Git @('merge', '--ff-only', '--quiet', '@{u}') 120
    if ($merge.Code -ne 0) { Stop-Update 'warn' 'merge_failed' 'WARN' "NOT updated, the folder is unchanged: $($merge.Out)"; return }
    $new = (Invoke-Git @('rev-parse', '--short', 'HEAD')).Out
    Write-Log 'OK' "Updated $head -> $new ($behind commit(s))."
    Set-Status 'update' 'done' 'updated' @{ from = $head; to = $new }
}

try { Update-Folder }
catch { Stop-Update 'warn' 'failed' 'WARN' "The update check failed; starting the present version. $_" }
exit 0
