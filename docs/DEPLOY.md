# Deploying NKPS Suite (M0, plus the Local Agent from M1: see `docs/AGENT.md`)

Everything here uses free plans. Follow the steps in order. Each step says how to check it worked.
Anything marked **(not yet tried live)** was built and tested here, but this guide has not been followed on the real accounts, so tell the developer straight away if a screen looks different from what is described.

## What you need before you start

| Account | Used for | Cost |
|---|---|---|
| GitHub (the repository) | Code, tests, automatic deploys, the daily keep-awake call | Free |
| Supabase | Database, logins, live notifications, the "create staff" function | Free plan |
| Cloudflare | File storage (R2, two buckets) and the small files Worker | Free plan |
| Hostinger | Serves the web app at `suite.nkps.in` (a subdomain of your existing site) | Already paid for |

Keep a private note (a password manager, not the repository) for the values you collect. The table at the end lists every one.

## 1. Supabase project

1. Create a project at supabase.com. Choose the region nearest to you (Mumbai, `ap-south-1`, if offered). Write down the **database password** when it is shown. It cannot be read again.
2. Project Settings, **API** (or **Data API**). Write down:
   - **Project URL** (looks like `https://abcdxyz.supabase.co`)
   - **anon public key** (safe to be public: the database rules protect the data)
   - **service_role key** (SECRET: bypasses all protection; never put it in the web app or in chat)
3. Same screen, **Exposed schemas**: add `core` next to `public`. Save. (Without this the app gets "schema not found". Every later module is added here too.)

## 2. Supabase sign-in settings

Authentication section of the dashboard:

