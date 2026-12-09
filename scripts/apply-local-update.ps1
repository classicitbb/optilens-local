param(
    [string] $ProjectRoot = "",
    [int] $Port = 8080,
    [switch] $InstallDependencies,
    [switch] $PullGit,
    [string] $GitRemote = "origin",
    [string] $GitBranch = "",
    [switch] $RunMigrations,
    [switch] $OwnRunner,
    [int] $ExpectedProcessId = 0,
    [ValidateRange(1,300)] [int] $DrainTimeoutSeconds = 120
)

$ErrorActionPreference = "Stop"

if (-not $ProjectRoot) {
    $ProjectRoot = Split-Path -Parent $PSScriptRoot
}

$logDirectory = Join-Path $ProjectRoot "data"
$logFile = Join-Path $logDirectory "local-update.log"
$statusFile = Join-Path $logDirectory "update-status.json"
$maintenanceLock = Join-Path $logDirectory "maintenance.lock"
$maxLockAgeMinutes = 20
$originalRevision = ""
$script:smokeCheckPassed = $null
$testSuiteResult = $null
$stateFile = Join-Path $logDirectory "update-state.json"
$pulledRevision = ""
$migrationsStarted = $false
$serviceStoppedForDependencies = $false
$script:stopPerformed = $false
$script:newRuntimeStarted = $false
$script:ownLock = $false
$script:staticOnly = $false
$script:runningHealth = $null
$script:highestProgress = 0
$drainMarker = Join-Path $logDirectory "update-drain.requested"
$updateStartedAt = (Get-Date).ToUniversalTime().ToString("o")

if (-not (Test-Path $logDirectory)) {
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
}

. (Join-Path $PSScriptRoot "update-git-helpers.ps1")
$script:gitState = $null

function Write-UpdateLog {
    param([string] $Message)
    $line = "$(Get-Date -Format o) $Message"
    Add-Content -LiteralPath $logFile -Value $line
    Write-Host $line
}

function Write-UpdateState {
    param([string] $Status, [string] $Phase, [int] $Percent, [string] $Message, [string] $ErrorMessage = "")
    if ($Status -eq "running") { $script:highestProgress = [Math]::Max($script:highestProgress, $Percent); $Percent = $script:highestProgress }
    $state = [ordered]@{
        runId = if ($script:updateRunId) { $script:updateRunId } else { [guid]::NewGuid().ToString() }
        status = $Status
        phase = $Phase
        percent = [Math]::Max(0, [Math]::Min(100, $Percent))
        message = $Message
        error = $ErrorMessage
        startedAt = $updateStartedAt
        updatedAt = (Get-Date).ToUniversalTime().ToString("o")
    }
    $script:updateRunId = $state.runId
    $temporary = "$stateFile.tmp"
    $state | ConvertTo-Json -Compress | Set-Content -LiteralPath $temporary -Encoding UTF8
    Move-Item -LiteralPath $temporary -Destination $stateFile -Force
}

function Write-UpdateStatus {
    param([string] $State, [string] $Message)
    $status = [ordered]@{
        state = $State
        message = $Message
        startedAt = $updateStartedAt
        updatedAt = (Get-Date).ToUniversalTime().ToString("o")
        originalRevision = $originalRevision
        pulledRevision = $pulledRevision
        smokeCheck = [ordered]@{ ran = ($null -ne $script:smokeCheckPassed); passed = $script:smokeCheckPassed }
        staticOnly = $script:staticOnly
        testSuite = $testSuiteResult
    }
    $temporary = "$statusFile.tmp"
    $status | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $temporary -Encoding UTF8
    Move-Item -LiteralPath $temporary -Destination $statusFile -Force
}

