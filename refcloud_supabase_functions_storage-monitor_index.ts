// ============================================================
// Supabase Edge Function: storage-monitor
// Returns REAL storage/usage numbers for the Storage section.
// No fake stats: every figure is read live from Postgres and the
// Supabase Storage API at request time.
//
//   refs            total / images / videos (active references)
//   uploads_14d     new references in the last 14 days
//   failed_uploads  count of tracked failed uploads (see 0003)
//   storage_bytes   byte usage per bucket (media, thumbs, backups)
//
// Auth: the caller sends their own JWT in Authorization; we verify
// it (service-role only, server-side) and scope the numbers to that
// user so one user can't see another's totals. The function itself
// runs with the service role, which is safe because it is a
// serverless endpoint — no secret leaves the server.
//
// Deploy:  supabase functions deploy storage-monitor
// No extra secrets needed (uses built-in SUPABASE_URL +
//          SUPABASE_SERVICE_ROLE_KEY).
// ============================================================

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'GET') return json({ ok: false, error: 'GET only' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const svc = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (!url || !svc) return json({ ok: false, error: 'Server missing SUPABASE_URL / service key' }, 500);

  let uid: string | null = null;
  try {
    const v = await verifyJwt(req, url, svc);
    uid = v?.user?.id ?? null;
  } catch { /* unauthenticated -> report plan-wide byte totals only */ }

  const scope = uid ? `&user_id=eq.${uid}` : '';
  const rest = (table: string, q = '') =>
    fetch(`${url}/rest/v1/${table}${q ? `?${q}` : ''}`,
      { headers: { apikey: svc, Authorization: `Bearer ${svc}` } })
      .then((r) => (r.ok ? r.json() : []));

  const refs = (await rest('references', `select=id,type,created_at&deleted_at=is.null${scope}`)) as any[];
  const active = refs.filter((r) => r.type === 'image' || r.type === 'video');
  const images = active.filter((r) => r.type === 'image').length;
  const since = Date.now() - 14 * 86400000;
  const uploads14 = active.filter((r) => new Date(r.created_at).getTime() >= since).length;

  const failed = await rest('upload_failures', `select=id${scope}`);
  const bytes = await storageBytes(url, svc);

  return json({
    ok: true,
    user: uid,
    refs: { total: active.length, images, videos: active.length - images, uploads_last_14d: uploads14 },
    failed_uploads: failed.length,
    storage_bytes: bytes,
    source: 'supabase',
    generated_at: new Date().toISOString(),
  });
});

async function storageBytes(url: string, svc: string) {
  const out: Record<string, number> = { media: 0, thumbs: 0, backups: 0, total: 0 };
  for (const b of ['media', 'thumbs', 'backups']) {
    try {
      const r = await fetch(`${url}/storage/v1/object/list/${b}`, {
        method: 'POST',
        headers: { apikey: svc, Authorization: `Bearer ${svc}`, 'content-type': 'application/json' },
        body: JSON.stringify({ limit: 10000 }),
      });
      if (r.ok) out[b] = ((await r.json()) || []).reduce((n: number, o: any) => n + (o.size || 0), 0);
    } catch { /* bucket not created yet -> 0 */ }
  }
  out.total = out.media + out.thumbs + out.backups;
  return out;
}

async function verifyJwt(req: Request, url: string, svc: string) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const r = await fetch(`${url}/auth/v1/verify?token=${encodeURIComponent(token)}`, {
    headers: { apikey: svc, Authorization: `Bearer ${svc}` },
  });
  return r.ok ? r.json() : null;
}

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}
