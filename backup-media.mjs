// usage: node backup-media.mjs <supabase_url> <service_key> <bucket>
// Creates a local snapshot of a Supabase Storage bucket.
const [u, k, bucket] = [process.argv[2], process.argv[3], process.argv[4]];
if (!u || !k || !bucket) { console.error('usage: node backup-media.mjs <url> <key> <bucket>'); process.exit(1); }

const fs = await import('fs'), path = await import('path');
const outDir = `./backup/${bucket}`;

const list = await fetch(`${u}/storage/v1/object/list/${bucket}`, {
  method: 'POST',
  headers: { apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ limit: 10000 }),
}).then(r => r.json());

if (!Array.isArray(list)) { console.error('Failed to list objects:', list); process.exit(1); }

for (const o of list) {
  const p = path.join(outDir, o.name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const obj = await fetch(`${u}/storage/v1/object/${bucket}/${o.name}`, {
    headers: { apikey: k, Authorization: `Bearer ${k}` },
  }).then(r => r.arrayBuffer());
  fs.writeFileSync(p, Buffer.from(obj));
  console.log('saved', o.name);
}
console.log(`done: ${bucket}`);
