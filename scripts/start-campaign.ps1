param(
  [Parameter(Mandatory = $true)]
  [string]$Campaign,

  [Parameter(Mandatory = $true)]
  [int]$Count,

  [string]$Every = "2m",

  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $repo

$argsList = @(
  "run", "campaign:send", "--",
  "--campaign", $Campaign,
  "--count", "$Count",
  "--every", $Every,
  "--daemon"
)

if ($DryRun) {
  $argsList += "--dry-run"
}

Write-Host "Starting background campaign worker..."
Write-Host "Campaign: $Campaign"
Write-Host "Count: $Count"
Write-Host "Every: $Every"

& npm.cmd @argsList

Write-Host ""
Write-Host "Status:"
& npm.cmd run campaign:status -- --campaign $Campaign

