param(
  [Parameter(Mandatory = $true)]
  [string]$RunId,

  [Parameter(Mandatory = $true)]
  [int]$Index,

  [Parameter(Mandatory = $true)]
  [string]$PlannedAt
)

$ErrorActionPreference = "Stop"

$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
$logDir = Join-Path $repo "scheduler\logs"
$logPath = Join-Path $logDir "scheduler-smoke-$RunId.jsonl"
$eventPath = Join-Path $logDir "scheduler-smoke-$RunId-$Index.json"

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$event = [ordered]@{
  runId = $RunId
  index = $Index
  plannedAt = $PlannedAt
  firedAt = (Get-Date).ToString("o")
  pid = $PID
  machine = $env:COMPUTERNAME
}

$json = $event | ConvertTo-Json -Compress
Set-Content -Path $eventPath -Encoding UTF8 -Value $json

for ($attempt = 1; $attempt -le 10; $attempt += 1) {
  try {
    Add-Content -Path $logPath -Encoding UTF8 -Value $json
    break
  } catch {
    if ($attempt -eq 10) {
      break
    }
    Start-Sleep -Milliseconds (100 + (Get-Random -Minimum 0 -Maximum 250))
  }
}
