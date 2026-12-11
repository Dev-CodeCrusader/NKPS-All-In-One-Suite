# Progress log

Update this file at the end of every session. Keep it short and factual.

## Status
| Milestone | Status | Last updated | Notes |
|---|---|---|---|
| M0 Foundation | **built and tested locally; not yet deployed** | 2026-12-06 | All acceptance items are built and tested here. The live checks need the real Supabase, Cloudflare and Hostinger accounts: follow `docs/DEPLOY.md`, then `docs/DEPLOY.md` section 9. See "Not verified" under Known issues. |
| M1 Local Agent skeleton | **built and tested locally; Windows install not verified** | 2026-12-09 | Database, Edge Functions, agent, updater, admin screen, installer scripts and release workflow are built. Everything that can run on Linux was run (see below). The Windows installer, the service, DPAPI, Supabase Auth and Realtime have not been exercised: see "M1: not verified" under Known issues and `docs/AGENT.md`. **Migration `0008` is applied to the live Supabase project** (2026-12-09, see "M1: live database"). The Edge Functions `agent-register` and `agent-auth` are deployed too (see "M1: live database"). The web screen and the agent release are not deployed yet. |
| M2 Print Service | not started | | |
| M3 Attendance (web and rules) | not started | | |
| M4 Android app and Attendance | not started | | |
| M5 Students | not started | | |
| M6 Examinations | not started | | |
| M7 Question Paper | not started | | |
| M8 Results | not started | | |
| M9 Report cards | not started | | |
| M10 Letters | not started | | |
| M11 WhatsApp | not started | | |
| M12 Email | not started | | |
| M13 Hardening | not started | | |

### M0: what is done
- **Repo:** pnpm monorepo in the `CLAUDE.md` layout; TypeScript strict, ESLint, Prettier, Vitest; `.env.example`; typography check (curly quotes); CI (`.github/workflows/ci.yml`): lint, types, tests, build, migrations on an empty database, "no table without RLS / no function open to anon", RLS tests, integration tests, Deno type-check of the Edge Function.
- **Database** (`supabase/migrations/0001` to `0007`): `core` schema with branches, staff, staff_branch_assignments, roles, permissions, role_permissions, user_permissions, modules, branch_modules, audit_log, events, notifications, notification_channels, files, settings. Standard columns everywhere, no hard deletes, audit log append-only, RLS on all 15 tables. Seeds: 2 branches, 6 roles, 64 permission keys, 7 modules, settings, notification channels.
- **Access functions:** `current_staff_id`, `user_branch_ids`, `has_permission(key, branch)`, `is_it_admin`, `my_access`, `admin_create_staff`, `bootstrap_it_admin`, `complete_password_change`.
- **Services:** `emit_event`, `notify`, `log_view` (reason required), `send_test_notification`, file RPCs (`register_file` with SHA-256 de-duplication, `confirm_file_upload`, `authorize_file`, `soft_delete_file`), `storage_usage` view, `storage_summary` (70% / 85% alerts), `public.keep_alive`.
- **Edge Function** `admin-create-user` (IT Admin only; temporary password shown once; rolls the login back if the staff row fails).
- **Worker** `workers/files`: `POST /upload-url`, `POST /confirm-upload`, `GET /download-url/:fileId`; asks `core.authorize_file` with the user's own token; links last 60 to 120 seconds.
- **Web app:** shell (sidebar and drawer, top bar, branch switcher, notification bell with live updates, user menu), sign-in, forced password change, installable PWA with an update prompt, module registry with automatic discovery, and the IT Admin screens: Home (storage card, test notification), Branches, Staff, Roles matrix, Per-user permissions, Modules, Settings, Audit log, Storage (with an upload tester). Upload helper `uploadFile(file, { bucket, kind })` (photos to small WebP plus 96 px thumbnail, scans to JPEG, hash, de-dupe).
- **Deploy:** `deploy-web.yml` (SFTP, staging then swap, previous version kept, one-click rollback), `.htaccess`, daily `keep-alive.yml`, manual `deploy-supabase.yml` and `deploy-worker.yml`, `docs/DEPLOY.md`, `docs/ADDING-A-MODULE.md`.

