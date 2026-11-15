<#
.SYNOPSIS
  Convert the 'Crumbs World Melody Prime' scheduled task to windowless operation.

  Run from an ELEVATED PowerShell inside the deployment\ folder of the
  canonical checkout (the one `go hud` jumps to):
      cd C:\Users\lloyd\OneDrive\Desktop\Vault\crumbs-world\deployment
      .\convert_melody_prime_windowless.ps1

  Tier 1 (default): the task launcher runs hidden, and the supervised runner
  launches the proxy under pythonw (no console, ever). No console window
  exists to close, so the "closed the window / console event" death becomes
  impossible. Same user, same logon trigger, same watchdog supervision, same
  999-retry safety net. No password needed.

  Tier 2 (-Independent): additionally survive logoff and reboot-without-logon
  by running whether or not anyone is signed in (AtStartup trigger, stored
  password logon). Only use this if the Windows account HAS a real password;
  if sign-in is PIN/Hello-only with no password, stay on Tier 1.

  v2 (2026-10-23): reconciled against the watchdog runner. The task now
  launches deployment\prime_watchdog.ps1, which supervises
  deployment\start_melody_prime.ps1 (health-checks /healthz, restarts on
  hang or exit). v1 of this draft predated the watchdog and would have
  re-registered the task on the plain runner, silently dropping the
  supervision. v2 keeps the watchdog in place and windowless-ifies around it.
#>
[CmdletBinding()]
param([switch]$Independent)

$ErrorActionPreference = 'Stop'
$taskName = 'Crumbs World Melody Prime'
$repoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$watchdog = Join-Path $PSScriptRoot 'prime_watchdog.ps1'      # what the task launches
$runner = Join-Path $PSScriptRoot 'start_melody_prime.ps1'    # what the watchdog supervises
$pythonw = Join-Path $repoDir '.venv\Scripts\pythonw.exe'
$secretFile = Join-Path $env:LOCALAPPDATA 'CrumbsWorld\secrets\groq-api-key.dpapi'

Write-Output '== Melody Prime windowless conversion (v2, watchdog-aware) =='

# --- Preconditions (nothing is changed until these all pass) ---
if (-not (Test-Path -LiteralPath $watchdog -PathType Leaf)) {
    throw "Watchdog not found: $watchdog (run this from the deployment\ folder of a checkout that has prime_watchdog.ps1)."
}
if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) {
    throw "Supervised runner not found: $runner (run this from the deployment\ folder)."
}
if (-not (Test-Path -LiteralPath $pythonw -PathType Leaf)) {
    throw "pythonw.exe not found at $pythonw — cannot go windowless. (Every CPython venv ships one; check the venv.)"
}
if (-not (Test-Path -LiteralPath $secretFile -PathType Leaf)) {
    throw 'Groq key is not configured; run configure_melody_prime.ps1 first.'
}
$token = [Environment]::GetEnvironmentVariable('MELODY_PROXY_TOKEN', 'User')
if ([string]::IsNullOrWhiteSpace($token)) {
    throw 'MELODY_PROXY_TOKEN is not set for this Windows user; run configure_melody_prime.ps1 first.'
}
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
Write-Output "Account: $account"
Write-Output 'Watchdog supervision stays in place (health-checks + hang restart).'

if ($Independent) {
    Write-Output ''
    Write-Output 'TIER 2 requested: the task will prompt ONCE for your Windows password'
    Write-Output 'and then run whether or not anyone is signed in.'
    Write-Output 'If this account has NO password (PIN / Windows Hello only), press'
    Write-Output 'Ctrl+C NOW and rerun without -Independent.'
    Write-Output ''
}

# --- Step 1: back up the supervised runner, then install the windowless one ---
# The windowless runner is delivered as start_melody_prime.windowless.ps1 and
# is expected to sit next to this script; it gets copied over
# start_melody_prime.ps1. The watchdog (prime_watchdog.ps1) is NOT modified:
# it already spawns the runner with -WindowStyle Hidden, and its own logging
# goes to logs\melody-prime-watchdog.log, so it is window-safe as-is.
$windowlessRunner = Join-Path $PSScriptRoot 'start_melody_prime.windowless.ps1'
if (-not (Test-Path -LiteralPath $windowlessRunner -PathType Leaf)) {
    throw "Windowless runner not found next to this script: $windowlessRunner"
}
Copy-Item -LiteralPath $runner -Destination "$runner.bak" -Force
Copy-Item -LiteralPath $windowlessRunner -Destination $runner -Force
Write-Output "Runner swapped (old copy kept as start_melody_prime.ps1.bak)."
Write-Output 'Watchdog left untouched (already spawns hidden).'

# --- Step 2: re-register the task on the watchdog, with a hidden launcher ---
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
    -Argument "-WindowStyle Hidden -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$watchdog`"" `
    -WorkingDirectory $repoDir
if ($Independent) {
    # Same user (DPAPI key keeps decrypting; the runner does the decrypt as
    # the watchdog's child). Stored-password logon loads the user profile, so
    # ConvertTo-SecureString still works. NEVER use S4U here: it cannot
    # decrypt user-scope DPAPI secrets.
    $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Password -RunLevel Limited
    $trigger = New-ScheduledTaskTrigger -AtStartup
} else {
    $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
}
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Description 'Separate loopback-only Groq gateway for Melody; watchdog-supervised, windowless (no console to close). The game uses only a bearer token.'
Register-ScheduledTask -TaskName $taskName -InputObject $task -Force | Out-Null
Write-Output "Task '$taskName' re-registered (windowless, watchdog kept)."

# --- Step 3: start it and prove she answers ---
Start-ScheduledTask -TaskName $taskName
$deadline = (Get-Date).AddSeconds(30)
$health = $null
while ((Get-Date) -lt $deadline) {
    try { $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8765/healthz' -TimeoutSec 2; break }
    catch { Start-Sleep -Milliseconds 500 }
}
if (-not $health -or -not $health.configured) {
    throw 'Task started but Prime did not become healthy within 30s. Check logs\melody-prime-startup.log (runner) and logs\melody-prime-watchdog.log (watchdog); the key value is not logged.'
}
Write-Output "Prime is healthy (provider=$($health.provider), model=$($health.model))."
Write-Output 'There is no console window anymore — nothing left to close.'
Write-Output ''
Write-Output 'Rollback, if ever needed:'
Write-Output '  Copy-Item .\start_melody_prime.ps1.bak .\start_melody_prime.ps1 -Force'
Write-Output '  .\install_melody_prime.ps1   # restores the original visible-window task on the watchdog'
Write-Output '  Start-ScheduledTask -TaskName ''Crumbs World Melody Prime'''
