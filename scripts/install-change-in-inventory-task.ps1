param(
    [string] $TaskName = "OptiLens Change in Inventory",
    [string] $ProjectRoot = ""
)
# Registers the month-end Change in Inventory pull. Mirrors install-inventory-snapshot-task.ps1.
# Runs daily at 6:00 PM and 7:00 AM; the script itself does nothing except after 5 PM on the
# last weekday of the month, or before 9 AM on the first weekday (the accountant's two windows), and
# skips a month that already has a scheduled run. Reads Innovations read-only, writes only to
# optilens_local and data\inventory-change. Never posts to QuickBooks.
$ErrorActionPreference = "Stop"
if (-not $ProjectRoot) { $ProjectRoot = Split-Path -Parent $PSScriptRoot }
$node = (Get-Command node -ErrorAction Stop).Source
$cli = Join-Path $ProjectRoot "scripts\run-change-in-inventory.js"
if (-not (Test-Path $cli)) { throw "Script not found at $cli" }
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$cli`"" -WorkingDirectory $ProjectRoot
$triggers = @((New-ScheduledTaskTrigger -Daily -At "18:00"), (New-ScheduledTaskTrigger -Daily -At "07:00"))
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Settings $settings `
    -Description "Month-end Change in Inventory: runs the accountant's two Innovations reports read-only, checks them, saves the run to the OptiLens page. No QuickBooks posting." -Force | Out-Null
Write-Host "Installed scheduled task: $TaskName (daily 18:00 and 07:00; acts only in the month-end windows)."
