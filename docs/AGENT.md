# The Local Agent (M1)

A small program that runs as a Windows service on one computer in a branch office. It **connects out** to the portal
over HTTPS and does jobs the portal sends it. In M1 the only job is `ping`; printing, PDF rendering and WhatsApp
(M2, M7, M11) will each add a handler and nothing else. It opens **no ports**, so nothing on the school network or router
needs changing.

## How it works (one minute)

1. **Pairing.** IT Admin opens *Administration, Local agents, Add agent*, picks the branch and a name, and gets a
   one-time code such as `K7MQ2-X9RTB` (works once, about 15 minutes; only its SHA-256 is stored).
2. The installer sends that code to the `agent-register` Edge Function. The function creates a login for this agent
   in Supabase Auth and returns a long random **credential** once. The agent saves it **encrypted with Windows DPAPI**
   (machine scope, so the service account can read it; the file is locked to administrators, SYSTEM and the service account).
3. Every hour or so the agent sends its agent id and credential to `agent-auth` and receives an ordinary short-lived
   Supabase access token. With it the database knows *which agent* is asking, so Row Level Security lets it see
   only jobs of its own branch (and jobs aimed at it), and only through a few functions. It cannot read staff, files,
   settings or anything else.
4. **Heartbeat** every 60 s (version, computer name, capabilities, free disk). The portal shows Online when the last
   heartbeat is under 150 s old.
5. **Jobs.** New jobs reach the agent through Realtime; it also looks every 30 s, so a missed event costs seconds, not jobs.
   `core.claim_agent_job` takes a job atomically (`FOR UPDATE SKIP LOCKED`), so two agents never run the same one.
   Each job has a time limit, a number of tries (waits 30 s, 60 s, 2 min ... between tries), and can be cancelled from the portal.
6. **Revoke.** *Revoke* takes effect on the agent's very next request, even though its token may still be valid for an hour.

Timings, limits and the pairing-code lifetime are **settings** (group `agent`, edited in *Administration, Settings*), never constants in the code.

## Installing on a branch computer

Needs Windows 10 or later, 64-bit, and an administrator.

1. In the portal, add the agent and keep the pairing code on screen.
2. Download `nkps-agent-<version>-win-x64.zip` from the GitHub release `agent-v<version>` and unpack **all of it**.
3. Open PowerShell **as Administrator** in that folder and run (values are in `docs/DEPLOY.md`; the anon key is public by design):

   ```powershell
   .\install.ps1 -SupabaseUrl https://YOUR-PROJECT.supabase.co -AnonKey YOUR_ANON_KEY `
                 -PairingCode ABCDE-FGH23 -ReleaseBaseUrl https://YOUR-RELEASE-ADDRESS/agent
   ```

   Leave out `-ReleaseBaseUrl` to switch automatic updates off. The agent should show **Online** within a minute or two.
4. Check: `Get-Service NKPSAgent`, `Get-Content $env:ProgramData\NKPS-Agent\logs\agent.log -Tail 20`, and `.\check-ports.ps1`
   (lists listening ports of the service; expected "No listening ports").
5. Restart the computer once and confirm the agent comes back Online without anyone signing in.

Remove with `.\uninstall.ps1` (add `-RemoveData` to delete settings and the saved credential), then *Revoke* it in the portal.

Where things live: program in `C:\Program Files\NKPS-Agent` (read-only for the service); settings, logs, releases and
the encrypted credential in `C:\ProgramData\NKPS-Agent`.

### Which Windows account it runs as (the trade-off)

- **LocalService (default).** A built-in low-privilege account: no network identity, cannot touch other users' files.
  It can use printers installed **for the whole computer**.
- **LocalSystem** (`-RunAs LocalSystem`). Use only if printing needs it. Printers added for one Windows user (for example
  a network printer connected from that user's session) are not visible to LocalService. LocalSystem is far more powerful,
  so a mistake in the agent would matter more.
- A dedicated named account with its own password would be even tighter but needs the "log on as a service" right and a stored
  password; it was left out of M1. Decide when M2 (printing) shows what it really needs.

Because the service account can write the releases folder (that is how updates are swapped in), the code it runs is
protected by the **signature check**, not by file permissions alone.

## Releasing a new version

One-time setup:

1. `pnpm --filter @nkps/agent keygen`. Commit the **public** key as `agent/release-public-key.txt`; it is built into every agent.
   Store the **private** key as the GitHub secret `AGENT_SIGNING_KEY` and keep a copy somewhere safe. Without it no update can be signed;
   if it leaks, anyone can push code to every school computer, so treat it like the master password.
2. Create an R2 bucket for release files with **public read** (it holds only signed packages, no school data) and set the GitHub
   variable `AGENT_RELEASE_BUCKET`. Add secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (the same as the Worker deploy).
   The public address of the bucket plus `/agent` is the `-ReleaseBaseUrl`.

Each release: raise `version` in `agent/package.json`, push a tag `agent-v<version>` (or run *Release Local Agent* by hand).
The workflow tests, builds, downloads Node 24 for Windows (checksum from nodejs.org) and the service wrapper WinSW (pinned
checksum), signs, uploads the package then `latest.json.sig` then `latest.json` to R2, and attaches the install bundle to a GitHub release.

What an agent does about updates: once a day (first check 5 minutes after start) it downloads `latest.json` and its signature,
checks the **Ed25519 signature** with the built-in public key, ignores any version that is not higher than the one running
(so an old signed manifest cannot be replayed), downloads the package, checks its **size and SHA-256 against the signed manifest**,
unpacks it to a scratch folder (refusing any path that leaves it), and only then switches over. The previous version is kept.
The new version is on **trial** until it reports to the portal; if it fails to start three times it is abandoned,
the previous version returns and the bad one is never tried again. Updating the Node runtime itself needs a reinstall.

## Adding a job type (for later milestones)

```ts
// agent/src/handlers/print.ts
import type { Handler } from '../registry';
export const printPdf: Handler = async (payload, { signal, log }) => { /* do the work; honour signal; return a small JSON result */ };
// agent/src/handlers/index.ts: registry.register('print.pdf', printPdf)
```

Throw `PermanentError` when trying again cannot help. On the database side, a module's own function calls
`core.enqueue_agent_job(branch, 'print.pdf', payload, target_agent, timeout, tries, 'print', source_id)` (not callable from the browser)
after checking its own permission. Handlers appear in the agent's capabilities automatically.

## Troubleshooting

| What you see | What to check |
|---|---|
| Installer says pairing did not work | The code works once and for ~15 minutes. Make a new one (*Local agents, New code*). Check the portal address and that the computer has internet. |
| Shows *Offline* | Is the computer on and online? `Get-Service NKPSAgent`; read `agent.log`. A proxy or filter may be blocking `*.supabase.co`. |
| Log says "revoked" | IT Admin revoked it. Uninstall, add a new agent, install again. |
| Pings never answer | Live updates may be blocked (WebSockets); the agent still finds jobs every 30 s. Wait up to 30 s. |
| Update keeps being "refused" | Look at the reason in the log: bad signature (wrong key in the build), or a package that does not match its manifest. |
