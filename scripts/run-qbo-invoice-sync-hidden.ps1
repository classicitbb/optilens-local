param(
    [string] $ProjectRoot = "",
    [string] $NodePath = "",
    [switch] $Apply
)

$ErrorActionPreference = "Stop"

if (-not $ProjectRoot) {
    $ProjectRoot = Split-Path -Parent $PSScriptRoot
}

# The updater checks Task Scheduler and the sync lock for an existing run.
# Do not enter another sync while a stop handoff has explicitly begun.
$drainMarker = Join-Path $ProjectRoot "data\update-drain.requested"
if (Test-Path -LiteralPath $drainMarker) {
    $age = (Get-Date) - (Get-Item -LiteralPath $drainMarker).LastWriteTime
    if ($age.TotalMinutes -ge 0 -and $age.TotalMinutes -lt 10) {
        Write-Host "OptiLens update is draining work; the next scheduled sync will run normally."
        exit 0
    }
}

$node = if ($NodePath) { $NodePath } else { (Get-Command node -ErrorAction Stop).Source }
if (-not (Test-Path -LiteralPath $node)) {
    throw "Node executable not found at $node"
}
$cli = Join-Path $ProjectRoot "scripts\sync-qbo-invoices.js"
if (-not (Test-Path -LiteralPath $cli)) {
    throw "QBO invoice sync script not found at $cli"
}

$arguments = @($cli)
if ($Apply) { $arguments += "--apply" }
& $node @arguments
exit $LASTEXITCODE
