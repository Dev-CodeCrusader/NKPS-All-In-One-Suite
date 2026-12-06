# Adding a module

A module is one folder in the web app, one database schema, and a few rows. Nothing else changes. This is the checklist every milestone from M3 onward follows. (`PLAN.md` says what each module does; this says how it plugs in.)

## 1. Database: `supabase/migrations/00NN_<module>.sql`

- Tables live in the module's own schema (`attendance`, `exams`, ...). The schemas already exist (migration 0001).
- Every table has the standard columns: `id uuid pk default gen_random_uuid()`, `created_at`, `updated_at`, `created_by`, `deleted_at`. A business table also has `branch_id uuid not null references core.branches`.
- Attach the generic triggers to each new table, copying the loop at the end of `0002_core_tables.sql`: `core.set_row_defaults()` (server-set `created_by`), `core.block_hard_delete()` (no hard deletes), and `core.audit()` for anything that matters.
- **Turn on RLS and write policies in the same migration.** The template: read when `branch_id in (select core.user_branch_ids())`, write when `core.has_permission('<key>', branch_id)`. `scripts/db/check-rls.sh` fails CI for a table without RLS, and also for a function that PUBLIC or `anon` could run.
- New functions get `EXECUTE` for `authenticated` automatically. Revoke it (as `0003` does for `bootstrap_it_admin`) for anything that must stay server-side. Use `security definer` only with `set search_path = ''` and schema-qualified names.
- Files: store only a `file_id` pointing at `core.files`. Never store file contents or R2 keys in module tables.
- Register the module: `insert into core.modules (key, name, description, default_enabled, sort_order)`. A toggle row is created for every branch automatically.
- Add the new permission keys (`insert into core.permissions`) and, if a role should have them by default, rows in `core.role_permissions` (see `0006` for the pattern).
- Expose the schema to the API: add it to **Exposed schemas** in the Supabase dashboard and to `[api] schemas` in `supabase/config.toml`, and `grant usage` / table privileges to `authenticated` as `0007` does.

## 2. Shared list: `packages/shared/src/permissions.ts`

Add the same keys to `PERMISSION_KEYS` (and the key to `MODULE_KEYS` in `modules.ts`). A test compares these lists to the SQL seed and fails if they drift.

## 3. Web: `apps/web/src/modules/<key>/`

```ts
// apps/web/src/modules/attendance/index.ts
import type { ModuleDef } from '../registry';
const attendance: ModuleDef = {
  key: 'attendance',                       // must match core.modules.key
  name: 'Staff Attendance',
  routes: [{ path: 'attendance', element: ... }],
  menu: [{ label: 'My attendance', to: '/attendance', permission: 'attendance.own.view' }],
  permissions: ['attendance.own.view', 'attendance.own.checkin'],
};
export default attendance;
```

The folder is found automatically (`import.meta.glob`). Do not edit `App.tsx`, the sidebar or another module. The menu shows an item only when the module is switched on for the active branch **and** the person has its permission. A test checks that every menu item has a matching route.

Rules for screens (from `CLAUDE.md`): every list has loading, empty and error states (`DataState`, `ResponsiveTable` in `src/ui`); fits 360 px; plain error messages (`friendlyError`); times through `formatDateTime` (branch time zone); proper quotes and apostrophes in text; Odia and Hindi must render.

Use the shared services, never your own:

| Need | Use |
|---|---|
| Put a file in storage | `uploadFile(file, { bucket, kind, module })` from `lib/files` |
| Open a file | `getDownloadUrl(fileId)` (a link that lives 60 to 120 seconds; never store it) |
| Show protected information | `core.log_view(entity, id, reason)` first, with a reason |
| Tell other modules or people something happened | `core.emit_event(type, branch_id, payload)` and `core.notify(...)` (server side) |
| Hide a table-change from the UI when RLS refuses | write with `runUpdate` (see `modules/core/api.ts`), so a refused update is not shown as saved |

## 4. Tests that must exist before the milestone is done

1. **SQL**: add to `supabase/tests/rls.sql` that a teacher of branch A cannot read or write branch B's rows, that each permission gate refuses without the key, and that the audit trail records writes.
2. **Integration** (`scripts/db/integration.sh`): call the module's API functions through real PostgREST as two different people.
3. **Unit**: pure logic and validation.
4. Run `pnpm lint && pnpm typecheck && pnpm test && scripts/db/test.sh` (and, for screens, `scripts/e2e/run.sh`).
5. Update `docs/PROGRESS.md`.