1. **Sign In / Providers, Email**: turn **off** "Allow new users to sign up". Nobody should be able to register themselves; IT Admin creates every login.
2. Same place: set **minimum password length** to 10. Turn off "Confirm email" (IT Admin creates confirmed logins).
3. **URL Configuration**: Site URL `https://suite.nkps.in`. Add `http://localhost:5173` to Redirect URLs (for developers).
4. **SMTP settings** (custom SMTP, so emails do not hit Supabase's tiny shared limit): use the school's Hostinger mailbox that you have set aside for the system:
   - Host `smtp.hostinger.com`, port `465`, username = the full mailbox address, password = that mailbox's password
   - Sender email = the same address, sender name `N K Public School`
   - Check: use **Send test email** if shown.

`supabase/config.toml` in the repository holds the same choices for developers, but the hosted project is changed in the dashboard.

## 3. Database and the "create staff" function

Easiest: let GitHub do it.

1. In GitHub, repository **Settings, Secrets and variables, Actions**, add: `SUPABASE_ACCESS_TOKEN` (supabase.com, Account, Access Tokens), `SUPABASE_PROJECT_REF` (the `abcdxyz` part of the URL), `SUPABASE_DB_PASSWORD`.
2. **Actions, "Deploy database and Edge Functions (manual)", Run workflow.** It applies every file in `supabase/migrations` and deploys `admin-create-user`, `agent-register` and `agent-auth` (the last two without a sign-in check, because an agent has no login until it pairs). **(not yet tried live)**
3. Check: Supabase **Table Editor**, schema `core`: you should see `branches` (2 rows: Bhubaneswar and Daspalla), `roles` (6 rows), `permissions` (about 60 rows), `modules` (7 rows).
4. Check: **Database, Publications, supabase_realtime** lists `core.notifications`.

Developers can also do it from their own computer with Supabase CLI 3.5.0: `supabase link --project-ref <ref>`, then `supabase db push --remote --yes`, then `supabase functions deploy admin-create-user --use-api --yes` (and the same for `agent-register` and `agent-auth`, adding `--no-verify-jwt`). (`--remote` is needed because the CLI targets a local database by default, and `--yes` because it will not change a hosted project without it.)

## 4. The first IT Admin

On your computer (Node 20 or newer and pnpm installed), in the repository folder:

```bash
pnpm install
SUPABASE_URL=https://abcdxyz.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=...service role key... \
SEED_ADMIN_EMAIL=you@yourschool.in \
SEED_ADMIN_PASSWORD='a temporary password, 10+ characters' \
SEED_ADMIN_NAME='Your Name' \
pnpm seed:admin
```

It prints `IT Admin ready: ...`. You will be made to choose your own password the first time you sign in. Safe to run twice. **(not yet tried live)**

## 5. Cloudflare R2 (file storage)

1. Cloudflare dashboard, **R2 Object Storage**. Create two buckets: `nkps-private` and `nkps-sensitive`. Leave **public access off** for both.
2. For each bucket, **Settings, CORS policy**: paste the contents of `workers/files/r2-cors.json`. Check the `AllowedOrigins` match your site address.
3. R2 overview, **Manage API tokens**, create a token with **Object Read & Write**, limited to those two buckets. Write down the **Access Key ID**, **Secret Access Key**, and your **Account ID**.

## 6. The files Worker

On your computer, in `workers/files`:

1. Open `wrangler.toml` and set `SUPABASE_URL` to your project URL. Change `ALLOWED_ORIGINS` if your site address is not `https://suite.nkps.in`.
2. Log in once: `pnpm exec wrangler login`.
3. Add the four secrets (each command asks you to type the value):
   ```bash
   pnpm exec wrangler secret put SUPABASE_ANON_KEY
   pnpm exec wrangler secret put R2_ACCOUNT_ID
   pnpm exec wrangler secret put R2_ACCESS_KEY_ID
   pnpm exec wrangler secret put R2_SECRET_ACCESS_KEY
   ```
4. `pnpm exec wrangler deploy`. It prints the Worker address, like `https://nkps-files.yourname.workers.dev`. That is `VITE_FILES_WORKER_URL`. **(not yet tried live)**
5. Optional automatic deploys: add GitHub secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

If you later give the Worker your own address (for example `files.nkps.in`), also add it to `connect-src` in `apps/web/public/.htaccess`.

## 7. Hostinger (where the website lives)

1. hPanel, **Domains, Subdomains**: create `suite` under `nkps.in`. Note its **document root folder**, for example `domains/nkps.in/public_html/suite`. That is `DEPLOY_PATH`.
2. Turn on the free **SSL** certificate for the subdomain and switch on **Force HTTPS**.
3. hPanel, **Advanced, SSH Access**: enable SSH. Note the **host/IP**, **port** (Hostinger shared hosting uses `65002`), and **username**. The password is your SSH password (set or reset it on that page). If SSH is not available on your plan, tell the developer: the deploy will need FTP instead.

## 8. GitHub secrets for the website deploy

Repository **Settings, Secrets and variables, Actions, New repository secret** (and create an environment named `production` if asked):

| Secret | Value |
|---|---|
| `VITE_SUPABASE_URL` | Project URL from step 1 |
| `VITE_SUPABASE_ANON_KEY` | The anon public key |
| `VITE_FILES_WORKER_URL` | The Worker address from step 6 |
| `DEPLOY_HOST` | Hostinger SSH host/IP |
| `DEPLOY_PORT` | `65002` |
| `DEPLOY_USER` | Hostinger SSH username |
| `DEPLOY_PASSWORD` | Hostinger SSH password |
| `DEPLOY_PATH` | The subdomain's document root from step 7 |

Then **Actions, "Deploy web app (Hostinger)", Run workflow**. To make it deploy automatically on every push to `main` from then on, add a repository **variable** (Settings, Secrets and variables, Actions, **Variables** tab) named `AUTO_DEPLOY` with the value `true`. Until you do, pushes do not try to deploy. It runs the tests, builds, uploads to a staging folder, checks the file count, then swaps the new version in. **(not yet tried live)**

## 9. Check it works (about ten minutes)

1. Open `https://suite.nkps.in`. You land on the sign-in page. `http://` jumps to `https://`.
2. Sign in as the IT Admin. You are asked to choose a new password. Choose one. You land on Home and the role reads **IT Admin**.
3. Click **Send test notification** on Home. The bell at the top shows `1` within a moment.
4. **Branches**: open Bhubaneswar, enter its latitude, longitude and geofence radius, Save.
5. **Staff, Add staff**: create a test teacher in one branch. Copy the temporary password shown. Sign in as them in a private window: they must choose their own password, and their menu shows only **Home**.
6. **Storage**: choose a branch at the top, upload a large photo. It reports a much smaller stored size. **Open file** opens it.
7. **Audit log**: every step above is listed, with who did it.
8. On a phone, open the site and use **Add to Home screen** (Android Chrome) or **Share, Add to Home Screen** (iPhone). The app opens full-screen with the N icon.
9. Open `https://suite.nkps.in/admin/storage` directly (not by clicking). It must load, not show an error.

## Going back to the previous version

**Actions, "Deploy web app (Hostinger)", Run workflow, tick "Go back to the previous version".** The version you replaced is kept in a `_failed` folder on the server for inspection. Rolling back twice in a row is refused on purpose (there is nothing older to restore). Database changes are not undone by this.

## If something goes wrong

| What you see | Probably |
|---|---|
| "The app is not set up yet / Missing settings" | A `VITE_` secret was empty when the site was built. Fix the secret, re-run the deploy. |
| Sign-in works but every screen says "not allowed" or "schema" | Step 1.3: `core` is not in **Exposed schemas**. |
| Blank page after a deploy, console mentions "Content Security Policy" | A new address (custom Worker domain) needs adding to `.htaccess`. To debug, rename the `Content-Security-Policy` header there to `Content-Security-Policy-Report-Only`, deploy, find the blocked address in the browser console, then rename it back. |
| Uploads fail at the last step | R2 **CORS** (step 5.2) does not list the site address, or the Worker secrets are missing. |
| The step 3 workflow fails | Open the failed run, click the red step, and read the last lines. "Access token" / "unauthorized": `SUPABASE_ACCESS_TOKEN` is wrong or expired. "password authentication failed": `SUPABASE_DB_PASSWORD` is wrong (reset it under Project Settings, Database). "network is unreachable" or an address starting `[2...`: the runner cannot reach the database over IPv6; send the developer the log. "Project ref" errors: `SUPABASE_PROJECT_REF` must be only the short code from the project URL. |
| "No access yet" after sign-in | The login exists but has no staff record, or its assignments have ended. Check **Staff**. |
| The site stopped working after a quiet week | Supabase pauses idle free projects. The daily keep-awake workflow prevents it; check **Actions, Keep Supabase awake** is green. GitHub switches scheduled workflows off after 60 days with no repository activity, so make any small commit now and then, and un-pause the project in the Supabase dashboard if needed. |

## Free-plan limits worth knowing

Check each provider's pricing page for current figures; these are what the project is designed around.

- **R2:** 10 GB of files (the Storage screen warns at 70% and 85%). Downloads do not cost extra.
- **Supabase:** a small database, and the project pauses after about a week without traffic (the keep-awake workflow prevents this). The free plan has no point-in-time recovery, so a regular export of the database is planned in M13.
- **Cloudflare Workers:** a daily request allowance that a school's file traffic is far below.

## Keep secret, always

`service_role key`, `SEED_ADMIN_PASSWORD`, `DEPLOY_PASSWORD`, `R2_SECRET_ACCESS_KEY`. The anon key and the Project URL are public by design. Never commit a `.env` file.
