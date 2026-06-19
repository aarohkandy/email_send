param(
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"

$taskName = "RelayEmailSchedulerNext"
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

function Get-NextPendingRunAt {
  if (-not (Test-Path $jobsFile)) {
    return $null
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
    }
  }

  if ($pending.Count -eq 0) {
    return $null
  }

  return $pending | Sort-Object RunAt | Select-Object -First 1
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Set-Location $repo

$next = Get-NextPendingRunAt

if ($null -eq $next) {
  $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($null -ne $existing) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-RelayStatus "Removed exact next-run task: $taskName"
  } else {
    Write-RelayStatus "No pending Relay jobs; exact next-run task is not needed."
  }
  exit 0
}

$now = [DateTimeOffset]::Now
$target = $next.RunAt.ToLocalTime()

if ($target -le $now.AddSeconds(10)) {
  $target = $now.AddMinutes(1)
}

$actionArgs = "//B //NoLogo `"$runner`""
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument $actionArgs -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Once -At $target.LocalDateTime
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
  -Description "Runs Relay exactly at the next pending scheduled email time, then re-arms itself." `
  -Force | Out-Null

Write-RelayStatus "Armed exact next-run task: $taskName"
Write-RelayStatus "Next job $($next.Id) for $($next.Campaign) at $($target.LocalDateTime.ToString('o'))"
