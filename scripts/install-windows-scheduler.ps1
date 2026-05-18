$ErrorActionPreference = "Stop"

$taskName = "RelayEmailScheduler"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
$runner = Join-Path $repo "scripts\run-due-jobs-hidden.vbs"
$logDir = Join-Path $repo "scheduler\logs"

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Set-Location $repo

Write-Host "Building Relay CLI..."
& npm.cmd run build --silent
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

$actionArgs = "//B //NoLogo `"$runner`""
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument $actionArgs -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 1) `
  -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet `
  -Hidden `
  -MultipleInstances IgnoreNew `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description "Checks Relay email campaign schedule queue and starts due background sends." `
  -Force | Out-Null

Write-Host "Installed Windows scheduled task: $taskName"
Write-Host "It checks for due Relay jobs once per minute while you are logged in."
Write-Host "Log folder: $logDir"
