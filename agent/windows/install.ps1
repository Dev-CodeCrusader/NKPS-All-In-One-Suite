<#
.SYNOPSIS
  Installs the NKPS Local Agent as a Windows service on this computer and pairs it with the portal.

.DESCRIPTION
  Run from the unpacked install bundle, in PowerShell opened as Administrator:

    .\install.ps1 -SupabaseUrl https://xxxx.supabase.co -AnonKey <public anon key> -PairingCode ABCDE-FGH23

  What it does: copies the program to Program Files, keeps its settings and logs in ProgramData, pairs with the
  portal using the one-time code (the credential is encrypted with Windows DPAPI), installs and starts the service.
  The service only connects OUT to the internet (HTTPS). It opens no ports and needs no firewall rule.

  -RunAs LocalService (default): a low-privilege built-in account. It can use printers installed for the whole computer.
  -RunAs LocalSystem: use only if printing needs it (printers added for one Windows user are not visible to LocalService).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SupabaseUrl,
  [Parameter(Mandatory = $true)][string]$AnonKey,
  [string]$PairingCode,
  [string]$ReleaseBaseUrl = '',
  [ValidateSet('LocalService', 'LocalSystem')][string]$RunAs = 'LocalService',
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'NKPS-Agent'),
  [string]$DataDir = (Join-Path $env:ProgramData 'NKPS-Agent'),
  # Used by the setup program: never stop to ask a question, and keep a log of what happened.
  [switch]$NoPrompt,
  [string]$LogFile = ''
)
$ErrorActionPreference = 'Stop'
if ($LogFile) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $LogFile) | Out-Null
  Start-Transcript -Path $LogFile -Force | Out-Null
}
$ServiceName = 'NKPSAgent'
# SHA-256 of winsw.exe v2.12.0 (WinSW-x64.exe from github.com/winsw/winsw). The installer refuses any other file.
$WinSwSha256 = '05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da'

function Say($m) { Write-Host "  $m" }
function Fail($m) { Write-Host "`nInstall stopped: $m" -ForegroundColor Red; exit 1 }

# ---- 0. checks -----------------------------------------------------------------------------------------------------
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'Open PowerShell as Administrator and run this again.' }
if (-not [Environment]::Is64BitOperatingSystem) { Fail 'This agent needs 64-bit Windows 10 or later.' }
if ([Environment]::OSVersion.Version.Major -lt 10) { Fail 'This agent needs Windows 10 or later.' }
if ($SupabaseUrl -notmatch '^https://') { Fail 'The portal address must start with https://' }
if ($ReleaseBaseUrl -and $ReleaseBaseUrl -notmatch '^https://') { Fail 'The release address must start with https://' }

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
foreach ($f in 'runtime\node.exe', 'runtime\winsw.exe', 'launcher.cjs', 'nkps-agent.xml') {
  if (-not (Test-Path (Join-Path $here $f))) { Fail "The bundle is incomplete: $f is missing. Unpack the whole zip first." }
}
$release = Get-ChildItem (Join-Path $here 'releases') -Directory | Sort-Object { [version]$_.Name } | Select-Object -Last 1
if (-not $release) { Fail 'The bundle has no release folder.' }
$hash = (Get-FileHash (Join-Path $here 'runtime\winsw.exe') -Algorithm SHA256).Hash.ToLower()
if ($hash -ne $WinSwSha256) { Fail 'winsw.exe is not the expected file (checksum differs). Download the bundle again.' }

# An upgrade of an agent that is already paired keeps its pairing and needs no new code.
$alreadyPaired = Test-Path (Join-Path $DataDir 'credential.json')
$skipPairing = $false
if (-not $PairingCode) {
  if ($alreadyPaired) { $skipPairing = $true }
  elseif ($NoPrompt) { Fail 'A pairing code is needed. Add the agent in the portal and use the code it shows.' }
  else { $PairingCode = Read-Host 'Pairing code from the portal (Administration, Local agents, Add agent)' }
}

Write-Host "`nInstalling NKPS Local Agent $($release.Name)" -ForegroundColor Cyan

# ---- 1. stop an existing install -----------------------------------------------------------------------------------
$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing) {
  Say 'An agent is already installed here; replacing it (its pairing is kept unless you pair again).'
  if ($existing.Status -ne 'Stopped') { Stop-Service $ServiceName -Force; $existing.WaitForStatus('Stopped', '00:00:30') }
  & (Join-Path $InstallDir "$ServiceName.exe") uninstall | Out-Null
}

