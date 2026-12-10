<#
.SYNOPSIS
  Shows how the agent runs on this computer, and whether it needs anyone to be signed in (it does not).
  Run in PowerShell as Administrator.

  The test that matters: restart the computer and leave it at the sign-in screen. Within two minutes the agent
  should show as Online in the portal (Administration, Local agents), without anyone signing in.
#>
$ErrorActionPreference = 'Stop'
$svc = Get-CimInstance Win32_Service -Filter "Name='NKPSAgent'"
if (-not $svc) { Write-Host 'The NKPSAgent service is not installed.' -ForegroundColor Red; exit 1 }

Write-Host "Service : $($svc.Name) ($($svc.DisplayName))"
Write-Host "State   : $($svc.State)"
Write-Host "Starts  : $($svc.StartMode)   (Auto = starts when Windows starts, before anyone signs in)"
Write-Host "Runs as : $($svc.StartName)"
if ($svc.ProcessId -gt 0) {
  $session = (Get-Process -Id $svc.ProcessId).SessionId
  Write-Host "Session : $session   (0 = the background services session; it is not tied to any user's desktop)"
}
$user = (Get-CimInstance Win32_ComputerSystem).UserName
Write-Host ("Signed in right now: " + $(if ($user) { $user } else { 'nobody' }))

$log = Join-Path $env:ProgramData 'NKPS-Agent\logs\agent.log'
if (Test-Path $log) {
  Write-Host "`nLast lines of the agent log:"
  Get-Content $log -Tail 5
} else {
  Write-Host "`nNo agent log yet at $log" -ForegroundColor Yellow
}

$ok = ($svc.State -eq 'Running') -and ($svc.StartMode -eq 'Auto')
if ($ok) { Write-Host "`nOK: running, and set to start by itself with Windows." -ForegroundColor Green }
else { Write-Host "`nNot as expected: the service should be Running with start type Auto." -ForegroundColor Red }
Write-Host 'A sleeping computer cannot work. To keep it awake while plugged in: powercfg /change standby-timeout-ac 0' -ForegroundColor Yellow
exit $(if ($ok) { 0 } else { 1 })
