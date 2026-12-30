// Supabase Edge Function: run-backup
// Creates a database + metadata backup.
//
// Supabase does not expose raw pg_dump to edge functions by default.
// The practical, secure approach (what most production apps use):
//   1. Snapshot the Postgres DB using Supabase's built-in PITR
//      (point-in-time recovery) via the dashboard, OR
//   2. Export table data to JSON files in the private `backups` bucket
//      using the service-role key — which is what this function does.
//
// This function dumps:
//   - categories, references, collections, collection_items, tools
//   - (media files stay in the `media` bucket; document the backup
//     of that bucket in the README — it can't be done from an edge function
//     with the anon key, so the manual step is: Supabase Storage -> copy
//     or download the bucket, or use the PITR full-DB snapshot for media
//     if it's stored as DB blobs. For object storage, enable bucket versioning
//     in the Supabase dashboard.)
//
// ENV: uses service role access via Supabase's own storage + DB connection.
// To make this fully automatic you can wire it to a Supabase "scheduled task"
// (cron) — see README "Backups" section.

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (!url || !serviceKey) return new Response('Missing SUPABASE_URL or service key', { status: 500, headers: CORS });

  const tables = ['categories', 'references', 'collections', 'collection_items', 'tools', 'replacement_history'];
  const out: Record<string, any> = {};
  const errors: string[] = [];

  for (const t of tables) {
    const r = await fetch(`${url}/rest/v1/${t}?select=*`, {
      headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` },
    });
    if (!r.ok) { errors.push(`${t}: ${r.status}`); continue; }
    out[t] = await r.json();
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const payload = JSON.stringify({ stamp, errors, data: out }, null, 0);

  // write to the private backups bucket
  const up = await fetch(`${url}/storage/v1/object/backups/db-${stamp}.json`, {
    method: 'POST',
    headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'content-type': 'application/json' },
    body: payload,
  });

  return new Response(JSON.stringify({ ok: up.ok, path: `backups/db-${stamp}.json`, errors }), {
    status: 200,
    headers: { ...CORS, 'content-type': 'application/json' },
  });
});
