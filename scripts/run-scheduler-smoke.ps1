param(
  [int]$Count = 5,
  [int]$WindowSeconds = 60,
  [int]$StartAfterSeconds = 45,
  [switch]$Wait,
  [switch]$KeepTasks
)

$ErrorActionPreference = "Stop"

function Get-SmokeEvents {
  param(
    [Parameter(Mandatory = $true)]
    [string]$RunId,

    [Parameter(Mandatory = $true)]
    [string]$LogDir
  )

  $escaped = [regex]::Escape($RunId)
  Get-ChildItem -Path $LogDir -Filter "scheduler-smoke-$RunId-*.json" -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match "^scheduler-smoke-$escaped-\d+\.json$" } |
    ForEach-Object { Get-Content -Path $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json }
}

if ($Count -lt 1) {
  throw "Count must be at least 1."
}
if ($WindowSeconds -lt $Count) {
  throw "WindowSeconds must be at least Count so each task can get a unique second."
}
if ($StartAfterSeconds -lt 15) {
  throw "StartAfterSeconds must be at least 15 so Task Scheduler has time to register."
}

$taskPrefix = "RelaySmokeTest"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
$runner = Join-Path $repo "scripts\scheduler-smoke-hidden.vbs"
$logDir = Join-Path $repo "scheduler\logs"
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$runId = (Get-Date).ToString("yyyyMMdd-HHmmss")
$logPath = Join-Path $logDir "scheduler-smoke-$runId.jsonl"
$planPath = Join-Path $logDir "scheduler-smoke-$runId-plan.json"
$windowStart = (Get-Date).AddSeconds($StartAfterSeconds)
$offsets = [System.Collections.Generic.HashSet[int]]::new()

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Set-Location $repo

while ($offsets.Count -lt $Count) {
  [void]$offsets.Add((Get-Random -Minimum 0 -Maximum $WindowSeconds))
}

$planned = @()
$index = 1
foreach ($offset in ($offsets | Sort-Object)) {
  $runAt = $windowStart.AddSeconds($offset)
  $taskName = "$taskPrefix`_$runId`_$index"
  $plannedAt = $runAt.ToString("o")
  $actionArgs = "//B //NoLogo `"$runner`" `"$runId`" `"$index`" `"$plannedAt`""
  $action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument $actionArgs -WorkingDirectory $repo
  $trigger = New-ScheduledTaskTrigger -Once -At $runAt
  $settings = New-ScheduledTaskSettingsSet `
    -Hidden `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -WakeToRun `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

  Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description "Temporary Relay scheduler smoke test. Writes one log line and does not send email." `
    -Force | Out-Null

  $planned += [pscustomobject]@{
    index = $index
    taskName = $taskName
    plannedAt = $plannedAt
  }
  $index += 1
}

$manifest = [ordered]@{
  runId = $runId
  count = $Count
  windowStart = $windowStart.ToString("o")
  logPath = $logPath
  tasks = $planned
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content -Path $planPath -Encoding UTF8

Write-Host "Run ID: $runId"
Write-Host "Log: $logPath"
Write-Host "Plan: $planPath"
Write-Host "Scheduled temporary hidden tasks:"
foreach ($task in $planned) {
  Write-Host "$($task.index). $($task.taskName) at $($task.plannedAt)"
}

if (-not $Wait) {
  exit 0
}

$deadline = ($planned | ForEach-Object { [DateTimeOffset]::Parse($_.plannedAt) } | Sort-Object | Select-Object -Last 1).AddSeconds(90)
do {
  Start-Sleep -Seconds 5
  $seen = @(Get-SmokeEvents -RunId $runId -LogDir $logDir)
} while ($seen.Count -lt $Count -and [DateTimeOffset]::Now -lt $deadline)

$events = @(Get-SmokeEvents -RunId $runId -LogDir $logDir)

if (-not $KeepTasks) {
  foreach ($task in $planned) {
    & schtasks.exe /Delete /TN "\$($task.taskName)" /F | Out-Null
  }
}

Write-Host "Observed $($events.Count) of $Count task fire(s)."
foreach ($event in ($events | Sort-Object index)) {
  Write-Host "$($event.index). planned $($event.plannedAt) | fired $($event.firedAt)"
}

if ($events.Count -ne $Count) {
  exit 1
}
