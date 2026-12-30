# Reference Library (refcloud) — Setup & Deployment

A Supabase-backed upgrade of your existing single-file library.
Frontend (this `public/`) + PostgreSQL + Storage + Auth + Edge Functions.
Your original app, its 400 references, categories, favourites and notes
are all preserved — this is an upgrade, not a rewrite.

## 1. What you need (accounts & keys)

| # | Item | Where to get it | Used by | Required? |
|---|------|-----------------|---------|-----------|
| 1 | **Supabase project URL** | Dashboard → Settings → API → *Project URL* | `config.js`, edge functions | ✅ for cloud |
| 2 | **Supabase anon public key** | Dashboard → Settings → API → *anon public* | `config.js` (browser) | ✅ for cloud |
| 3 | **Supabase service_role key** | Dashboard → Settings → API → *service_role* | edge functions (server) | ✅ for cloud |
| 4 | **Vision AI key** (pick one) | Anthropic / OpenAI / Google platform | `ai-categorize` | ⚠️ only for auto-categorization |
| 5 | **Email/password auth** | Supabase Auth (enable on signup) | login/logout | ✅ |

> Rule (Section 18): only **#1** and **#2** ever go into the browser
> (`public/js/config.js`). **#3** and **#4** live in Supabase Secrets
> (server-side). RLS is what protects each user's data with the anon key.

### Enable email auth
Dashboard → Authentication → Providers → **Email** → Enable.
(Email confirmation can stay on for safety; for a solo tool you may
turn it off in dev to test faster.)

## 2. Apply the database schema

Three migrations, in order (Dashboard → SQL Editor → paste & run, or
`supabase db push` with the CLI):

1. `supabase/migrations/0001_init.sql` — tables, RLS, storage buckets,
   and the **signup trigger** that auto-seeds each user's 8 category
   tree + 9 default tools.
2. `supabase/migrations/0002_migrate_existing_data.sql` — the legacy
   slug→(main, sub) mapping + runbook. No inline data.
3. `supabase/migrations/0003_upload_failures.sql` — failed-upload tracking.

> A bare migration runs with `auth.uid()` = NULL, so per-user seeding
> is done **in the signup trigger**, not by an inline `insert`.
> Multi-user caveat is documented in MIGRATION.md.

## 3. Deploy the edge functions

```bash
# From the repo root, with the Supabase CLI linked to your project:
supabase functions deploy ai-categorize
supabase functions deploy run-backup
supabase functions deploy storage-monitor
supabase functions deploy bin-purge
supabase functions deploy migrate-legacy
```

Set secrets (server-side only — never in JS):

```bash
supabase secrets set AI_PROVIDER=anthropic
supabase secrets set AI_API_KEY=<your-key>
# optional: supabase secrets set AI_MODEL=<model>
supabase secrets set BIN_RETENTION_DAYS=30
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are pre-wired into every
function automatically — you don't set those.

## 4. Configure the frontend

Edit `public/js/config.js`:

```js
window.APP_CONFIG = {
  supabaseUrl:   "https://XXXX.supabase.co",
  supabaseAnonKey: "eyJ...anon...",   // anon key, never service_role
  mode: "auto",                       // "auto" => cloud if both set, else local
};
```

- **Local mode** (blank keys): the app loads `public/js/data-seed.js`
  (your 400-item library) and persists to the browser. Use it to test
  the UI with no backend.
- **Cloud mode** (keys set): everything goes to Supabase.

## 5. Copy your media into Storage

Your `media/` (originals) and `posters/` (video posters) must live in
the Supabase buckets `media` and `thumbs` (posters under a `posters/`
prefix). Two options:

- **Manual:** Dashboard → Storage → `media` / `thumbs` → upload.
- **Scripted:** `supabase storage` CLI, or copy via the REST API with
  the service key (see MIGRATION.md §Copy media).

Client uploads are namespaced by user (`<user_id>/...`) to satisfy the
storage RLS policy.

## 6. Import your existing 400 references

Run the one-time import (idempotent, stable IDs):

```bash
# 1. create your account (triggers the seed)
# 2. copy media into the buckets (step 5)
# 3. POST the seed to migrate-legacy with your user id:
curl -X POST "$SUPABASE_URL/functions/v1/migrate-legacy" \
  -H "apikey: $SUPABASE_ANON_KEY" -H "Content-Type: application/json" \
  -d @migrate-payload.json
```

`migrate-payload.json` = `{ "user_id": "<uuid>", "categories": SEED.categories, "items": SEED.items }`.
Full details: MIGRATION.md §Import legacy data.

## 7. Deploy the frontend

GitHub Pages (or any static host): point it at `public/`. The Supabase
JS client is loaded from a CDN in `index.html`; media and data come
from Supabase, so redeploying the frontend **never** overwrites your
library (Section 18).

## 8. Schedule the auto-jobs

- **Backups** (Section 10): `run-backup` daily — use Supabase scheduled
  functions / a cron that POSTs to it.
- **Bin purge** (Section 9): `bin-purge` daily with `BIN_RETENTION_DAYS`.

See BACKUP-RESTORE.md for the full backup/restore procedure.
