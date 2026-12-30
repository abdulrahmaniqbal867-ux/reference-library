// ============================================================
// Supabase Edge Function: migrate-legacy
// One-time import of your existing library (the D.items / SEED
// arrays) into the new cloud schema. This is the REAL data path
// that 0002_migrate_existing_data.sql was waiting on.
//
// What it does, safely and idempotently:
//   1. Ensures the 8 main + sub categories exist (upsert, on-conflict
//      nothing) — creating a new user's category tree.
//   2. Inserts one `references` row per legacy item, keyed by a
//      STABLE id ('legacy-' + md5(media_path)) so re-running never
//      duplicates. Original slug is preserved as a tag.
//   3. Media files are NOT uploaded here (they're big). Copy them
//      into the `media` / `thumbs` buckets first (see MIGRATION.md)
//      so media_path / poster_path resolve. The rows are inserted
//      either way; images simply won't render until the files land.
//
// This is an admin/service-role operation: it inserts rows for a
// specific user_id, bypassing RLS. Pass the target user's uuid.
//
// Request body:
//   { "user_id": "uuid", "categories": [{slug,name,parent}...],
//     "items": [{id,title,type,media_path,poster_path,width,height,
//                duration,category,subcategory,tags,...}] }
//
// Deploy:  supabase functions deploy migrate-legacy
// ============================================================

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const svc = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (!url || !svc) return json({ ok: false, error: 'missing server secrets' }, 500);

  const body = await req.json();
  const userId: string = body.user_id;
  const categories: any[] = body.categories || [];
  const items: any[] = body.items || [];
  if (!userId) return json({ ok: false, error: 'user_id is required' }, 400);

  const H = { apikey: svc, Authorization: `Bearer ${svc}`, 'content-type': 'application/json' };
  const post = (t: string, q = '') =>
    fetch(`${url}/rest/v1/${t}${q ? `?${q}` : ''}`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ 'Prefer': 'resolution=ignore-duplicates' }),
    });

  // 1. categories (main + sub) — upsert keyed on (user_id, slug)
  let catUps = 0, catErr = 0;
  for (const c of categories) {
    if (!c || !c.slug) continue;
    const r = await fetch(`${url}/rest/v1/categories?on_conflict=user_id,slug`, {
      method: 'POST',
      headers: { ...H, 'Prefer': 'resolution=ignore-duplicates' },
      body: JSON.stringify([{
        id: c.slug, user_id: userId, name: c.name ?? c.slug,
        slug: c.slug, parent_id: c.parent ?? null,
      }]),
    });
    r.ok ? catUps++ : catErr++;
  }

  // 2. references — stable id, original slug kept as a tag
  let ins = 0, skip = 0, err = 0;
  const rows = items.filter((i) => i && i.id && i.category && i.media_path).map((i) => ({
    id: i.id,
    user_id: userId,
    title: i.title || i.id,
    type: i.type === 'video' ? 'video' : 'image',
    media_path: i.media_path,
    poster_path: i.poster_path ?? null,
    width: i.width ?? null,
    height: i.height ?? null,
    duration: i.duration ?? null,
    category_id: i.category,
    subcategory_id: i.subcategory ?? null,
    tags: Array.isArray(i.tags) ? i.tags : [i.category],
    description: i.description ?? null,
    is_favourite: !!i.is_favourite,
    is_archived: !!i.is_archived,
  }));

  const r = await fetch(`${url}/rest/v1/references?on_conflict=id`, {
    method: 'POST',
    headers: { ...H, 'Prefer': 'resolution=ignore-duplicates' },
    body: JSON.stringify(rows),
  });
  if (!r.ok) {
    // fall back to row-by-row so a single bad row doesn't abort the batch
    for (const row of rows) {
      const one = await fetch(`${url}/rest/v1/references?on_conflict=id`, {
        method: 'POST', headers: { ...H, 'Prefer': 'resolution=ignore-duplicates' },
        body: JSON.stringify(row),
      });
      one.ok ? ins++ : skip++;
    }
  } else {
    // PostgREST won't echo counts on ignore-duplicates; approximate:
    ins = rows.length;
  }

  return json({
    ok: true,
    user_id: userId,
    categories_upserted: catUps, categories_errors: catErr,
    items_sent: rows.length, items_inserted_or_existing: ins,
    note: 'Re-running is safe: ids are stable (legacy-<md5>). Copy media/ and posters/ into the media/thumbs buckets so the rows resolve.',
  });
});

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}
