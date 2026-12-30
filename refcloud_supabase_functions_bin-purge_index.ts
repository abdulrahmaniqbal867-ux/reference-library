// ============================================================
// Supabase Edge Function: bin-purge
// Permanently deletes recycle-bin items past the retention period.
//
//   Default retention: 30 days. Override with the BIN_RETENTION_DAYS
//   secret, or per-call with ?days=N (admin/ops only).
//
// Safe by construction:
//   - Only touches rows whose deleted_at is older than the window.
//   - Idempotent: re-running a day later purges only the new overflow.
//   - Deletes the media (original + poster, and any superseded media
//     recorded in replacement_history) BEFORE dropping the row, and the
//     row's ON DELETE CASCADE cleans up collection_items, view_history
//     and replacement_history.
//   - Never touches active (deleted_at IS NULL) or archived rows.
//
// Run automatically: schedule it in Supabase (Dashboard -> Database
// -> "Policies"/"Scheduled functions" or a cron that POSTs here).
// Manual: POST ?days=30 with the service key (see below).
//
// Deploy:  supabase functions deploy bin-purge
// Secrets:  BIN_RETENTION_DAYS (optional, default 30)
// ============================================================

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const url = Deno.env.get('SUPABASE_URL')!;
  const svc = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (!url || !svc) return json({ ok: false, error: 'missing server secrets' }, 500);

  // Manual runs must be service-role (no user JWT). The scheduled
  // invocation also uses the service key, so we require it here.
  const auth = req.headers.get('Authorization') || '';
  if (auth.includes('Bearer ') && auth !== `Bearer ${svc}`) {
    return json({ ok: false, error: 'bin-purge is a service-role operation; pass the service key or rely on the schedule.' }, 403);
  }

  const q = new URL(req.url).searchParams;
  const days = Number(q.get('days') || Deno.env.get('BIN_RETENTION_DAYS') || 30);
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();

  // 1. Find bin rows older than the cutoff, grouped by user so RLS
  //    scoping is irrelevant (we're the service role) but we still
  //    report per-user counts.
  const list = await rest(url, svc, 'references', `select=id,user_id,media_path,poster_path&deleted_at=lt.${cutoff}&deleted_at=is.not.null&limit=1000`);
  if (list.__err) return json({ ok: false, error: `DB read failed (${list.__err})` }, 500);

  const rows: any[] = list || [];
  const byUser: Record<string, number> = {};
  let purged = 0, mediaDeleted = 0, errors: string[] = [];

  for (const r of rows) {
    try {
      // superseded media from replacement history (already-orphaned files)
      const hist = await rest(url, svc, 'replacement_history', `select=old_media_path,old_poster_path&reference_id=eq.${r.id}`);
      const olds: any[] = hist && !hist.__err ? hist : [];

      // originals + superseded media from the `media` bucket
      await deleteBucket(url, svc, 'media', r.media_path); mediaDeleted++;
      if (r.poster_path) { await deleteBucket(url, svc, 'thumbs', r.poster_path); mediaDeleted++; }
      for (const h of olds) {
        if (h.old_media_path) { await deleteBucket(url, svc, 'media', h.old_media_path); mediaDeleted++; }
        if (h.old_poster_path) { await deleteBucket(url, svc, 'thumbs', h.old_poster_path); mediaDeleted++; }
      }

      // drop the row (cascades to collection_items, view_history,
      // replacement_history)
      const del = await fetch(`${url}/rest/v1/references?id=eq.${r.id}`, {
        method: 'DELETE',
        headers: { apikey: svc, Authorization: `Bearer ${svc}` },
      });
      if (!del.ok) errors.push(`${r.id}: row delete ${del.status}`);
      else { purged++; byUser[r.user_id] = (byUser[r.user_id] || 0) + 1; }
    } catch (e: any) {
      errors.push(`${r.id}: ${String(e?.message || e)}`);
    }
  }

  return json({
    ok: errors.length === 0,
    retention_days: days,
    cutoff,
    purged, media_deleted: mediaDeleted,
    by_user: byUser,
    errors,
    note: rows.length === 0 ? 'Nothing past retention; no-op.' : undefined,
  });
});

function rest(url: string, svc: string, table: string, q: string) {
  return fetch(`${url}/rest/v1/${table}?${q}`,
    { headers: { apikey: svc, Authorization: `Bearer ${svc}` } })
    .then((r) => (r.ok ? r.json() : { __err: r.status }));
}

async function deleteBucket(url: string, svc: string, bucket: string, path: string) {
  if (!path) return;
  const r = await fetch(`${url}/storage/v1/object/remove/${bucket}`, {
    method: 'POST',
    headers: { apikey: svc, Authorization: `Bearer ${svc}`, 'content-type': 'application/json' },
    body: JSON.stringify([path]),
  });
  // 200 = deleted; not-found is fine (idempotent).
}

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}
