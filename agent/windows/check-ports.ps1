<#
.SYNOPSIS
  Shows that the agent listens on no network port. Run in PowerShell as Administrator while the service is running.
  Expected result: "No listening ports" for the service and its child processes.
#>
$ErrorActionPreference = 'Stop'
$svc = Get-CimInstance Win32_Service -Filter "Name='NKPSAgent'"
if (-not $svc -or $svc.ProcessId -eq 0) { Write-Host 'The NKPSAgent service is not running.' -ForegroundColor Yellow; exit 1 }
$ids = @($svc.ProcessId) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($svc.ProcessId)" | ForEach-Object { $_.ProcessId })
Write-Host "Checking process ids: $($ids -join ', ')"
$tcp = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess })
$udp = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess })
if ($tcp.Count -eq 0 -and $udp.Count -eq 0) { Write-Host 'No listening ports. Good.' -ForegroundColor Green; exit 0 }
$tcp | Format-Table LocalAddress, LocalPort, OwningProcess
$udp | Format-Table LocalAddress, LocalPort, OwningProcess
Write-Host 'The agent should not listen on any port.' -ForegroundColor Red
exit 1
