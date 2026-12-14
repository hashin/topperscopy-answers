// Read-only access to the public topperscopy site. This repo never writes to it.
export const SITE = process.env.SITE_BASE || 'https://topperscopy.hashin.me';
export const UA = 'topperscopy-answers (+https://topperscopy.hashin.me)';

// The same 48-bit id as copyId() in topperscopy/build.js and cid() in assets/app.js, so a copy here and a card there agree.
export function copyId(u) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < u.length; i++) { const c = u.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = (Math.imul(b, 33) ^ c) >>> 0; }
  return ((a >>> 0) * 65536 + (b >>> 16)).toString(36);
}

export async function getJson(path) {
  const r = await fetch(SITE + path, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

// copies.json → flat list. Copy row: [paper, source, url, nQuestions, linkOnly, note?]
export async function allCopies() {
  const c = await getJson('/data/copies.json');
  const out = [];
  for (const [topper, t] of Object.entries(c.toppers))
    for (const [paper, source, url, n, linkOnly] of t.copies)
      out.push({ cid: copyId(url), topper, air: t.air ?? null, year: t.year ?? null, paper, source, url, n: n || 0, linkOnly: !!linkOnly });
  return out;
}

// data/cu/<cid>.json = [url, [[text, page, marks, words], …]] — the questions the existing OCR read, with the page each starts on.
export async function copyQuestions(cid) {
  const [url, rows] = await getJson(`/data/cu/${cid}.json`);
  return { url, questions: rows.map(([text, page, marks, words], i) => ({ i, text, page: +page || null, marks: marks || null, words: words || null })) };
}