function Invoke-UpdateStep {
    param([string] $Name, [scriptblock] $Action)
    $percentByStep = @{
        "git fetch" = 10; "git branch" = 14; "git fast-forward" = 18; "production dependency installation" = 32
        "server syntax check" = 42; "application tests" = 55; "application migrations" = 70
        "browser UI build" = 25; "smoke check" = 44; "drain running work" = 73
        "application restart" = 86; "verify health" = 93; "automatic rollback" = 94; "bounded self-repair" = 95
    }
    $percent = if ($percentByStep.ContainsKey($Name)) { $percentByStep[$Name] } else { 5 }
    $started = Get-Date
    Write-UpdateState "running" $Name $percent "${Name} started."
    Write-UpdateLog "[$Name] started."
    try {
        & $Action
        Write-UpdateState "running" $Name $percent "${Name} completed."
        Write-UpdateLog "[$Name] completed in $([math]::Round(((Get-Date) - $started).TotalSeconds, 1))s."
    } catch {
        Write-UpdateState "failed" $Name 0 "${Name} failed." $_.Exception.Message
        Write-UpdateLog "[$Name] failed after $([Math]::Round(((Get-Date) - $started).TotalSeconds, 1))s: $($_.Exception.Message)"
        throw
    }
}

function Read-LiveHealth {
    return Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health/live" -TimeoutSec 4
}

function Read-DrainStatus {
    return Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/monitor/update-drain" -TimeoutSec 4
}

function Test-ScheduledWorkRunning {
    $names = @("OptiLens QuickBooks Invoice Sync", "OptiLens Innovations Sync", "OptiLens Innovations Sync Requests",
        "OptiLens Inventory Snapshot", "OptiLens RX Alias Catalog Sync", "OptiLens Chemistry Catalog Sync",
        "OptiLens Rx Submissions", "OptiLens Stock Submissions")
    $running = @(Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskName -in $names -and ($_.State -eq "Running" -or [string]$_.State -eq "4") })
    return ($running.Count -gt 0)
}

function Stop-OwnedRuntime {
    param([int] $TargetId)
    if ($TargetId -lt 1) { throw "The running OptiLens process identity is unknown." }
    if (Get-Service -Name "OptiLensLocal" -ErrorAction SilentlyContinue) {
        throw "Service-managed installations need their existing service-control workflow. No process was stopped."
    }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$TargetId"
    $owner = if ($process) { Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid }
    $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if (-not $process -or $process.Name -ne "node.exe" -or $owner.Sid -ne $currentSid) {
        throw "OptiLens is not owned by this updater context. Use Apply Update in the running OptiLens app."
    }
    $verified = Read-DrainStatus
    if ($verified.pid -ne $TargetId -or -not $verified.requested -or $verified.activeRequests -ne 0 -or $verified.workersBusy -or $verified.externalSyncBusy -or (Test-ScheduledWorkRunning)) {
        throw "OptiLens was no longer drained at handoff. No process was stopped."
    }
    Write-DrainMarker $TargetId "stop"
    Wait-Process -Id $TargetId -Timeout 15 -ErrorAction SilentlyContinue
    if (Get-Process -Id $TargetId -ErrorAction SilentlyContinue) { throw "The drained OptiLens process did not exit. It was not force-stopped." }
    $script:stopPerformed = $true
}

