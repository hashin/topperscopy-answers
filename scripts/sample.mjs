// Picks the pilot's copies: a seeded random draw, stratified by paper, of copies whose questions the existing OCR has read
// (so each answer has a question to attach to) and whose PDF still downloads. Writes pilot/sample.json.
// Re-running with the same --seed against the same copies.json gives the same sample.
//   node scripts/sample.mjs [--seed 20261214] [--write]
import fs from 'node:fs';
import { allCopies, copyQuestions, UA } from '../lib/site.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const SEED = +arg('seed', 20261214);
const QUOTA = { GS1: 8, GS2: 8, GS3: 8, GS4: 8, Essay: 8, optional: 10 };   // 50
const MIN_Q = 3;                    // fewer read questions than this usually means a partly read booklet: a poor test of linking

function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const rnd = mulberry32(SEED);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const bucket = p => /^(GS[1-4]|Essay)$/.test(p) ? p : p === 'Other' ? null : 'optional';

async function isPdf(u) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
  try {
    const r = await fetch(u, { headers: { 'user-agent': UA, range: 'bytes=0-7' }, signal: ac.signal, redirect: 'follow' });
    if (r.status !== 200 && r.status !== 206) return false;
    const b = Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString('latin1');
    return b === '%PDF-';
  } catch { return false; } finally { clearTimeout(t); ac.abort(); }
}

const copies = (await allCopies()).filter(c => !c.linkOnly && c.n >= MIN_Q && bucket(c.paper));
const pools = {};
for (const c of copies) (pools[bucket(c.paper)] ||= []).push(c);
// Sort before shuffling so the draw depends on the seed and the set of copies, not on copies.json's key order.
for (const k in pools) shuffle(pools[k].sort((a, b) => a.cid < b.cid ? -1 : 1));

const picked = [], skipped = [];
const subjects = new Map();          // optionals: at most 2 per subject, so 10 picks span ≥ 5 subjects
for (const [b, n] of Object.entries(QUOTA)) {
  let got = 0;
  for (const c of pools[b] || []) {
    if (got >= n) break;
    if (b === 'optional' && (subjects.get(c.paper) || 0) >= 2) continue;
    if (picked.some(p => p.topper === c.topper && p.paper === c.paper)) continue;   // two copies of one person's paper teach less
    if (!(await isPdf(c.url))) { skipped.push({ cid: c.cid, url: c.url, why: 'PDF not reachable' }); continue; }
    const { questions } = await copyQuestions(c.cid).catch(() => ({ questions: [] }));
    if (questions.filter(q => q.page).length < MIN_Q) { skipped.push({ cid: c.cid, why: 'too few questions with a page' }); continue; }
    picked.push({ ...c, bucket: b, questions });
    if (b === 'optional') subjects.set(c.paper, (subjects.get(c.paper) || 0) + 1);
    got++;
    process.stdout.write(`\r${picked.length}/50 picked`);
  }
}
console.log(`\npool: ${copies.length} eligible copies · picked ${picked.length} · skipped ${skipped.length} (${skipped.filter(s => /PDF/.test(s.why)).length} dead PDFs)`);
const by = {}; for (const p of picked) by[p.paper] = (by[p.paper] || 0) + 1; console.log(by);
const out = { seed: SEED, made: new Date().toISOString(), quota: QUOTA, minQuestions: MIN_Q, eligible: copies.length, copies: picked, skipped };
if (process.argv.includes('--write')) { fs.writeFileSync('pilot/sample.json', JSON.stringify(out, null, 1)); console.log('wrote pilot/sample.json'); }
else console.log('dry run: add --write to save');
