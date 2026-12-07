# Progress log

Update this file at the end of every session. Keep it short and factual.

## Status
| Milestone | Status | Last updated | Notes |
|---|---|---|---|
| M0 Foundation | **built and tested locally; not yet deployed** | 2026-12-08 | Re-verified 2026-12-08 on Windows: migrations apply on an empty PostgreSQL, 116 RLS checks pass, 134 unit tests, 33 integration tests, lint, typecheck and the production build all pass. The live checks still need the real Supabase, Cloudflare and Hostinger accounts: follow `docs/DEPLOY.md`, then section 9. See "Not verified" under Known issues. |
| M1 Local Agent skeleton | not started | | |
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
- **Verification (2026-12-08, Windows):** fresh migrations + the "no table without RLS / no function open to anon" check + 116 RLS assertions passed against a real PostgreSQL; 20 web API integration tests and 13 files-Worker integration tests passed against real PostgREST with JWT checking; all 134 unit/component tests, ESLint, Prettier, the typography check, TypeScript and the production PWA build passed. The same suite passes in GitHub Actions CI on PostgreSQL 16 (all jobs green).
- **Storage diagnostics:** the Storage test card reports which step failed (link, PUT to R2, confirm) in plain words, with IT Admin detail that never includes a signed link or key (commit `e34c1d9`).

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
| 2026-12-08 | M0 | The typography checker resolves its root with `fileURLToPath(new URL('..', import.meta.url))` instead of `.pathname`. | On Windows `.pathname` returns `/C:/...`, which made `pnpm lint` fail with `ENOENT: C:\C:\...`; `fileURLToPath` is correct on every platform. |
| 2026-12-08 | M0 | Ran Prettier on the storage-diagnostics files added in `e34c1d9` and added `.gitattributes` with `* text=auto eol=lf`. | Five of those files had CRLF line endings, so the `prettier --check` step failed on Windows. Pinning LF in every checkout keeps Prettier, ESLint and the scripts identical on Windows and Linux. |

## Open questions for the school
1. **Real latitude, longitude and geofence radius** for each branch (enter them under Branches). Needed for M3.
2. **Confirm the branch codes** `B1` and `B2`. They will appear in letter numbers.
3. **Hostinger:** is SSH/SFTP switched on for your plan (hPanel, Advanced, SSH Access)? If not, the deploy has to use FTP instead.
4. **Which mailbox** should the system send from (Supabase sign-in emails; later M12)?
5. **Who is the first IT Admin** (name and email)?
6. **If someone forgets their password**, should IT Admin reset it (needs a small "reset password" action, not built yet) or should they get an email link (needs the SMTP mailbox)?
7. Do you want your own address for the files Worker (for example `files.nkps.in`) instead of the free `workers.dev` one?

## How to run and test
Needs Node 20+ and pnpm 9 (`npm i -g pnpm@9`).

```bash
pnpm install
pnpm lint            # ESLint, Prettier, typography check
pnpm typecheck
pnpm test            # unit and component tests (134)
pnpm build           # needs VITE_* variables, see .env.example
```

Database tests need a throwaway PostgreSQL 16 (not your real Supabase):

```bash
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
scripts/db/test.sh                        # migrations on an empty DB, "no table without RLS", RLS tests (116 checks)
POSTGREST_BIN=/path/to/postgrest scripts/db/integration.sh    # real PostgREST: web API code + Worker (33 tests)
scripts/e2e/run.sh                        # optional real-browser check at 360 px and desktop (62 checks); first run: cd scripts/e2e && npm install
```

PostgREST: https://github.com/PostgREST/postgrest/releases (v12.2.3 used). `scripts/db/reset.sh` and the test scripts **drop everything** in `DATABASE_URL`'s database. Never point them at production.

The database scripts are bash. On Windows without Git Bash/WSL, run the same files with `psql` from a local PostgreSQL 16+ install, in this order: `supabase/tests/shim/00_supabase_shim.sql`, every `supabase/migrations/*.sql`, then `supabase/tests/rls.sql`. The 2026-12-08 verification above was done this way. On Windows, PostgREST also needs the PostgreSQL `bin` folder (for `libpq.dll` and friends) on `PATH`.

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
