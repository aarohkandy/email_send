$ErrorActionPreference = "Stop"

$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
$logDir = Join-Path $repo "scheduler\logs"
$outLog = Join-Path $logDir "checker.out.log"
$errLog = Join-Path $logDir "checker.err.log"
$cli = Join-Path $repo "dist\src\cli.js"

function Write-RelayLog {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Path,

    [AllowNull()]
    $Value
  )

  if ($null -eq $Value) {
    return
  }

  foreach ($line in @($Value)) {
    Add-Content -Path $Path -Encoding UTF8 -Value $line
  }
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Set-Location $repo

function Invoke-RelayDueCheck {
  if (-not (Test-Path $cli)) {
    Write-RelayLog $outLog "[$(Get-Date -Format o)] dist missing; building once."
    $buildOutput = & npm.cmd run build --silent 2>&1
    $buildExit = $LASTEXITCODE
    Write-RelayLog $outLog $buildOutput
    if ($buildExit -ne 0) {
      exit $buildExit
    }
  }

  $output = & node $cli schedule-run-due 2>&1
  $exitCode = $LASTEXITCODE

  if ($exitCode -eq 0) {
    $text = (@($output) -join "`n").Trim()
    if ($text -and $text -ne "No due scheduled jobs.") {
      Write-RelayLog $outLog "[$(Get-Date -Format o)] $text"
    }
  } else {
    Write-RelayLog $errLog "[$(Get-Date -Format o)] schedule-run-due failed."
    Write-RelayLog $errLog $output
  }

  return $exitCode
}

try {
  $firstExit = Invoke-RelayDueCheck
  if ($firstExit -ne 0) {
    exit $firstExit
  }

  Start-Sleep -Seconds 30

  $secondExit = Invoke-RelayDueCheck
  exit $secondExit
} catch {
  Write-RelayLog $errLog "[$(Get-Date -Format o)] $($_.Exception.Message)"
  exit 1
}
