param(
    [string] $ProjectRoot = "",
    [int] $Port = 8080,
    [string] $HealthUrl = "http://127.0.0.1:8080/api/health/live"
)

$ErrorActionPreference = "Stop"

if (-not $ProjectRoot) {
    $ProjectRoot = Split-Path -Parent $PSScriptRoot
}

$maintenanceLock = Join-Path $ProjectRoot "data\maintenance.lock"
$stopMarker = Join-Path $ProjectRoot "data\service-stop.requested"
if (Test-Path $stopMarker) {
    Write-Host "OptiLens Local is intentionally stopped. Skipping watchdog restart."
    return
}
if (Test-Path $maintenanceLock) {
    $age = (Get-Date) - (Get-Item $maintenanceLock).LastWriteTime
    if ($age.TotalMinutes -lt 15) {
        Write-Host "OptiLens Local is being updated. Skipping watchdog restart."
        return
    }
    Remove-Item -LiteralPath $maintenanceLock -Force -ErrorAction SilentlyContinue
}

if ($HealthUrl -eq "http://127.0.0.1:8080/api/health/live" -and $Port -ne 8080) {
    $HealthUrl = "http://127.0.0.1:$Port/api/health/live"
}

function Start-OptiLensIisSite {
    # Hosts that serve HTTPS from Node directly have no IIS; skip quietly.
    if (-not (Get-Module -ListAvailable -Name WebAdministration)) { return }
    try {
        Import-Module WebAdministration -ErrorAction Stop
        $site = Get-Website -Name "Default Web Site" -ErrorAction SilentlyContinue
        if (-not $site) {
            $site = Get-Website | Where-Object { $_.PhysicalPath -eq "C:\inetpub\optilens-local-proxy" } | Select-Object -First 1
        }
        if ($site -and $site.State -ne "Started") {
            Start-Website -Name $site.Name
            Write-Host "Started IIS site '$($site.Name)'."
        }
    } catch {
        Write-Host "IIS site check failed: $($_.Exception.Message)"
    }
}

$isHealthy = $false

$reason = "is not responding"
$stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"

# One slow answer (a long sync or report can stall the event loop briefly) must not
# trigger a restart, so retry once before declaring the service down.
for ($attempt = 1; $attempt -le 2 -and -not $isHealthy; $attempt++) {
    try {
        $response = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 10
        $isHealthy = [bool] $response.service
    } catch {
        $isHealthy = $false
        if ($attempt -lt 2) { Start-Sleep -Seconds 5 }
    }
}

# The live-data gateway feeds Admin > Orders on the website. If it is meant to run
# but has not reached the cloud for several minutes, restart the service so the
# worker reconnects.
# At most one such restart per 30 minutes, so a website outage cannot cause a restart loop.
if ($isHealthy -and $response.liveGateway -and $response.liveGateway.running -and $response.liveGateway.stale) {
    $gatewayMarker = Join-Path $ProjectRoot "data\gateway-restart.last"
    $recent = (Test-Path $gatewayMarker) -and (((Get-Date) - (Get-Item $gatewayMarker).LastWriteTime).TotalMinutes -lt 30)
    if ($recent) {
        Write-Host "$stamp Live-data gateway is stale; a restart was already tried in the last 30 minutes."
    } else {
        Set-Content -LiteralPath $gatewayMarker -Value $stamp
        $isHealthy = $false
        $reason = "live-data gateway has not reached the website for 5+ minutes"
    }
}

if (-not $isHealthy) {
    Write-Host "$stamp OptiLens Local $reason. Restarting..."
    & (Join-Path $PSScriptRoot "stop-app.ps1") -Port $Port
    & (Join-Path $PSScriptRoot "start-app.ps1") -ProjectRoot $ProjectRoot -Port $Port
} else {
    Write-Host "$stamp OptiLens Local is responding at $HealthUrl."
}

Start-OptiLensIisSite

# Infallibility supervisor check: ensure host monitor tray process is running
$monitorProc = Get-Process -Name "OptiLensHostMonitor" -ErrorAction SilentlyContinue
if (-not $monitorProc) {
    Write-Host "OptiLensHostMonitor process is offline. Restarting monitor..."
    & (Join-Path $PSScriptRoot "start-monitor.ps1") -ProjectRoot $ProjectRoot -Port $Port
}

