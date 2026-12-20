# Persistent, loopback-only Harley server supervisor. Run by Task Scheduler.
$ErrorActionPreference = 'Continue'
$repoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$python = Join-Path $repoDir '.venv\Scripts\python.exe'
$server = Join-Path $repoDir 'crumbs_hud.py'
$logDir = Join-Path $repoDir 'logs'
$port = 8778

if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    throw "Project Python environment is missing: $python"
}
if (-not (Test-Path -LiteralPath $server -PathType Leaf)) {
    throw "Crumbs server is missing: $server"
}
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$env:PORT = [string]$port
$env:CRUMBS_SERVER_ROLE = 'harley'
# Validate the full Python environment on every supervisor boot before the
# game can serve the login page. The game process never receives Prime's key.
$dependencyCheck = & $python -m pip check 2>&1
if ($LASTEXITCODE -ne 0) {
    throw ("Python dependency check failed: " + (($dependencyCheck | Out-String).Trim()))
}
& $python -c "import PIL, crumbs_recovery, melody_agent"
if ($LASTEXITCODE -ne 0) {
    throw 'Game/Melody runtime imports failed; repair the project .venv before serving login.'
}
Write-Output 'Harley boot preflight passed: dependencies and game/Melody imports are healthy.'
$delay = 5

while ($true) {
    Get-ChildItem -LiteralPath $logDir -Filter 'harley-server-*.log' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -Skip 60 |
        Remove-Item -Force -ErrorAction SilentlyContinue
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdout = Join-Path $logDir ("harley-server-$stamp.out.log")
    $stderr = Join-Path $logDir ("harley-server-$stamp.err.log")
    $started = Get-Date
    # --funnel enables account authentication but binds only to 127.0.0.1;
    # Tailscale Funnel already forwards to this exact local endpoint.
    # Single-instance guard: never launch a second HUD over a live one.
    $owner = Get-NetTCPConnection -LocalPort $port -LocalAddress '127.0.0.1' -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($owner) {
        Write-Output ("Port $port already owned by pid $($owner.OwningProcess); waiting.")
        Start-Sleep -Seconds 15
        continue
    }
    # Re-read the game-side settings from the signed-in account before EVERY
    # launch (2026-11-18: the old code read them once at supervisor boot, so
    # a User env change + game restart silently kept the old values).
    # Prime's Groq key stays excluded; it is decrypted only by its own task.
    foreach ($name in @('MELODY_BRAIN','MELODY_PROXY_URL','MELODY_PROXY_TOKEN','MELODY_PROXY_MODEL')) {
        $value = [Environment]::GetEnvironmentVariable($name, 'User')
        if ([string]::IsNullOrWhiteSpace($value)) {
            Remove-Item -LiteralPath ("Env:" + $name) -ErrorAction SilentlyContinue
        } else {
            [Environment]::SetEnvironmentVariable($name, $value, 'Process')
        }
    }
    Remove-Item Env:\GROQ_API_KEY -ErrorAction SilentlyContinue
    $proc = Start-Process -FilePath $python -ArgumentList ('"' + $server + '" --funnel') `
        -WorkingDirectory $repoDir -WindowStyle Hidden -RedirectStandardOutput $stdout `
        -RedirectStandardError $stderr -PassThru
    # Hang detector: restart the HUD if it is alive but /api/health stops answering.
    Start-Sleep -Seconds 30
    $fails = 0
    while (-not $proc.HasExited) {
        try {
            $h = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 10
            if ($h.ok) { $fails = 0 } else { $fails++ }
        } catch { $fails++ }
        if ($fails -ge 4) {
            Write-Output 'HUD health failed 4x - restarting'
            & taskkill.exe /PID $proc.Id /T /F | Out-Null
            break
        }
        Start-Sleep -Seconds 30
    }
    if (((Get-Date) - $started).TotalMinutes -ge 10) { $delay = 5 }
    Start-Sleep -Seconds $delay
    $delay = [Math]::Min(60, $delay * 2)
}
