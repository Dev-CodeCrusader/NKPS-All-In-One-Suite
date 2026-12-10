<#
.SYNOPSIS
  Removes the NKPS Local Agent service from this computer. Run in PowerShell as Administrator.
  Also revoke the agent in the portal (Administration, Local agents, Revoke) so its login stops working.
  -RemoveData also deletes settings, logs and the saved credential.
  -ServiceOnly removes just the service and leaves the program folder (the setup program's uninstaller deletes that itself).
#>
[CmdletBinding()]
param(
  [switch]$RemoveData,
  [switch]$ServiceOnly,
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'NKPS-Agent'),
  [string]$DataDir = (Join-Path $env:ProgramData 'NKPS-Agent')
)
$ErrorActionPreference = 'Stop'
$ServiceName = 'NKPSAgent'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host 'Open PowerShell as Administrator and run this again.' -ForegroundColor Red; exit 1 }

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
  if ($svc.Status -ne 'Stopped') { Stop-Service $ServiceName -Force; $svc.WaitForStatus('Stopped', '00:00:30') }
  $wrapper = Join-Path $InstallDir "$ServiceName.exe"
  if (Test-Path $wrapper) { & $wrapper uninstall | Out-Null } else { & sc.exe delete $ServiceName | Out-Null }
  Write-Host 'Service removed.'
} else {
  Write-Host 'No agent service was installed.'
}
if (-not $ServiceOnly -and (Test-Path $InstallDir)) { Remove-Item $InstallDir -Recurse -Force; Write-Host "Removed $InstallDir" }
if ($RemoveData -and (Test-Path $DataDir)) { Remove-Item $DataDir -Recurse -Force; Write-Host "Removed $DataDir" }
elseif (Test-Path $DataDir) { Write-Host "Kept $DataDir (settings, logs, saved credential). Use -RemoveData to delete it." }
Write-Host 'Remember to revoke this agent in the portal.' -ForegroundColor Yellow
