NKPS Local Agent
================

A small background program for a branch office computer. It connects OUT to the school portal over HTTPS and does
jobs the portal sends it (printing and similar later on). It opens no ports and needs no firewall change.

Before you start (in the portal, as IT Admin)
  Administration > Local agents > Add agent. Pick the branch, name the computer, and note the pairing code.
  The code works once and for about 15 minutes.

Easiest: run NKPS-Agent-Setup-<version>.exe (from the same release page), type the pairing code, done. It installs the
agent as a Windows service that starts with Windows and keeps running when nobody is signed in. The rest of this
file is for installing by hand with PowerShell.

Install by hand (on the branch computer, Windows 10 or later, 64-bit)
  1. Unpack this whole zip into a folder, for example C:\Temp\NKPS-Agent.
  2. Open PowerShell as Administrator in that folder.
  3. Run:
       .\install.ps1 -SupabaseUrl https://YOUR-PROJECT.supabase.co -AnonKey YOUR_PUBLIC_ANON_KEY -PairingCode ABCDE-FGH23 -ReleaseBaseUrl https://YOUR-RELEASE-ADDRESS
     (-ReleaseBaseUrl is where signed updates are published; leave it out to switch automatic updates off.)
  4. The agent should show as Online in the portal within a minute or two.

Check it
  Get-Service NKPSAgent
  Get-Content "$env:ProgramData\NKPS-Agent\logs\agent.log" -Tail 20
  .\check-service.ps1        (shows it is a service that starts with Windows, with nobody signed in)
  .\check-ports.ps1          (shows the agent listens on no port)
  To keep the computer awake while plugged in: powercfg /change standby-timeout-ac 0

Update
  Automatic: the agent checks for a new signed release about once a day, installs it and restarts itself. If a new
  version fails to start three times, the previous version comes back by itself.

Remove
  .\uninstall.ps1            (add -RemoveData to delete settings, logs and the saved credential)
  Then revoke the agent in the portal.