### M1: what is done
- **Database** (`0008_agents.sql`): `core.agents`, `agent_status` (latest heartbeat, kept out of the audit log), `agent_pairing_codes` (hash only), `agent_jobs`; view `agent_overview` (Online/Offline worked out on the server). RPCs: `create_agent`, `new_pairing_code`, `revoke_agent`, `send_agent_ping`, `cancel_agent_job` (portal); `agent_heartbeat`, `agent_config`, `claim_agent_job` (atomic, `FOR UPDATE SKIP LOCKED`), `report_agent_job` (retry with 30 s / 60 s / 2 min waits, time-limit reaper) (agent); `agent_redeem_pairing`, `agent_complete_registration`, `agent_lookup` (Edge Functions only); `enqueue_agent_job` (for later modules' own functions, not callable from the browser). Permissions `core.agents.view` and `core.agents.manage` (IT Admin only by default). Settings group `agent`. Table in the Realtime publication.
- **Edge Functions** `agent-register` and `agent-auth` (logic in `handler.ts`, pure and unit-tested; `index.ts` wires Deno). Both are public (`verify_jwt = false`): the pairing code or the credential is the proof.
- **Agent** (`agent/`, TypeScript, esbuild to `launcher.cjs` + `agent.js`): config, DPAPI secret store, rotating JSON logs with secret redaction, heartbeat, Realtime hint + 30 s polling with exponential backoff, job runner (time limit, cancel, retry classification, result size cap), handler registry with `ping`, signed auto-update with rollback, CLI (`run`, `register`, `status`, `check-update`, `version`).
- **Windows** (`agent/windows/`): a one-file setup program `NKPS-Agent-Setup-<version>.exe` (Inno Setup script `installer.iss`; the person only types the pairing code, supports `/VERYSILENT /CODE=...`, upgrades in place), `install.ps1`, `uninstall.ps1`, `check-service.ps1` (proves it is a boot-time service that needs nobody signed in), `check-ports.ps1`, WinSW service definition, README. **`release-agent.yml`** builds, signs and publishes; **`ci.yml`** now runs on Node 22 and 24, bundles the agent and type-checks the new functions with Deno.
- **Web:** *Administration, Local agents*: list with Online/Offline, version, last seen, computer and free disk; add agent with a one-time pairing code; new code; send ping (shows the reply time); recent jobs with cancel; revoke with confirmation. Refreshes every 15 s.
- **Docs:** `docs/AGENT.md` (how it works, install, account trade-off, releasing, adding a job type, troubleshooting).

### M1: acceptance criteria, one by one
| Criterion | Result |
|---|---|
| Installer registers the agent and it shows Online within 2 minutes on a clean Windows machine | **Not verified (no Windows here).** Pairing from the command line, then Online within seconds, was run with the real built bundle on Linux against real PostgreSQL and PostgREST. `install.ps1` itself has never been run. |
| Ping answers in under 5 seconds; agent returns after a restart | Ping: **0.36 s** through the built bundle and **1.1 s** in the in-process test, both with a 1 s poll. **With Realtime this should hold in production; Realtime was not exercised. With polling alone the worst case is the poll interval (30 s).** Restart at boot: **not verified** (WinSW `Automatic` start). |
| Revoking stops the agent receiving jobs | **Verified**: SQL tests, integration tests and the built bundle (it logs the revocation, stops heartbeats, leaves queued jobs alone, stays running). Takes effect on the next request, not at token expiry. |
| A tampered update package is rejected | **Verified**: swapped package, edited manifest, wrong key, zip with `../` paths, no `agent.js`, oversize, replayed older manifest. The signature, hash and path checks were broken on purpose and the tests failed each time. Also seen with the built bundle. |
| No inbound ports | **Verified on Linux**: no code opens a listener (test scans the source) and `ss` shows no listening socket for the running bundle. `check-ports.ps1` is the Windows version and has not been run. |
| Idle memory under 150 MB | **74 to 88 MB** measured on Linux (Node 22 and 24). Windows may differ. |

### M1: live database (applied 2026-12-09 through the Supabase connector)
- `0008_agents.sql` was applied byte for byte (SHA-256 `819255f3...`) to project `klhxwkpdppsfvuqkmqdo` after a read-only look showed none of its objects existed. The connector records new migrations with a timestamp version; the row was renamed to `0008` so the next `supabase db push` sees nothing to do.
- Checked on the live project afterwards: 20 new functions, none callable by `anon` or PUBLIC, the 12 portal and agent ones callable by signed-in users, 8 internal or service-role only; all 19 `core` tables have RLS; `core.agent_jobs` is in the Realtime publication; the 2 permissions and 7 settings exist; no agents yet. As a real staff member: 6 roles, 66 permissions, 7 modules, 17 settings and `my_access()` all still work; a login without a staff row sees none of them (done in a rolled-back transaction).
- Supabase security advisor (all warnings, none critical, none caused by `0008`): `public.rls_auto_enable()` is executable by `anon` (not from our migrations; review it in the dashboard); leaked-password protection is off (an Auth setting, may need a paid plan); `public.keep_alive` has a mutable search path (M0, trivial); the 40 "signed-in users can execute SECURITY DEFINER function" notes are the design: every such function checks the caller itself, and CI proves nothing is open to `anon`.

- **Edge Functions deployed 2026-12-09 through the connector** (code from the pushed `main`, commit `84421f6`): `agent-register` v1 and `agent-auth` v1, both ACTIVE with `verify_jwt = false`, next to `admin-create-user` v6. The bundler resolved the shared `../_shared/agent-logic.ts` import, so the "does `_shared` bundle?" worry is answered for this route. **They have not been called yet**: the sandbox cannot reach `*.supabase.co` and `pg_net` is not installed. Smoke test from any computer: POST `{"pairing_code":"AAAAA-BBBBB"}` to `/functions/v1/agent-register` should answer 401 "not valid or has expired", and POST `{"agent_id":"11111111-1111-4111-8111-111111111111","credential":"<any 43 characters>"}` to `/functions/v1/agent-auth` should answer 401 "not registered".
- The pushed tree was also re-checked from a fresh clone of GitHub: install with the committed lockfile, lint, typecheck, 245+ unit tests (web now has the storage diagnostics tests too) and the agent build all pass. Nothing of the upstream storage-diagnostics changes was overwritten.

### M1: pending (belongs to later milestones or needs the real machine)
- Print, PDF and WhatsApp handlers: **M2, M7, M11** (the agent only needs a new file and one line in `handlers/index.ts`).
- Real-machine checks listed under Known issues: the first computer to install on.
- Signing key rotation: the public key is built into each agent, so a rotation needs a release signed with the old key that carries the new one. Not built.
- A job-type payload convention for personal data (see Limitations).

### M0: pending (belongs to later milestones, not forgotten)
- Archive tier retrieval, the 30-day purge of deleted files, cleanup of uploads never confirmed, content-type sniffing of uploads, audit-log retention: **M13**.
- Push and WhatsApp/email delivery of queued notifications (rows are already queued per enabled channel): **M11, M12**; push with the Android app: **M4**.
- Geofence values for the two branches: needed by **M3** (see Open questions).

## Decisions
(Date, milestone, decision, reason.)

| Date | Milestone | Decision | Reason |
|---|---|---|---|
| 2026-12-06 | M0 | The two branches are seeded in a migration (`0006`), not `seed.sql`. Codes `B1` and `B2`; names `N K PUBLIC SCHOOL, Bhubaneswar` and `..., Daspalla`; coordinates empty. | `supabase db push` does not run `seed.sql`. The code is editable and `B1` matches the letter-number example in the Plan. |
| 2026-12-06 | M0 | `print.manage` stays a two-part key. The key pattern allows two or three parts. | The Plan (4.3) names it that way; `CLAUDE.md` describes the three-part pattern. |
| 2026-12-06 | M0 | Roles have a `scope`. `super_admin` and `chairman` are `global`: they see every branch. Chairman holds only read permissions (every non-core view, view_all and export key, never sensitive data). IT Admin is implicit: `has_permission` returns true, so the Roles screen shows that column locked. | Matches "Chairman reads all branches; others only their own" and keeps IT Admin from being locked out by a bad matrix edit. System roles cannot be renamed, re-scoped or deleted (trigger). |
| 2026-12-06 | M0 | Per-user grants: `branch_id` empty means "all branches the person belongs to"; optional expiry; revoking is a soft delete; the granter is always the signed-in person (trigger). | Plan 4.2 asks for expiry and granter; prevents spoofing. |
| 2026-12-06 | M0 | Soft-deleted rows stay visible to SELECT policies. Screens and APIs filter `deleted_at is null`. | A policy that hides deleted rows also breaks the `UPDATE ... SET deleted_at` that soft-deletes. |
| 2026-12-06 | M0 | Files are written only through RPCs; direct insert, update and delete are revoked. Same bytes are never stored twice in the same bucket and branch. | The database, not the browser, decides who may upload and how big. |
| 2026-12-06 | M0 | Added `POST /confirm-upload` to the Worker (checks the real object size in R2 before the file becomes "ready"). | The Plan lists two endpoints; without a check a client could declare any size. |
| 2026-12-06 | M0 | `aws4fetch` cannot sign `Content-Type`, so the upload link binds the exact key and expiry, not the type. Downloads force the type recorded in the database. | Library limit. Residual risk: bytes are not checked against the declared type (M13). |
| 2026-12-06 | M0 | `EXECUTE` is revoked from PUBLIC globally (`alter default privileges`, not schema-scoped) and CI checks it. | A schema-scoped revoke does nothing; the RLS tests found `bootstrap_it_admin` callable by any signed-in user before this was fixed. |
| 2026-12-06 | M0 | The Edge Function creates the login with the service role, then calls `admin_create_staff` with the **caller's** token. | The audit log then names the IT Admin who made the person. |
| 2026-12-06 | M0 | A screen update that matches no rows is reported as "not allowed" (`runUpdate`). | PostgREST answers an RLS-filtered update with success and zero rows, which would show "Saved" for a change that never happened. |
| 2026-12-06 | M0 | Times display in the branch time zone (default `Asia/Kolkata`); date-time boxes are read in that zone, whatever the device's zone. | `CLAUDE.md`. |
| 2026-12-06 | M0 | Fonts: Noto Sans (English), Noto Sans Oriya (Odia; Google's name for it), Noto Sans Devanagari (Hindi), weights 400 and 600 only, bundled locally. | Free, offline-capable, no external requests. Do not use `font-bold`. |
| 2026-12-06 | M0 | Under 768 px, tables become cards and the Roles matrix becomes a role picker. | Tables hid the Edit button and the last columns at 360 px; found by looking at real screenshots. |
| 2026-12-06 | M0 | Deploy over SFTP (Hostinger port 65002): upload to `_staging`, verify the count, move live files to `_previous`, move new files in. `.well-known` is never touched. Rollback restores `_previous` and refuses if it is missing or empty. | Free, no extra server software. The swap leaves a gap of a second or two. Old browser tabs keep working from their cached copy until they reload. |
| 2026-12-06 | M0 | `.htaccess` enforces HTTPS, a Content-Security-Policy, caching rules, and returns a real 404 for a missing file-like path. | A removed hashed script must not come back as HTML after a deploy. |
| 2026-12-06 | M0 | Modules are discovered with `import.meta.glob('./*/index.ts')`. | Adding a module needs no change to the shell or other modules. |
| 2026-12-06 | M0 | Added `core.notification_channels` and `staff.must_change_password`; `notifications.staff_id` is the recipient. | The spec says channel configuration is a table; first-login password change needs a flag. |
| 2026-12-06 | M0 | `staff`, `roles`, `permissions`, `modules` and `branches` have no `branch_id` (a person or definition spans branches). Every table holding branch data does: files, events, audit_log, notifications, settings, user_permissions, branch_modules, staff_branch_assignments. | A person can belong to two branches. |
| 2026-12-06 | M0 | Settings are school-wide in the screen; the table already supports a per-branch override. | Keeps M0 small; `get_setting(key, branch)` already prefers the override. |
| 2026-12-09 | M1 | An agent signs in as its **own Supabase Auth user** (made by `agent-register`) instead of a custom `role=agent` JWT. The database maps `auth.uid()` to an active agent row (`current_agent_id()`). `agent_id` and `branch_id` are also in `app_metadata`. | A `role=agent` claim needs a Postgres role plus signing with the project's JWT secret, which Edge Functions do not receive and which new Supabase projects no longer use by default. Tokens issued by Supabase Auth work with RLS and Realtime unchanged. Not verified against real Supabase. |
| 2026-12-09 | M1 | Revocation is checked **in the database on every request**, not just when the token expires. `agent-auth` also locks the Auth login of a revoked agent. | A token lives about an hour; revoke must be immediate. |
| 2026-12-09 | M1 | M0's reference-table policies that allowed any signed-in login (`roles`, `permissions`, `role_permissions`, `modules`, `notification_channels`, `settings`) now also require a staff row. | An agent is a signed-in login without a staff row and must read none of them. Staff are unaffected (web and Worker integration tests still pass). |
| 2026-12-09 | M1 | `core.agents` plus a separate `core.agent_status` for heartbeats, instead of the plan's `print.agents` with heartbeat columns. Agents and jobs are written only through functions; direct writes are revoked. | General (`core.`), as the milestone allows. Heartbeats every minute would flood the audit log if they updated an audited row. |
| 2026-12-09 | M1 | Pairing code: 10 characters from a 32-letter alphabet without 0/O/1/I (about 50 bits), shown `XXXXX-XXXXX`, only its SHA-256 stored, single use, 15 minutes (a setting). Wrong, used and expired codes get the same answer. | Easy to read aloud and type. No rate limiting beyond the entropy and the short life; add one if the endpoint is ever attacked. |
| 2026-12-09 | M1 | Job rules live in the database: time limit per job, `max_attempts`, retries wait 30 s, 60 s, 2 min (max 5 min), jobs past their limit are reclaimed by whichever agent next claims or reports, cancel is immediate for queued jobs and a request for running ones. | One place to get it right for every future job type. |
| 2026-12-09 | M1 | Realtime is only a **hint** to look now; polling every 30 s always runs. One job at a time per agent. | A missed or blocked event costs seconds, never a job. Printing is sequential. |
| 2026-12-09 | M1 | Updates: Ed25519 signature over the exact bytes of `latest.json`; the package's SHA-256 and size are inside it; only strictly higher plain `x.y.z` versions install; packages unpack to a scratch folder with path and size limits; new version starts on trial and rolls back after 3 failed starts; the previous version is kept. | Tampered or replayed packages are refused; a bad release cannot strand a school computer. |
| 2026-12-09 | M1 | Program in `Program Files` (read-only to the service); settings, logs, releases and the DPAPI credential in `ProgramData`. The launcher (`launcher.cjs`) is never auto-updated; only `agent.js` is. Updating Node needs a reinstall. | The service account can write the releases it runs, so the signature is the protection; the part that checks it cannot be replaced by an update. |
| 2026-12-09 | M1 | Service wrapper is **WinSW 2.12.0** (checksum pinned in `install.ps1` and the workflow), not NSSM or node-windows. The account is set with `sc.exe` (default LocalService). Node 24 for Windows ships in the bundle. | NSSM's site is unreliable; node-windows needs native files in the bundle; WinSW is one file on GitHub. Built-in account names are the part least likely to depend on WinSW's XML. |
| 2026-12-09 | M1 | DPAPI is called through PowerShell with the secret on stdin, machine scope. | No native module to bundle; the installer (administrator) and the service account can both decrypt. Any local administrator can too. |
| 2026-12-09 | M1 | Release files are in a **public-read R2 bucket** used for nothing else; manifests are `no-cache`. | Agents hold no R2 keys; everything is verified by signature, so being public leaks nothing secret. |
| 2026-12-09 | M1 | `agent-auth` keeps one Auth session per agent (`signOut(token, 'others')` after each sign-in). | Hourly sign-ins would otherwise pile up in `auth.sessions`. |

## Open questions for the school
1. **Real latitude, longitude and geofence radius** for each branch (enter them under Branches). Needed for M3.
2. **Confirm the branch codes** `B1` and `B2`. They will appear in letter numbers.
3. **Hostinger:** is SSH/SFTP switched on for your plan (hPanel, Advanced, SSH Access)? If not, the deploy has to use FTP instead.
4. **Which mailbox** should the system send from (Supabase sign-in emails; later M12)?
5. **Who is the first IT Admin** (name and email)?
6. **If someone forgets their password**, should IT Admin reset it (needs a small "reset password" action, not built yet) or should they get an email link (needs the SMTP mailbox)?
7. Do you want your own address for the files Worker (for example `files.nkps.in`) instead of the free `workers.dev` one?
8. **Agent release bucket (M1):** create an R2 bucket with public read for signed agent releases and tell me its public address (it becomes `-ReleaseBaseUrl`). OK to use the free `r2.dev` address, or do you want your own (for example `releases.nkps.in`)?
9. **Who keeps the agent signing key (M1)?** It is made once with `pnpm --filter @nkps/agent keygen`; the private half goes in a GitHub secret and a safe copy offline.
10. **Which computer in each branch** will run the agent, and is printing done from that computer? (Decides LocalService or LocalSystem, see `docs/AGENT.md`.)

## How to run and test
Needs Node 22+ (the agent is also tested on 24) and pnpm 9 (`npm i -g pnpm@9`).

```bash
pnpm install
pnpm lint            # ESLint, Prettier, typography check
pnpm typecheck
pnpm test            # unit and component tests (245)
pnpm build           # needs VITE_* variables, see .env.example
```

Database tests need a throwaway PostgreSQL 16 (not your real Supabase):

```bash
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
scripts/db/test.sh                        # migrations on an empty DB, "no table without RLS", RLS tests (242 checks)
POSTGREST_BIN=/path/to/postgrest scripts/db/integration.sh    # real PostgREST: web API code, Worker and Local Agent, including the built agent as its own process (62 tests; needs psql and iproute2's ss)
scripts/e2e/run.sh                        # optional real-browser check at 360 px and desktop (62 checks); first run: cd scripts/e2e && npm install
```

PostgREST: https://github.com/PostgREST/postgrest/releases (v12.2.3 used). `scripts/db/reset.sh` and the test scripts **drop everything** in `DATABASE_URL`'s database. Never point them at production.

Local web development: copy `.env.example` to `apps/web/.env.local` (the `VITE_` lines) and run `pnpm --filter @nkps/web dev`.

Seed logins: none are committed. Create the first IT Admin with `pnpm seed:admin` (see `docs/DEPLOY.md` step 4). The test fixtures (`scripts/integration/fixtures.sql`) use `@test.nkps` addresses and only ever exist in throwaway databases.

Environment variables are listed in `.env.example`; production values go in GitHub Actions secrets, Supabase and Cloudflare secrets (`docs/DEPLOY.md`).

## Known issues
**Not verified against the real services (this environment could not reach them).** Each was tested against a stand-in that is named here.
- **Supabase Auth (GoTrue):** sign-in, password update and refresh were tested against a hand-written stand-in for its endpoints. The app's own code and the database were real.
- **Supabase Realtime:** the bell's live push was not exercised (no Realtime server here). The bell also refreshes whenever it is opened. Check section 9 step 3 of `docs/DEPLOY.md`.
- **Edge Function `admin-create-user`:** type-checked with real Deno and its logic unit-tested, but never invoked end to end. Its database half (`admin_create_staff`) is tested.
- **Cloudflare R2:** simulated in the browser rig (the Content-Security-Policy check did run against the real R2 address). Presigned-URL signing was checked structurally, not accepted by real R2.
- **Hostinger / LiteSpeed:** `.htaccess` was run under real Apache 2.4 (routing, HTTPS redirect, caching, headers, 404 for missing files). Hostinger's server is LiteSpeed; the directives used are standard but this is the first thing to check after deploy. The SFTP deploy and rollback were run against a real OpenSSH SFTP server, not Hostinger.
- **GitHub Actions:** YAML validated, workflows never run except `deploy-supabase.yml`, which failed on its first live run (2026-12-06). Cause found by reproducing locally with the real CLI: Supabase CLI 3.x pushes to a local database unless `--remote` is given and needs `--yes` to change a hosted project. Fixed and the CLI version is now pinned (3.5.0); the migrations themselves were pushed through the real CLI to a local Postgres and applied cleanly. `functions deploy` is still untried against a real project.
- **Phones:** layout was checked in headless Chromium at 360 px, not on a real Android or iPhone. The install prompt, offline start and the "new version available" prompt were not exercised.
- **Not exercised on any real database:** `scripts/seed-admin.ts` against real Supabase Auth.

**Limitations**
- The upload link does not bind the content type, and the bytes are not checked against the declared type (M13).
- Uploads that were registered but never confirmed are not cleaned up yet; deleted files are only hidden, not purged; archived files cannot be opened yet (all M13).
- No screen to reset another person's password, and no "forgot password" link (question 6).
- A staff member's sign-in email cannot be changed from the screen.
- The migrations' seed rows write about 190 audit entries with "System" as the actor. Harmless.
- Free Supabase projects pause when idle; the daily keep-awake workflow depends on GitHub, which switches scheduled workflows off after 60 days without repository activity.
- The swap during a web deploy leaves a gap of a second or two.

**M1: not verified against the real thing.** Each has a stand-in that is named.
- **The setup program (`installer.iss`).** Never compiled: no Inno Setup or Windows here. It is built by a new `installer` job in `release-agent.yml` on a Windows runner, which also never ran. It only wraps `install.ps1` (hidden PowerShell with the pairing code), so most behaviour is the same code as above. Not code-signed: Windows SmartScreen will say "Windows protected your PC" until someone clicks "Run anyway". Needs GitHub variables `NKPS_SUPABASE_URL`, `NKPS_SUPABASE_ANON_KEY`, `AGENT_RELEASE_BASE_URL`.
- **"Runs with nobody signed in."** Designed in (Windows service, start type Automatic, built-in service account, DPAPI machine scope, no user session needed) but **never tried on a real machine**. The test: restart the PC, stay at the sign-in screen, and the agent should show Online in the portal within about two minutes. `check-service.ps1` prints the evidence. A computer that sleeps cannot run the agent.
- **Windows, all of it.** `install.ps1`, `uninstall.ps1`, `check-ports.ps1`, the WinSW service definition, `sc.exe` account change, folder permissions with `icacls`, starting at boot, restart after a crash, and DPAPI through PowerShell were written carefully but **never run** (no Windows here; PowerShell is not even installed, so the scripts were only checked for balanced brackets). The logic they call (`register`, `run`, `check-update`) is exercised on Linux through the real built bundle, with a plain-text secret store switched on for tests. **First real install: expect small fixes.**
- **Supabase Auth.** `createUser`, `signInWithPassword`, `signOut(.., 'others')` and `ban_duration` in the Edge Functions are type-checked against the real library (Deno) but were never run. The end-to-end test replaces only Auth with a stand-in that checks the credential and signs a token; the functions' own handler code ran unchanged.
- **Realtime.** Not exercised. The "ping in under 5 seconds" criterion depends on it in production; the tests used a 1 s poll. If Realtime is blocked or fails, jobs still start within 30 s. Check with `docs/DEPLOY.md` section 9 style steps: send a ping and time it.
- **Edge Function deploy through the GitHub workflow.** The connector deploy worked with the `_shared` layout; the workflow's `supabase functions deploy --use-api` has not been run for these two. Both functions are deployed but have never been called.
- **Release workflow.** Never run. The signing, packing and verifying tooling was run locally with a throwaway key and dummy runtime files; the Node download with checksum, the WinSW checksum step and `wrangler r2 object put` were not. The WinSW checksum in the workflow and installer is the real one of the v2.12.0 file downloaded here.
- **The Agents screen in a real browser**, at 360 px or any size (no Chromium here). Its data layer and helpers have tests; the page reuses the table and modal components that were checked at 360 px in M0.
- **Memory on Windows.** 74 to 88 MB was measured on Linux.

**M1 limitations**
- Staff with `core.agents.view` can read job payloads and results. Later job types must put ids, not personal details, in payloads where possible.
- `agent-register` has no rate limit beyond the code's 50 bits and 15-minute life. It is a public URL.
- One job at a time per agent. Cancel works for handlers that watch their abort signal.
- Revoking leaves the Windows service installed (it idles and logs "revoked"); uninstall it by hand.
- If the signing key is lost or leaks there is no automated recovery (see pending).
- The agent's own log and WinSW's wrapper log both receive its console output; both are size-limited.
