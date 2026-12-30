# Migration Report & Runbook — existing library → cloud

**Source:** `reference-library/index.html` (single-file app) with
`D.cats` (19 legacy slugs) and `D.items` (400 items: 339 images,
61 videos). Media in `media/` (400) and `posters/` (61).

**Target:** Supabase Postgres + Storage + Auth + Edge Functions,
schema in `supabase/migrations/0001_init.sql`.

This is a **data migration** (preserve everything), not a rewrite.
No existing reference, image, video, ID, favourite or note is deleted.

---

## 1. Category mapping (19 legacy → 8 new mains + subs)

The 19 legacy slugs collapse into 8 main categories; the legacy slug
is kept as a **tag** on each reference so old browsing/search still
works. (Source of truth: `0002_migrate_existing_data.sql`.)

| Legacy slug | New main | Subcategory |
|-------------|----------|-------------|
| mountains   | nature       | mountains |
| desert      | nature       | desert |
| hills       | nature       | hills |
| forest      | nature       | forest |
| arch        | architecture | arch |
| web         | web          | webdesign |
| heroes      | web          | heroes |
| travel      | web          | travel |
| brand       | web          | brand |
| footers     | web          | footers |
| glass       | ui           | glass |
| ui          | ui           | uiinteractions |
| logos       | branding     | logos |
| posters     | branding     | posters |
| mascots     | branding     | mascots |
| people      | people       | skiers |
| eyewear     | people       | eyewear |
| motion      | motion       | motionshowcase |
| reels       | social       | reels |

## 2. Stable reference IDs

Each legacy item gets `id = 'legacy-' + md5(media_path)`. This is
deterministic, so the import is **idempotent** — run it as many times
as needed, it will not create duplicates.

## 3. What is preserved

- **Title, type, media/poster path, width/height/duration** — copied 1:1.
- **Favourites & notes** — carried by the seed's `is_favourite` and
  `description`; on first login they land as the new row's values.
- **Original slug** — kept as a `tags[]` entry (searchable).
- **Media files** — original files stay in `media/` + `posters/`; they
  are copied (not moved) into Supabase Storage, so the originals survive.

## 4. Copy media into Supabase Storage

Buckets (created by `0001`): `media` (public), `thumbs` (public,
posters under a `posters/` prefix), `backups` (private).

Manual: Dashboard → Storage → upload `media/*` to `media`, and
`posters/*` to `thumbs/posters/`.

Scripted (service key; from repo root):

```bash
# originals
ls reference-library/media | while read f; do
  curl -s -T "reference-library/media/$f" \
    -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
    -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
    "$SUPABASE_URL/storage/v1/object/media/$f"
done
# posters -> thumbs bucket, posters/ prefix
ls reference-library/posters | while read f; do
  curl -s -T "reference-library/posters/$f" \
    -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
    -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
    "$SUPABASE_URL/storage/v1/object/thumbs/posters/$f"
done
```

> For a personal library the top-level, user-agnostic paths above are
> fine. New *uploads* through the app are namespaced `<user_id>/...`
> to satisfy the storage RLS policy.

## 5. Import legacy data

```bash
# build the payload from the seed:
node -e "const s=require('./public/js/data-seed.js');
console.log(JSON.stringify({user_id: process.argv[1], categories: s.categories, items: s.items}))" \
  "<YOUR_USER_UUID>" > migrate-payload.json

# send it:
curl -X POST "$SUPABASE_URL/functions/v1/migrate-legacy" \
  -H "apikey: $SUPABASE_ANON_KEY" -H "Content-Type: application/json" \
  -d @migrate-payload.json
```

Expected response: `{"ok":true, "items_sent":400, ...}`. Verify in the
app: log in → "Everything" shows 400 tiles; each category count matches
the seed.

## 6. Verifying the migration (acceptance checks)

- [ ] 400 references visible in "Everything".
- [ ] 8 main categories + subcategories in the sidebar, counts correct.
- [ ] Search an original slug (e.g. `mountains`) returns its items (tag preserved).
- [ ] Open 3 known items: image + 2 videos render (media buckets correct).
- [ ] A favourite shows ★; a note shows in the viewer.
- [ ] 9 default tools on the Inspiration tools page.

## 7. Multi-user note (design decision)

`categories` uses a **global** `id`/`slug` (single-user assumption),
suitable for a **solo personal library** — which is what this is.
Storage objects are written user-namespaced and all data tables are
RLS-scoped by `user_id`, so *data* is already multi-safe.

If you later share the tool, the category `slug` PK would collide
across users. The safe extension is to make `categories.id` a
`(user_id, slug)` composite key and qualify the `parent_id` / FKs by
user — a one-migration change. **Until then, keep it to one account.**
Documented now so it is not silently assumed to be multi-tenant.
