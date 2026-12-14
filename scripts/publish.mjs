// Uploads out/ and the review page to this repo's own R2 bucket.
//   f/<hash>.png   figures — named by content, so never uploaded twice; immutable
//   p/<cid>/<n>.jpg review page images — TEMPORARY: `--purge-review` deletes them once the review is done
//   r/*.json       review bundles — gzipped in R2 (Content-Encoding: gzip), re-uploaded every run
//   index.html     the review page
// Hard stop: nothing is uploaded if the bucket would pass R2_CAP_GB (default 15 of the 20 GB allowed).
//   node scripts/publish.mjs [--dry] [--purge-review]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { r2client, listBucket } from '../lib/r2.mjs';

const DRY = process.argv.includes('--dry');
const CAP = 1e9 * +(process.env.R2_CAP_GB || 15);
const r2 = DRY ? null : r2client();
const walk = d => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
const gb = b => (b / 1e9).toFixed(3) + ' GB';

const have = DRY ? { keys: new Map(), bytes: 0 } : await listBucket(r2);
console.log(`bucket now: ${have.keys.size} objects, ${gb(have.bytes)} (cap ${gb(CAP)})`);

if (process.argv.includes('--purge-review')) {
  const doomed = [...have.keys.keys()].filter(k => k.startsWith('p/'));
  for (const k of doomed) { const r = await r2('DELETE', k); if (r.status !== 204 && r.status !== 200) console.log('delete failed', k, r.status); }
  console.log(`deleted ${doomed.length} review images`);
  process.exit(0);
}

const jobs = [];
for (const f of walk('out')) {
  const key = path.relative('out', f).split(path.sep).join('/');
  const immutable = key.startsWith('f/') || key.startsWith('p/');
  if (immutable && have.keys.has(key)) continue;
  let body = fs.readFileSync(f), headers;
  if (key.endsWith('.json')) { body = zlib.gzipSync(body, { level: 9 }); headers = { 'content-type': 'application/json', 'content-encoding': 'gzip', 'cache-control': 'no-cache' }; }
  else if (key.endsWith('.png')) headers = { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' };
  else headers = { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' };
  jobs.push({ key, body, headers });
}
const html = fs.readFileSync('review/index.html');
jobs.push({ key: 'index.html', body: html, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });

const replaced = jobs.reduce((s, j) => s + (have.keys.get(j.key) || 0), 0);
const after = have.bytes - replaced + jobs.reduce((s, j) => s + j.body.length, 0);
const kind = k => k.split('/')[0].replace('index.html', 'page');
const by = {}; for (const j of jobs) { const b = by[kind(j.key)] ||= { n: 0, bytes: 0 }; b.n++; b.bytes += j.body.length; }
console.log('to upload:', Object.entries(by).map(([k, v]) => `${k}: ${v.n} (${(v.bytes / 1e6).toFixed(2)} MB)`).join(' · '), `→ bucket after: ${gb(after)}`);
if (after > CAP) { console.error(`STOP: would pass the ${gb(CAP)} cap. Nothing uploaded.`); process.exit(2); }
if (DRY) process.exit(0);

let done = 0, failed = 0;
const q = jobs.slice();
await Promise.all(Array.from({ length: 8 }, async () => {
  while (q.length) {
    const j = q.shift();
    for (let t = 0; t < 3; t++) {
      try { const r = await r2('PUT', j.key, { body: j.body, headers: j.headers }); if (r.ok) { done++; break; } if (t === 2) { failed++; console.log('PUT', j.key, r.status); } }
      catch (e) { if (t === 2) { failed++; console.log('PUT', j.key, e.message); } }
    }
  }
}));
console.log(`uploaded ${done}, failed ${failed}`);
if (failed) process.exit(1);