# ---- 2. program files (read-only for the service) -----------------------------------------------------------------
Say "Copying the program to $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir, (Join-Path $InstallDir 'runtime') | Out-Null
Copy-Item (Join-Path $here 'runtime\node.exe') (Join-Path $InstallDir 'runtime\node.exe') -Force
Copy-Item (Join-Path $here 'launcher.cjs') (Join-Path $InstallDir 'launcher.cjs') -Force
Copy-Item (Join-Path $here 'runtime\winsw.exe') (Join-Path $InstallDir "$ServiceName.exe") -Force
$xml = (Get-Content (Join-Path $here 'nkps-agent.xml') -Raw).Replace('{{DATA_DIR}}', $DataDir)
[IO.File]::WriteAllText((Join-Path $InstallDir "$ServiceName.xml"), $xml, (New-Object Text.UTF8Encoding $false))

# ---- 3. data folder: settings, logs, releases, the encrypted credential -------------------------------------------
Say "Preparing $DataDir"
New-Item -ItemType Directory -Force -Path $DataDir, (Join-Path $DataDir 'logs'), (Join-Path $DataDir 'releases') | Out-Null
$target = Join-Path $DataDir "releases\$($release.Name)"
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
Copy-Item $release.FullName $target -Recurse
Remove-Item (Join-Path $DataDir 'release-state.json') -ErrorAction SilentlyContinue   # start from this release
$config = @{ supabaseUrl = $SupabaseUrl.TrimEnd('/'); supabaseAnonKey = $AnonKey; releaseBaseUrl = $ReleaseBaseUrl.TrimEnd('/'); logLevel = 'info' } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $DataDir 'config.json'), $config, (New-Object Text.UTF8Encoding $false))

# Well-known SIDs work on any Windows language: S-1-5-18 SYSTEM, S-1-5-19 LocalService, S-1-5-32-544 Administrators.
$account = if ($RunAs -eq 'LocalSystem') { 'LocalSystem' } else { 'NT AUTHORITY\LocalService' }
$accountSid = if ($RunAs -eq 'LocalSystem') { '*S-1-5-18' } else { '*S-1-5-19' }
# Only administrators, SYSTEM and the service account may touch this folder (it holds the credential and the code it runs).
& icacls $DataDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "${accountSid}:(OI)(CI)M" | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'Could not set permissions on the data folder.' }

# ---- 4. pair --------------------------------------------------------------------------------------------------------
$env:NKPS_AGENT_HOME = $DataDir
$node = Join-Path $InstallDir 'runtime\node.exe'
if ($skipPairing) {
  Say 'This computer is already paired; keeping its pairing'
} else {
  Say 'Pairing with the portal'
  & $node (Join-Path $InstallDir 'launcher.cjs') register --code $PairingCode
  if ($LASTEXITCODE -ne 0) { Fail 'Pairing did not work. Check the code (it works once, for about 15 minutes) and the portal address, then run this again.' }
}

# ---- 5. service ----------------------------------------------------------------------------------------------------
Say 'Installing the service'
& (Join-Path $InstallDir "$ServiceName.exe") install
if ($LASTEXITCODE -ne 0) { Fail 'Windows would not install the service.' }
& sc.exe config $ServiceName obj= $account | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "Could not set the service account to $account." }
& sc.exe description $ServiceName 'Runs jobs sent from the NKPS portal. Connects out only; opens no ports.' | Out-Null
Start-Service $ServiceName

# ---- 6. check it came up --------------------------------------------------------------------------------------------
Say 'Waiting for the agent to connect (up to 90 seconds)'
$log = Join-Path $DataDir 'logs\agent.log'
$ok = $false
for ($i = 0; $i -lt 45; $i++) {
  Start-Sleep -Seconds 2
  if ((Test-Path $log) -and (Select-String -Path $log -Pattern 'connected to the portal' -Quiet)) { $ok = $true; break }
}
if ($ok) {
  $start = (Get-CimInstance Win32_Service -Filter "Name='$ServiceName'").StartMode
  Write-Host "`nDone. The agent is running and connected. It should show as Online in the portal." -ForegroundColor Green
  Write-Host "It is a Windows service (start type: $start). It starts when Windows starts and keeps running with nobody signed in." -ForegroundColor Green
  Write-Host 'If this computer goes to sleep the agent cannot work. To stop it sleeping while plugged in, run: powercfg /change standby-timeout-ac 0' -ForegroundColor Yellow
} else {
  Write-Host "`nThe service is installed but has not reported to the portal yet." -ForegroundColor Yellow
  Write-Host "Look at: $log" -ForegroundColor Yellow
  exit 2
}
