// R2 over its S3 API, no dependencies. SigV4 is the same code as topperscopy/tools/mirror-pdfs.mjs (tested there against AWS's vector).
// This repo uses its OWN bucket (R2_BUCKET, e.g. topperscopy-answers), never the PDF mirror's.
import crypto from 'node:crypto';
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export function signV4({ method, host, path, query = '', headers = {}, payloadHash, region, service, ak, sk, amzDate }) {
  const h = {};
  for (const [k, v] of Object.entries({ ...headers, host })) h[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  const names = Object.keys(h).sort();
  const canonQuery = query.split('&').filter(Boolean).map(p => p.split('=')).map(([k, v = '']) => [k, v]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1).map(([k, v]) => k + '=' + v).join('&');
  const canonical = [method, path, canonQuery, names.map(n => n + ':' + h[n] + '\n').join(''), names.join(';'), payloadHash].join('\n');
  const day = amzDate.slice(0, 8), scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + sk, day), region), service), 'aws4_request');
  return `AWS4-HMAC-SHA256 Credential=${ak}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(key, toSign).toString('hex')}`;
}

export function r2client() {
  const E = process.env, need = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
  const missing = need.filter(k => !E[k]);
  if (missing.length) throw new Error('missing env: ' + missing.join(', '));
  const origin = E.R2_ENDPOINT || `https://${E.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, host = new URL(origin).host;
  return async function r2(method, key, { body, headers = {}, query = '' } = {}) {
    const path = '/' + E.R2_BUCKET + (key ? '/' + key.split('/').map(enc).join('/') : '');
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const payloadHash = sha256(body || '');
    const hdr = { 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash, ...headers };
    const authorization = signV4({ method, host, path, query, headers: hdr, payloadHash, region: 'auto', service: 's3', ak: E.R2_ACCESS_KEY_ID, sk: E.R2_SECRET_ACCESS_KEY, amzDate });
    return fetch(origin + path + (query ? '?' + query : ''), { method, headers: { ...hdr, authorization }, body, signal: AbortSignal.timeout(300000) });
  };
}

// Every object with its size: the truth about what is stored, used for the hard budget stop.
export async function listBucket(r2, prefix = '') {
  const keys = new Map(); let token = '';
  for (;;) {
    const q = 'list-type=2' + (prefix ? '&prefix=' + enc(prefix) : '') + (token ? '&continuation-token=' + enc(token) : '');
    const r = await r2('GET', '', { query: q });
    if (r.status !== 200) throw new Error('bucket list failed: HTTP ' + r.status);
    const x = await r.text();
    for (const c of x.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) keys.set((c[1].match(/<Key>([^<]+)</) || [])[1], +(c[1].match(/<Size>(\d+)</) || [])[1] || 0);
    token = x.includes('<IsTruncated>true</IsTruncated>') ? (x.match(/<NextContinuationToken>([^<]+)</) || [])[1] : '';
    if (!token) break;
  }
  return { keys, bytes: [...keys.values()].reduce((a, b) => a + b, 0) };
}
