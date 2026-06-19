$ErrorActionPreference = "Stop"

$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
$logDir = Join-Path $repo "scheduler\logs"
$outLog = Join-Path $logDir "checker.out.log"
$errLog = Join-Path $logDir "checker.err.log"
$lockFile = Join-Path $logDir "checker.lock"
$cli = Join-Path $repo "dist\src\cli.js"
$jobsFile = Join-Path $repo "scheduler\jobs.json"
$nextScheduler = Join-Path $repo "scripts\update-next-windows-scheduler.ps1"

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

function Test-RelayHasDueJobs {
  if (-not (Test-Path $jobsFile)) {
    return $false
  }

  try {
    $store = Get-Content -Path $jobsFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $now = [DateTimeOffset]::UtcNow

    foreach ($job in @($store.jobs)) {
      if ($job.status -ne "pending") {
        continue
      }

      try {
        $runAt = [DateTimeOffset]::Parse([string]$job.runAt)
        if ($runAt -le $now) {
          return $true
        }
      } catch {
        return $true
      }
    }
  } catch {
    return $true
  }

  return $false
}

function Test-RelayTcpPort {
  param(
    [Parameter(Mandatory = $true)]
    [string]$HostName,

    [Parameter(Mandatory = $true)]
    [int]$Port,

    [int]$TimeoutMs = 5000
  )

  $client = $null
  try {
    $client = [System.Net.Sockets.TcpClient]::new()
    $connect = $client.BeginConnect($HostName, $Port, $null, $null)

    if (-not $connect.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
      return $false
    }

    $client.EndConnect($connect)
    return $true
  } catch {
    return $false
  } finally {
    if ($null -ne $client) {
      $client.Close()
    }
  }
}

function Update-RelayNextRunTask {
  if (-not (Test-Path $nextScheduler)) {
    return
  }

  $output = & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $nextScheduler -Quiet 2>&1
  $exitCode = $LASTEXITCODE

  if ($exitCode -ne 0) {
    Write-RelayLog $errLog "[$(Get-Date -Format o)] exact next-run task update failed."
    Write-RelayLog $errLog $output
  }
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$lockStream = $null
try {
  $lockStream = [System.IO.File]::Open(
    $lockFile,
    [System.IO.FileMode]::OpenOrCreate,
    [System.IO.FileAccess]::ReadWrite,
    [System.IO.FileShare]::None
  )
} catch {
  Write-RelayLog $outLog "[$(Get-Date -Format o)] Checker already running; skipping overlapping trigger."
  exit 0
}

Set-Location $repo

function Invoke-RelayDueCheck {
  if (-not (Test-RelayHasDueJobs)) {
    return 0
  }

  if (-not (Test-RelayTcpPort -HostName "smtp.gmail.com" -Port 465)) {
    Write-RelayLog $outLog "[$(Get-Date -Format o)] Due job found, but smtp.gmail.com:465 is not reachable yet; leaving jobs pending."
    return 0
  }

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
    Update-RelayNextRunTask
    exit $firstExit
  }

  Start-Sleep -Seconds 30

  $secondExit = Invoke-RelayDueCheck
  Update-RelayNextRunTask
  exit $secondExit
} catch {
  Write-RelayLog $errLog "[$(Get-Date -Format o)] $($_.Exception.Message)"
  Update-RelayNextRunTask
  exit 1
} finally {
  if ($null -ne $lockStream) {
    $lockStream.Close()
    $lockStream.Dispose()
  }
}
