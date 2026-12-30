# Backup & Restore (Section 10)

No fake statuses: `run-backup` writes real JSON snapshots and records
a row in `backup_history` (timestamp + status `ok`/`failed` + error
text), which the app's Storage/Backup view can list.

## What gets backed up (and where)

| Data | Mechanism | Where |
|------|-----------|-------|
| DB rows (categories, references, collections, collection_items, tools, replacement_history) | `run-backup` edge fn | private `backups` bucket, `db-<stamp>.json` |
| Media originals + posters | Supabase Storage **PITR** / bucket versioning | managed by Supabase |
| Metadata (dims, durations) | in the DB snapshot above | `backups/` |

Supabase does **not** expose raw `pg_dump` to edge functions, so the
DB side is a **table-data JSON export** (re-importable). Full binary /
point-in-time recovery of the database is Supabase's **PITR**
(enabled on Pro; free projects get daily automatic PITR for 7 days).
Media lives in object storage: enable **bucket versioning** so deleted
media stays recoverable.

## Automatic backups

- **DB:** schedule `run-backup` daily (Supabase scheduled function, or
  an external cron that POSTs to it).
- **Media + full DB:** rely on Supabase PITR (keep ≥ 7 days) + bucket
  versioning on `media`/`thumbs`.
- **Retention:** `backups/` is private; clean up old JSONs older than
  your chosen window (e.g. keep 14).

## Manual backup (you trigger it)

```bash
curl -X POST "$SUPABASE_URL/functions/v1/run-backup" \
  -H "apikey: $SUPABASE_ANON_KEY" -H "Authorization: Bearer $SUPABASE_ANON_KEY"
# → {"ok":true,"path":"backups/db-2026-12-30T..json","errors":[]}
```

Then, for media, download the buckets (service key) into a local folder
and keep that archive off-site:

```bash
node backup-media.mjs "$SUPABASE_URL" "$SUPABASE_SERVICE_ROLE_KEY" media
node backup-media.mjs "$SUPABASE_URL" "$SUPABASE_SERVICE_ROLE_KEY" thumbs
```

`backup-media.mjs` (small helper — create it in the repo root):

```js
// usage: node backup-media.mjs <supabase_url> <service_key> <bucket>
const [u, k, bucket] = [process.argv[2], process.argv[3], process.argv[4]];
const fs = await import('fs'), path = await import('path');
const out = `./backup/${bucket}`;
const list = await fetch(`${u}/storage/v1/object/list/${bucket}`, {
  method: 'POST',
  headers: { apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ limit: 10000 }),
}).then(r => r.json());
for (const o of (list || [])) {
  const p = path.join(out, o.name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const obj = await fetch(`${u}/storage/v1/object/${bucket}/${o.name}`, {
    headers: { apikey: k, Authorization: `Bearer ${k}` },
  }).then(r => r.arrayBuffer());
  fs.writeFileSync(p, Buffer.from(obj));
  console.log('saved', o.name);
}
console.log(`done: ${bucket}`);
```

> Simplest alternative: the dashboard's **Download** on each bucket.

## Backup history

Query the `backup_history` table (the app can show it in the Backup
view):

```sql
select kind, db_path, status, error, created_at
from backup_history order by created_at desc limit 20;
```

`status` is `running` → `ok` / `failed` with `error` text, so you never
see a green status that isn't backed by a real write.

## Restore

**DB (from a JSON backup):**
1. `run-backup` writes table JSON; to restore, read `db-<stamp>.json`
   and POST each table back (or use `supabase` CLI / SQL `copy`).
   For a from-scratch restore, re-create the schema (0001/0003) then
   import the JSON.
2. **PITR** (preferred for DB): Dashboard → Database → Backups →
   *Restore to point in time*. Supabase forks a new project at that
   instant; you can then point the app at it.

**Media (from versioning / local archive):**
- If **bucket versioning** is on: in the Storage dashboard, view an
  object's versions and restore a prior one (or it's still retrievable
  as a non-current version).
- From a **local archive**: re-upload `backup/media/*` and
  `backup/thumbs/*` (same paths) via the dashboard or the service-key
  `PUT` shown above.

**Legacy references (safety net):** the original single-file library
still has its own `localStorage` favourites/notes and its own media
folder; it is never deleted by the migration, so it remains a fallback.

## Restore checklist

- [ ] Confirm the target instant, then PITR-fork (or import JSON).
- [ ] Restore/verify media buckets (versioning or re-upload).
- [ ] Point `config.js` at the restored project URL + keys.
- [ ] Log in → "Everything" count matches pre-incident (400+).
- [ ] Spot-check 3 items + 1 favourite + 1 note.
