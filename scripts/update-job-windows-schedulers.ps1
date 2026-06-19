param(
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"

$taskPrefix = "RelayEmailJob_"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
$runner = Join-Path $repo "scripts\run-due-jobs-hidden.vbs"
$jobsFile = Join-Path $repo "scheduler\jobs.json"
$logDir = Join-Path $repo "scheduler\logs"
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

function Write-RelayStatus {
  param([string]$Message)

  if (-not $Quiet) {
    Write-Host $Message
  }
}

function ConvertTo-RelayTaskName {
  param([Parameter(Mandatory = $true)][string]$JobId)

  $safeId = $JobId -replace "[^A-Za-z0-9_-]", "_"
  return "$taskPrefix$safeId"
}

function Get-RelayPendingJobs {
  if (-not (Test-Path $jobsFile)) {
    return @()
  }

  $store = Get-Content -Path $jobsFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $pending = @()

  foreach ($job in @($store.jobs)) {
    if ($job.status -ne "pending") {
      continue
    }

    try {
      $runAt = [DateTimeOffset]::Parse([string]$job.runAt)
    } catch {
      $runAt = [DateTimeOffset]::Now.AddMinutes(1)
    }

    $pending += [pscustomobject]@{
      Id = [string]$job.id
      Campaign = [string]$job.campaign
      RunAt = $runAt
      TaskName = ConvertTo-RelayTaskName -JobId ([string]$job.id)
    }
  }

  return $pending | Sort-Object RunAt
}

function Get-RelayTaskStartKey {
  param($Task)

  $trigger = @($Task.Triggers | Where-Object { $_.StartBoundary } | Select-Object -First 1)
  if ($trigger.Count -eq 0) {
    return $null
  }

  try {
    return ([DateTime]::Parse([string]$trigger[0].StartBoundary)).ToString("yyyy-MM-ddTHH:mm:ss")
  } catch {
    return $null
  }
}

function Get-RelayRunAtLocal {
  param([Parameter(Mandatory = $true)][DateTimeOffset]$RunAt)

  $now = [DateTimeOffset]::Now
  $target = $RunAt.ToLocalTime()

  if ($target -le $now.AddSeconds(10)) {
    $target = $now.AddMinutes(1)
  }

  return $target.LocalDateTime
}

function Register-RelayJobTask {
  param(
    [Parameter(Mandatory = $true)]$Job,
    [Parameter(Mandatory = $true)][DateTime]$RunAtLocal
  )

  $actionArgs = "//B //NoLogo `"$runner`""
  $action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument $actionArgs -WorkingDirectory $repo
  $trigger = New-ScheduledTaskTrigger -Once -At $RunAtLocal
  $settings = New-ScheduledTaskSettingsSet `
    -Hidden `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -WakeToRun `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

  Register-ScheduledTask `
    -TaskName $Job.TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description "Runs Relay at the planned time for job $($Job.Id) in campaign $($Job.Campaign)." `
    -Force | Out-Null
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Set-Location $repo

$pendingJobs = @(Get-RelayPendingJobs)
$pendingByTaskName = @{}
foreach ($job in $pendingJobs) {
  $pendingByTaskName[$job.TaskName] = $job
}

$existingTasks = @(Get-ScheduledTask -TaskPath "\" -TaskName "$taskPrefix*" -ErrorAction SilentlyContinue)
$existingByName = @{}
foreach ($task in $existingTasks) {
  $existingByName[$task.TaskName] = $task
}

$removed = 0
foreach ($task in $existingTasks) {
  if ($pendingByTaskName.ContainsKey($task.TaskName)) {
    continue
  }

  Unregister-ScheduledTask -TaskPath $task.TaskPath -TaskName $task.TaskName -Confirm:$false
  $removed += 1
}

$created = 0
$updated = 0
$unchanged = 0

foreach ($job in $pendingJobs) {
  $runAtLocal = Get-RelayRunAtLocal -RunAt $job.RunAt
  $targetKey = $runAtLocal.ToString("yyyy-MM-ddTHH:mm:ss")
  $existing = $existingByName[$job.TaskName]

  if ($null -ne $existing) {
    $existingKey = Get-RelayTaskStartKey -Task $existing
    if ($existingKey -eq $targetKey) {
      $unchanged += 1
      continue
    }
  }

  Register-RelayJobTask -Job $job -RunAtLocal $runAtLocal

  if ($null -eq $existing) {
    $created += 1
  } else {
    $updated += 1
  }
}

Write-RelayStatus "Synced per-job Windows tasks with pending Relay jobs."
Write-RelayStatus "Pending jobs: $($pendingJobs.Count)"
Write-RelayStatus "Created: $created | Updated: $updated | Removed: $removed | Unchanged: $unchanged"
