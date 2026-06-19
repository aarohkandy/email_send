$ErrorActionPreference = "Stop"

$taskNames = @("RelayEmailScheduler", "RelayEmailSchedulerNext")
$taskPrefix = "RelayEmailJob_"
$removed = 0

foreach ($taskName in $taskNames) {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue

  if ($null -eq $task) {
    continue
  }

  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  $removed += 1
  Write-Host "Removed Windows scheduled task: $taskName"
}

foreach ($task in @(Get-ScheduledTask -TaskPath "\" -TaskName "$taskPrefix*" -ErrorAction SilentlyContinue)) {
  Unregister-ScheduledTask -TaskPath $task.TaskPath -TaskName $task.TaskName -Confirm:$false
  $removed += 1
  Write-Host "Removed Windows scheduled task: $($task.TaskName)"
}

if ($removed -eq 0) {
  Write-Host "Relay scheduled tasks are not installed."
}