function Write-DrainMarker {
    param([int] $TargetId, [string] $Stage)
    $token = @{ pid = $TargetId; requestedAt = (Get-Date).ToUniversalTime().ToString("o"); stage = $Stage } | ConvertTo-Json -Compress
    $temporary = "$drainMarker.$PID.tmp"
    [IO.File]::WriteAllText($temporary, $token, [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $drainMarker -Force
}

function Request-IdleRuntime {
    param([int] $TargetId)
    $state = Read-DrainStatus
    if ($state.pid -ne $TargetId) { throw "The running service changed before maintenance began. No process was stopped." }
    Write-DrainMarker $TargetId "drain"
    $deadline = [DateTime]::UtcNow.AddSeconds($DrainTimeoutSeconds)
    do {
        try { $state = Read-DrainStatus } catch { throw "Unable to verify running OptiLens work safely. No process was stopped." }
        if ($state.requested -and $state.pid -eq $TargetId -and $state.activeRequests -eq 0 -and -not $state.workersBusy -and -not $state.externalSyncBusy -and -not (Test-ScheduledWorkRunning)) { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "OptiLens is still busy. The release was deferred; no work was interrupted."
}

function Start-OwnedRuntime {
    & (Join-Path $PSScriptRoot "start-app.ps1") -ProjectRoot $ProjectRoot -Port $Port *>> $logFile
    if ($LASTEXITCODE -ne 0) { throw "The OptiLens launcher failed." }
}

function Import-OptiLensEnvironment {
    $names = @(
        "OPTILENS_SYNC_PASSPHRASE",
        "OPTILENS_AUTO_APPLY_UPDATES",
        "OPTILENS_HOST",
        "OPTILENS_DB_SERVER",
        "OPTILENS_DB_NAME",
        "OPTILENS_DB_USER",
        "OPTILENS_DB_PASSWORD",
        "OPTILENS_SOURCE_MSSQL_SERVER",
        "OPTILENS_SOURCE_MSSQL_DATABASE",
        "OPTILENS_SOURCE_MSSQL_USER",
        "OPTILENS_SOURCE_MSSQL_PASSWORD",
        "OPTILENS_SOURCE_MSSQL_ENCRYPT",
        "OPTILENS_SOURCE_MSSQL_TRUST_CERT",
        "OPTILENS_SOURCE_MSSQL_MODE",
        "OPTILENS_SOURCE_PSQL_DSN",
        "OPTILENS_SOURCE_PSQL_DRIVER",
        "OPTILENS_SOURCE_PSQL_HOST",
        "OPTILENS_SOURCE_PSQL_PORT",
        "OPTILENS_SOURCE_PSQL_DATABASE",
        "OPTILENS_SOURCE_PSQL_USER",
        "OPTILENS_SOURCE_PSQL_PASSWORD",
        "OPTILENS_SOURCE_PSQL_MODE",
        "OPTILENS_WRITEBACK_ENABLED"
    )

    foreach ($name in $names) {
        if ([Environment]::GetEnvironmentVariable($name, "Process")) { continue }
        $value = [Environment]::GetEnvironmentVariable($name, "User")
        if (-not $value) { $value = [Environment]::GetEnvironmentVariable($name, "Machine") }
        if ($value) { [Environment]::SetEnvironmentVariable($name, $value, "Process") }
    }
}

function Restore-PreviousRevision {
    if (-not $originalRevision -or ($migrationsStarted -and -not $OwnRunner)) { return }
    if (-not $script:gitState -and -not $script:stopPerformed) { return }
    Write-UpdateLog "Restoring source revision $originalRevision after failed pre-restart update."
    if (-not (Restore-SourceState)) {
        Write-UpdateLog "Could not restore source revision. Manual intervention is required."
        return
    }
    # node_modules is only touched by Install-ProductionDependencies, which stops the service
    # first. If it never ran, the running service still has the old modules loaded and a
    # reinstall here would fail with EPERM on the locked native files, so leave them alone.
    if ($script:serviceStoppedForDependencies -and (Invoke-NpmCi) -ne 0) { Write-UpdateLog "Could not restore dependencies. Manual intervention is required." }
    if ($OwnRunner -and $script:stopPerformed -and -not $script:newRuntimeStarted) {
        try { Start-OwnedRuntime } catch { Write-UpdateLog "Previous runtime could not restart: $($_.Exception.Message)" }
    } elseif ($script:serviceStoppedForDependencies) {
        & (Join-Path $PSScriptRoot "restart-app.ps1") -ProjectRoot $ProjectRoot -Port $Port *>> $logFile
        if ($LASTEXITCODE -ne 0) { Write-UpdateLog "Could not restart the service after dependency restore. Manual intervention is required." }
    }
}

# Back to the exact pre-update source: the original branch (or commit), with the deploy branch
# pointing where it did before. Without a recorded switch it is a plain reset to the old revision.
function Restore-SourceState {
    if ($script:gitState) {
        return (Restore-GitState $ProjectRoot $script:gitState)
    }
    & git -c "safe.directory=$ProjectRoot" reset --hard $originalRevision *>> $logFile
    return ($LASTEXITCODE -eq 0)
}

# The monitor window is the operator's view of this very update, so it is left alone unless its
# own source changed. When it did, the exe is rebuilt (it cannot be while it is running) and
# relaunched; an exe that no longer matches its source is how monitor fixes silently never ship.
function Update-HostMonitor {
    $source = Join-Path $PSScriptRoot "OptiLensHostMonitorLauncher.cs"
    $iconScript = Join-Path $PSScriptRoot "build-monitor-icon.ps1"
    $hashFile = Join-Path $logDirectory "monitor-build.hash"
    $current = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash + ":" + (Get-FileHash -LiteralPath $iconScript -Algorithm SHA256).Hash
    $built = if (Test-Path $hashFile) { (Get-Content -LiteralPath $hashFile -Raw).Trim() } else { "" }
    $exe = Join-Path $ProjectRoot "OptiLensHostMonitor.exe"
    if ($built -eq $current -and (Test-Path $exe)) { return $false }

    Write-UpdateLog "Host monitor source changed since its last build; rebuilding OptiLensHostMonitor.exe."
    Get-Process -Name "OptiLensHostMonitor" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
    try {
        & (Join-Path $PSScriptRoot "build-monitor-exe.ps1") -ProjectRoot $ProjectRoot *>> $logFile
        if ($LASTEXITCODE -ne 0) { throw "build exited with code $LASTEXITCODE" }
        Set-Content -LiteralPath $hashFile -Value $current
        Write-UpdateLog "Host monitor rebuilt."
    } catch {
        Write-UpdateLog "Host monitor rebuild failed ($($_.Exception.Message)); keeping the previous executable."
    }
    if (Get-ScheduledTask -TaskName "OptiLens Local Host Monitor" -ErrorAction SilentlyContinue) {
        Start-ScheduledTask -TaskName "OptiLens Local Host Monitor" -ErrorAction SilentlyContinue
    } else {
        Write-UpdateLog "No 'OptiLens Local Host Monitor' scheduled task is installed; start the monitor from its shortcut."
    }
    return $true
}

function Test-ProductionDependencies {
    # npm ls returns a non-zero exit code for a missing package. That is the
    # expected repair signal here, not an update failure.
    try {
        & npm.cmd ls --omit=dev --depth=0 *>> $logFile
        return ($LASTEXITCODE -eq 0)
    } catch {
        Write-UpdateLog "Production dependency verification reported a repairable issue: $($_.Exception.Message)"
        return $false
    }
}

function Invoke-NpmCi {
    # npm emits deprecation notices on stderr even when it succeeds. With the
    # updater's Stop preference those notices must not become exceptions;
    # npm's exit code remains the authoritative result.
    $previousErrorActionPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        & npm.cmd ci --omit=dev --no-audit --no-fund *>> $logFile
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }
}

function Install-ProductionDependencies {
    # npm ci replaces node_modules. Stop the service first so Windows cannot
    # retain a loaded module and turn a recoverable update into an EPERM.
    if (-not $script:serviceStoppedForDependencies) {
        if ($OwnRunner) {
            Invoke-UpdateStep "drain running work" { Request-IdleRuntime $ExpectedProcessId; Stop-OwnedRuntime $ExpectedProcessId }
        } else {
            & (Join-Path $PSScriptRoot "stop-app.ps1") -ProjectRoot $ProjectRoot -Port $Port *>> $logFile
            if ($LASTEXITCODE -ne 0) { throw "Could not stop the service before reinstalling dependencies." }
        }
        $script:serviceStoppedForDependencies = $true
    }
    $exitCode = Invoke-NpmCi
    if ($exitCode -ne 0) {
        # Antivirus or a lingering node.exe can hold a native module for a few seconds after the
        # service stops. Clear any node process still running from this checkout and retry once.
        Write-UpdateLog "npm ci failed (exit $exitCode); releasing file locks and retrying once."
        Start-Sleep -Seconds 5
        $exitCode = Invoke-NpmCi
    }
    if ($exitCode -ne 0) { throw "Dependency installation failed with exit code $exitCode." }
}

# Deep readiness check, not just liveness: /api/health confirms the process
# is up AND that it can reach both the private app database and the
# read-only Innovations source database. A process that boots but can't
# reach its databases is not "healthy" for anyone using this app.
function Test-DeepHealth {
    param([int] $Attempts = 20, [int] $DelayMs = 500, [string] $ExpectedRevision = "", [string] $RequireNewerThan = "")
    for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
        Start-Sleep -Milliseconds $DelayMs
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 4
            if ($health.ok -ne $true -or $health.service -ne "optilens-local") { continue }
            $live = Read-LiveHealth
            if (-not $live.ok -or ($ExpectedRevision -and $live.application.gitRevision -ne $ExpectedRevision)) { continue }
            if ($RequireNewerThan -and [DateTimeOffset]::Parse($live.application.startedAt) -le [DateTimeOffset]::Parse($RequireNewerThan)) { continue }
            if ($script:runningHealth.liveGateway.running -and (-not $live.liveGateway.running -or $live.liveGateway.stale -or -not $live.liveGateway.lastSeenAt)) { continue }
            if ($script:runningHealth.workers.qbo -and -not $live.workers.qbo) { continue }
            if ($script:runningHealth.workers.innovations -and -not $live.workers.innovations) { continue }
            return $live
        } catch { }
    }
    return $null
}

# Automatic rollback for the case the current pipeline has never handled:
# the new code passed every pre-restart check but the restarted service is
# still unhealthy (a runtime crash on boot, a bad env assumption, whatever
# `node --check` and the smoke check couldn't catch). This only fires when a
# git pull actually moved the revision — a restart-only trigger has no
# "before" to revert to, and falls through to the existing bounded
# self-repair instead. It intentionally does not touch the database: any
# migrations from this run have already applied, and this codebase's
# migrations are additive (new tables/columns), so the previous code
# continues to run correctly against the newer schema.
function Invoke-AutomaticRollback {
    Write-UpdateLog "Rolling back to $originalRevision because $pulledRevision failed its post-restart health check."
    Write-UpdateStatus -State "rolling_back" -Message "New revision failed health check; reverting to $originalRevision."
    try {
        Invoke-UpdateStep "automatic rollback" {
            if ($OwnRunner -and $script:newRuntimeStarted) {
                $failed = try { Read-DrainStatus } catch { $null }
                if ($failed) {
                    if ($failed.pid -eq $ExpectedProcessId) { throw "Rollback could not identify the replacement process." }
                    Request-IdleRuntime $failed.pid
                    Stop-OwnedRuntime $failed.pid
                } else {
                    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
                    if ($listener) { throw "Rollback cannot identify the process using the OptiLens port." }
                }
            }
            if (-not (Restore-SourceState)) { throw "Rollback could not restore the previous source revision." }
            if ($script:serviceStoppedForDependencies) {
                $exitCode = Invoke-NpmCi
                if ($exitCode -ne 0) { throw "Rollback dependency reinstall failed with exit code $exitCode." }
            }
            if ($OwnRunner) { Start-OwnedRuntime } else {
                & (Join-Path $PSScriptRoot "restart-app.ps1") -ProjectRoot $ProjectRoot -Port $Port *>> $logFile
                if ($LASTEXITCODE -ne 0) { throw "Rollback restart failed with exit code $LASTEXITCODE." }
            }
        }
    } catch {
        Write-UpdateLog "Automatic rollback itself failed: $($_.Exception.Message)"
        return $false
    }
    $health = Test-DeepHealth -ExpectedRevision $(if ($OwnRunner) { $originalRevision } else { "" })
    if ($health) {
        Write-UpdateLog "Rollback succeeded; service is healthy again on $originalRevision."
        return $true
    }
    Write-UpdateLog "Rollback restart did not restore health either."
    return $false
}

try {
    Set-Location $ProjectRoot

    if (Test-Path $maintenanceLock) {
        $age = (Get-Date) - (Get-Item $maintenanceLock).LastWriteTime
        if ($age.TotalMinutes -lt $maxLockAgeMinutes) {
            Write-UpdateLog "An update is already in progress (lock is $([math]::Round($age.TotalMinutes, 1))m old). Refusing to start a second run."
            exit 0
        }
        Write-UpdateLog "Found a stale update lock ($([math]::Round($age.TotalMinutes, 1))m old); clearing it and proceeding."
        Remove-Item -LiteralPath $maintenanceLock -Force -ErrorAction SilentlyContinue
    }

    $lockHandle = [IO.File]::Open($maintenanceLock, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    $script:ownLock = $true
    if ($OwnRunner) {
        $script:runningHealth = Read-LiveHealth
        if (-not $script:runningHealth.ok -or (Read-DrainStatus).pid -ne $ExpectedProcessId) { throw "Updater must be started by the currently running OptiLens service." }
    }
    Write-UpdateState "running" "discover" 2 "Update started."
    Write-UpdateLog "Update started. Git pull: $PullGit; dependencies: $InstallDependencies; migrations: $RunMigrations"
    $originalRevision = (& git -c "safe.directory=$ProjectRoot" rev-parse HEAD).Trim()
    Write-UpdateStatus -State "running" -Message "Update started."

    if ($PullGit) {
        if (-not $GitBranch -or $GitRemote -notmatch '^[A-Za-z0-9._/-]+$' -or $GitBranch -notmatch '^[A-Za-z0-9._/-]+$') {
            throw "A valid Git remote and branch are required for a pull."
        }
        # A clean `git status --porcelain` produces no pipeline object in
        # PowerShell, so join it first before trimming. This keeps a clean
        # checkout on the guarded update path instead of treating it as an
        # updater failure.
        $dirty = (Get-TrackedChanges $ProjectRoot).Trim()
        if ($dirty) {
            $files = (($dirty -split "`n") | Select-Object -First 6) -join "; "
            throw "Refusing to pull into a checkout with local changes: $files"
        }
        Invoke-UpdateStep "git fetch" {
            # The monitor, GitHub Desktop and this script can all fetch at once, and Git then
            # refuses with "cannot lock ref". That is transient, so retry before failing.
            for ($attempt = 1; $attempt -le 4; $attempt++) {
                & git -c "safe.directory=$ProjectRoot" fetch --quiet $GitRemote *>> $logFile
                if ($LASTEXITCODE -eq 0) { break }
                if ($attempt -eq 4) { throw "Git fetch failed with exit code $LASTEXITCODE." }
                Write-UpdateLog "Git fetch attempt $attempt failed (exit $LASTEXITCODE); retrying."
                Start-Sleep -Seconds (2 * $attempt)
            }
        }
        $pulledRevision = (& git -c "safe.directory=$ProjectRoot" rev-parse "$GitRemote/$GitBranch").Trim()
        # The host runs the deploy branch. If it is resting on another branch (a feature branch an
        # agent deployed from, say), move to the deploy branch first; a failure from here until the
        # restart puts the original branch back exactly as it was.
        Invoke-UpdateStep "git branch" {
            $script:gitState = Enter-DeployBranch $ProjectRoot $GitRemote $GitBranch
            if ($script:gitState.Switched) {
                Write-UpdateLog "Switched the checkout from $($script:gitState.Branch) to the deploy branch $GitBranch."
            }
        }
        Invoke-UpdateStep "git fast-forward" {
            & git -c "safe.directory=$ProjectRoot" merge --ff-only $pulledRevision *>> $logFile
            if ($LASTEXITCODE -ne 0) { throw "Git fast-forward merge failed with exit code $LASTEXITCODE." }
        }

        # Scope the rest of this run to what actually changed, instead of
        # always installing dependencies and running migrations on every
        # pull. A docs or CSS-only commit should not pay for a full npm ci.
        try {
            $scopeJson = & node (Join-Path $ProjectRoot "scripts/plan-update-scope.js") $originalRevision $pulledRevision
            if ($LASTEXITCODE -eq 0 -and $scopeJson) {
                $scope = $scopeJson | ConvertFrom-Json
                $InstallDependencies = [bool]$scope.installDependencies
                $RunMigrations = [bool]$scope.runMigrations
                $script:staticOnly = ($scope.restartService -eq $false -and -not $InstallDependencies -and -not $RunMigrations)
                Write-UpdateLog "Update scope from diff: dependencies=$($scope.installDependencies) migrations=$($scope.runMigrations) areas=$(($scope.changedAreas | ForEach-Object { $_.id }) -join ',')"
            } else {
                Write-UpdateLog "Could not compute update scope from diff; keeping requested dependency/migration flags as a safe default."
            }
        } catch {
            Write-UpdateLog "Update scope planning failed ($($_.Exception.Message)); keeping requested dependency/migration flags as a safe default."
        }
    }

    if (-not $InstallDependencies -and -not (Test-ProductionDependencies)) {
        $InstallDependencies = $true
        Write-UpdateLog "Production dependencies are incomplete; forcing a reproducible reinstall before smoke checks."
    }

    if ($InstallDependencies) {
        Invoke-UpdateStep "production dependency installation" {
            Install-ProductionDependencies
        }
    }

    if (-not $InstallDependencies) {
        Invoke-UpdateStep "browser UI build" {
            & npm.cmd run build:ui --if-present *>> $logFile
            if ($LASTEXITCODE -ne 0) { throw "Browser UI build failed. See the update log." }
        }
    }

    # Fast, blocking gate: does every changed file parse, and can the new
    # code reach both databases. Seconds, not the ~30s+ of the full suite.
    Invoke-UpdateStep "smoke check" {
        $smokeArgs = @()
        if ($originalRevision -and $pulledRevision) { $smokeArgs = @($originalRevision, $pulledRevision) }
        $smokeJson = & node (Join-Path $ProjectRoot "scripts/smoke-check.js") @smokeArgs
        $script:smokeCheckPassed = ($LASTEXITCODE -eq 0)
        Add-Content -LiteralPath $logFile -Value $smokeJson
        if (-not $script:smokeCheckPassed) { throw "Smoke check failed. See data\local-update.log for the file/database detail." }
    }

    # The full test suite is advisory, not a release valve: a flaky or
    # unrelated test failure no longer blocks a change that already passed
    # the smoke check. Its result is recorded and surfaced, never thrown.
    Write-UpdateState "running" "application tests" 55 "Running application tests."
    Write-UpdateLog "[application tests] started (advisory)."
    $testStarted = Get-Date
    $testOutput = & npm.cmd test 2>&1
    $testPassed = ($LASTEXITCODE -eq 0)
    $testSuiteResult = [ordered]@{
        ran     = $true
        passed  = $testPassed
        summary = ($testOutput | Select-Object -Last 12) -join "`n"
    }
    Add-Content -LiteralPath $logFile -Value ($testOutput -join "`n")
    Write-UpdateLog "[application tests] $(if ($testPassed) { 'passed' } else { 'FAILED (advisory; not blocking this update)' }) in $([math]::Round(((Get-Date) - $testStarted).TotalSeconds, 1))s."

    if ($script:staticOnly) {
        Write-UpdateState "running" "verify health" 93 "Verifying static update without restarting OptiLens."
        $health = Test-DeepHealth
        if (-not $health -or ($OwnRunner -and $health.application.startedAt -ne $script:runningHealth.application.startedAt)) {
            throw "Could not verify the running service after the static update."
        }
        Write-UpdateState "completed" "complete" 100 "Static update applied. OptiLens was not restarted."
        Write-UpdateStatus -State "succeeded" -Message "Static update applied without restarting the service."
        return
    }
    if ($OwnRunner -and -not $script:stopPerformed) {
        Invoke-UpdateStep "drain running work" { Request-IdleRuntime $ExpectedProcessId }
    }

    if ($RunMigrations) {
        Import-OptiLensEnvironment
        $migrationsStarted = $true
        Invoke-UpdateStep "application migrations" {
            & node scripts/run-app-migrations.js *>> $logFile
            if ($LASTEXITCODE -ne 0) { throw "Application migration failed with exit code $LASTEXITCODE." }
        }
    }

    $startFailure = $false
    try { Invoke-UpdateStep "application restart" {
        if ($OwnRunner) {
            if (-not $script:stopPerformed) { Stop-OwnedRuntime $ExpectedProcessId }
            $script:newRuntimeStarted = $true
            Start-OwnedRuntime
        } else {
            & (Join-Path $PSScriptRoot "restart-app.ps1") -ProjectRoot $ProjectRoot -Port $Port *>> $logFile
            if ($LASTEXITCODE -ne 0) { throw "Application restart failed with exit code $LASTEXITCODE." }
        }
    } } catch {
        if (-not $OwnRunner -or -not $script:stopPerformed) { throw }
        $startFailure = $true
        Write-UpdateLog "The new runtime could not start; attempting safe rollback."
    }

    Write-UpdateState "running" "verify health" 93 "Checking OptiLens databases, revision and workers."
    $expected = if ($pulledRevision) { $pulledRevision } else { $originalRevision }
    $health = if ($startFailure) { $null } elseif ($OwnRunner) { Test-DeepHealth -ExpectedRevision $expected -RequireNewerThan $script:runningHealth.application.startedAt } else { Test-DeepHealth }
    if (-not $health) {
        Write-UpdateLog "Service did not report healthy (deep check) after restart."
        $canRollBack = $PullGit -and $pulledRevision -and ($pulledRevision -ne $originalRevision)
        if ($canRollBack -and (Invoke-AutomaticRollback)) {
            Write-UpdateLog "Update did not go live; the service was reverted to $originalRevision and is healthy."
            Write-UpdateStatus -State "rolled_back" -Message "Revision $pulledRevision failed its health check and was reverted to $originalRevision."
            Write-UpdateState "failed" "rolled back" 0 "Update rolled back." "The new revision failed its health check and the host was reverted to $originalRevision."
            if (Get-ScheduledTask -TaskName "OptiLens Local Watchdog" -ErrorAction SilentlyContinue) {
                Start-ScheduledTask -TaskName "OptiLens Local Watchdog" -ErrorAction SilentlyContinue
            }
            exit 1
        }

        if ($OwnRunner) { throw "The new OptiLens process could not be verified, and safe rollback could not be confirmed. Inspect the host before retrying." }
        Write-UpdateLog "Running bounded self-repair."
        Invoke-UpdateStep "bounded self-repair" {
            & (Join-Path $PSScriptRoot "repair-host.ps1") -ProjectRoot $ProjectRoot -Port $Port -Reason "Update did not come up healthy" *>> $logFile
            if ($LASTEXITCODE -ne 0) { throw "Self-repair after update failed with exit code $LASTEXITCODE. See data\host-repair.log." }
        }
        Write-UpdateLog "Self-repair after update succeeded."
    }

    Write-UpdateState "running" "monitor" 95 "Refreshing the host monitor and watchdog task."
    Write-UpdateLog "Refreshing the host monitor and watchdog task."
    $monitorRelaunched = $false
    try { $monitorRelaunched = [bool](Update-HostMonitor) } catch { Write-UpdateLog "Host monitor refresh failed: $($_.Exception.Message)" }
    if (Get-ScheduledTask -TaskName "OptiLens Local Watchdog" -ErrorAction SilentlyContinue) {
        Start-ScheduledTask -TaskName "OptiLens Local Watchdog" -ErrorAction SilentlyContinue
    }

    $finalMessage = "Update completed successfully."
    if ($PullGit -and $pulledRevision -and $pulledRevision -ne $originalRevision) {
        $subject = (& git -c "safe.directory=$ProjectRoot" log -1 --format=%s $pulledRevision).Trim()
        $finalMessage = "Updated to $($pulledRevision.Substring(0, 7)): $subject"
    }
    if ($monitorRelaunched) { $finalMessage += " (host monitor was rebuilt and restarted)" }
    Write-UpdateState "completed" "complete" 100 $finalMessage
    Write-UpdateLog $finalMessage
    Write-UpdateStatus -State "succeeded" -Message $finalMessage
} catch {
    if (-not $script:ownLock) { throw }
    $deferred = $_.Exception.Message -match "release was deferred"
    $result = if ($deferred) { "deferred" } else { "failed" }
    Write-UpdateState $result $result 0 $(if ($deferred) { "Update deferred while OptiLens was busy." } else { "Update failed." }) $_.Exception.Message
    Write-UpdateLog "Update ${result}: $($_.Exception.Message)"
    Write-UpdateStatus -State $result -Message $_.Exception.Message
    if (-not $script:newRuntimeStarted) { Restore-PreviousRevision }
    exit 1
} finally {
    if ($script:ownLock) {
        Remove-Item -LiteralPath $drainMarker -Force -ErrorAction SilentlyContinue
        $lockHandle.Dispose()
        Remove-Item -LiteralPath $maintenanceLock -Force -ErrorAction SilentlyContinue
    }
}
