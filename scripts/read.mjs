// Reads the pilot copies page by page with every model in --models, saves each model's raw reply per copy under
// raw/<model>/<cid>.json (committed: resumable, and the record of what each model said), crops the figures it boxed to
// out/f/<hash>.png, and writes a small review image per page to out/p/<cid>/<page>.jpg. `publish` uploads out/.
//   node scripts/read.mjs [--models gemini-3.1-flash-lite,gemini-3.5-flash-lite] [--minutes 330] [--copies 50] [--par 4]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import sharp from 'sharp';
import { UA } from '../lib/site.mjs';
import { pacer, ask, parseJson } from '../lib/gemini.mjs';
import { answerPrompt } from '../lib/prompt.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const MODELS = arg('models', 'gemini-3.1-flash-lite,gemini-3.5-flash-lite').split(',');
const DEADLINE = Date.now() + 60000 * +arg('minutes', 330);
const LIMIT = +arg('copies', 50), PAR = +arg('par', 4);
const KEY = process.env.GEMINI_API_KEY;
const EVERY = +arg('publish-every', 0);
let sinceUpload = 0;
// Child processes, not imports: assemble and publish stay runnable on their own, and a failed upload must not stop the reading.
const sub = f => new Promise(ok => { const c = spawn('node', [f], { stdio: 'inherit' }); c.on('close', k => { if (k) console.log(`${f} exited ${k}; reading goes on`); ok(); }); });
if (!KEY) { console.error('GEMINI_API_KEY is not set'); process.exit(1); }

const READ_DPI = 150;        // what the model sees; the same resolution the question OCR uses
const FIG_DPI = 110;         // stored figures: enough to read hand-lettered labels, ~45 % of the pixels of 150 DPI
const FIG_COLOURS = 4;       // 2-bit grey: hand-drawn line art survives, file size drops ~4–8× against 8-bit
const REVIEW_W = 900;        // review page images (temporary, deleted after the review)
const CACHE = '.cache';
fs.mkdirSync(path.join(CACHE, 'pdf'), { recursive: true });

const sample = JSON.parse(fs.readFileSync('pilot/sample.json', 'utf8')).copies.slice(0, LIMIT);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const rawPath = (m, cid) => `raw/${m}/${cid}.json`;
const loadRaw = (m, cid) => { try { return JSON.parse(fs.readFileSync(rawPath(m, cid), 'utf8')); } catch { return { model: m, cid, pages: {} }; } };
const saveRaw = r => { fs.mkdirSync(path.dirname(rawPath(r.model, r.cid)), { recursive: true }); fs.writeFileSync(rawPath(r.model, r.cid), JSON.stringify(r, null, 1)); };

async function pdfOf(c) {
  const f = path.join(CACHE, 'pdf', c.cid + '.pdf');
  if (fs.existsSync(f)) return f;
  const r = await fetch(c.url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(300000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const b = Buffer.from(await r.arrayBuffer());
  if (b.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('not a PDF');
  fs.writeFileSync(f, b);
  return f;
}
function pageCount(pdf) {
  const r = spawnSync('pdfinfo', [pdf], { encoding: 'utf8' });
  return +((r.stdout || '').match(/Pages:\s+(\d+)/) || [])[1] || 0;
}
// Renders pages a..b in grey in one pdftoppm call; returns {page: file}.
function render(pdf, cid, a, b) {
  const dir = path.join(CACHE, 'pg', cid); fs.mkdirSync(dir, { recursive: true });
  if (!fs.readdirSync(dir).length) spawnSync('pdftoppm', ['-gray', '-png', '-r', String(READ_DPI), '-f', String(a), '-l', String(b), pdf, path.join(dir, 'p')], { stdio: 'ignore', timeout: 900000 });
  const out = {};
  for (const f of fs.readdirSync(dir)) { const m = f.match(/^p-0*(\d+)\.png$/); if (m) out[+m[1]] = path.join(dir, f); }
  return out;
}

// Crop one boxed figure, store it once by content. Returns {key, w, h, bytes} or null for a box too small to be a figure.
async function saveFigure(png, box) {
  const meta = await sharp(png).metadata();
  let [y0, x0, y1, x1] = (box || []).map(Number);
  if (![y0, x0, y1, x1].every(Number.isFinite) || y1 <= y0 || x1 <= x0) return null;
  const pad = 12;                                                   // models box tightly; keep the edge of a stroke
  const left = Math.max(0, Math.floor(x0 / 1000 * meta.width) - pad), top = Math.max(0, Math.floor(y0 / 1000 * meta.height) - pad);
  const width = Math.min(meta.width - left, Math.ceil((x1 - x0) / 1000 * meta.width) + 2 * pad);
  const height = Math.min(meta.height - top, Math.ceil((y1 - y0) / 1000 * meta.height) + 2 * pad);
  if (width * height < 0.015 * meta.width * meta.height) return null;   // under 1.5 % of the page: a tick or an underline
  const buf = await sharp(png).extract({ left, top, width, height })
    .resize({ width: Math.round(width * FIG_DPI / READ_DPI) })
    .normalise().grayscale()
    .png({ palette: true, colours: FIG_COLOURS, compressionLevel: 9, effort: 10 })
    .toBuffer();
  const key = `f/${sha(buf).slice(0, 20)}.png`;                     // same bytes → same key → stored once
  const f = path.join('out', key);
  if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); }
  return { key, w: Math.round(width * FIG_DPI / READ_DPI), h: Math.round(height * FIG_DPI / READ_DPI), bytes: buf.length };
}
async function reviewImage(png, cid, p) {
  const f = path.join('out', 'p', cid, p + '.jpg');
  if (fs.existsSync(f)) return;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  await sharp(png).resize({ width: REVIEW_W }).normalise().jpeg({ quality: 55, mozjpeg: true }).toFile(f);
}

async function pool(items, n, fn) { const q = items.slice(); await Promise.all(Array.from({ length: n }, async () => { while (q.length && Date.now() < DEADLINE) await fn(q.shift()); })); }

const pacers = Object.fromEntries(MODELS.map(m => [m, pacer(m)]));
const stats = Object.fromEntries(MODELS.map(m => [m, { pages: 0, failed: 0, inTok: 0, outTok: 0 }]));
const index = fs.existsSync('pilot/pages.json') ? JSON.parse(fs.readFileSync('pilot/pages.json', 'utf8')) : {};

async function crop(out, png) {
  for (const fg of out.figs || []) { try { fg.file = await saveFigure(png, fg.box); } catch (e) { fg.file = null; fg.cropError = String(e.message).slice(0, 80); } }
}

// Gemma 4 31B answered 15 pages and failed 37 in a whole run on Dec 15 (HTTP 503 and 15-minute timeouts), and since every
// run re-tried failed pages before new copies, the pilot never got past its first 9. A page now gets one try per run, in
// at most MAX_RUNS runs; after that it stays a gap and the run moves on.
const MAX_RUNS = 2;
const todo = rec => !rec || (rec.error && (rec.runs || 1) < MAX_RUNS);

// Each model walks the copies on its own (Dec 15: one copy at a time for both models let a slow Gemma hold Flash-Lite
// idle for a whole run). A copy is downloaded and rendered once, by whichever model gets there first; its page images
// are deleted once every model has passed it.
const prepared = new Map(), passed = new Map();
function prepare(c) {
  if (!prepared.has(c.cid)) prepared.set(c.cid, (async () => {
    let pdf, n;
    try { pdf = await pdfOf(c); n = pageCount(pdf); } catch (e) { console.log(`${c.cid} ${c.topper} ${c.paper}: ${e.message}`); return null; }
    // Pages before the first question are cover, instructions and marks tables: not read, to save quota.
    const first = Math.max(1, Math.min(...c.questions.map(q => q.page).filter(Boolean)));
    const pages = Array.from({ length: n - first + 1 }, (_, k) => first + k);
    index[c.cid] = { pages: n, first };
    const png = render(pdf, c.cid, first, n);
    for (const p of pages) if (png[p]) await reviewImage(png[p], c.cid, p);
    console.log(`${c.cid} ${c.topper} ${c.paper} (${c.source}): pages ${first}–${n}`);
    return { pages, png };
  })());
  return prepared.get(c.cid);
}
function pass(c) {
  passed.set(c.cid, (passed.get(c.cid) || 0) + 1);
  if (passed.get(c.cid) === MODELS.length) fs.rmSync(path.join(CACHE, 'pg', c.cid), { recursive: true, force: true });
}
// With --publish-every N, assemble and upload after every N copies a model finishes, one upload at a time.
let uploading = null;
async function maybeUpload() {
  if (!EVERY || ++sinceUpload < EVERY || uploading) return;
  sinceUpload = 0;
  fs.writeFileSync('pilot/pages.json', JSON.stringify(index, null, 1));
  uploading = (async () => { await sub('scripts/assemble.mjs'); await sub('scripts/publish.mjs'); })();
  await uploading; uploading = null;
}
const pending = (raw, p) => todo(raw.pages[p]) || !!(raw.pages[p]?.text && parseJson(raw.pages[p].text));

async function readWith(m) {
  for (const c of sample) {
    if (Date.now() > DEADLINE || pacers[m].dead) break;
    const raw = loadRaw(m, c.cid);
    // A copy this model has finished is skipped without downloading it (index.json says which pages it has).
    const known = index[c.cid];
    if (known && Array.from({ length: known.pages - known.first + 1 }, (_, k) => known.first + k).every(p => !pending(raw, p))) { pass(c); continue; }
    const got = await prepare(c);
    if (!got) { pass(c); continue; }
    const { pages, png } = got;
    await pool(pages.filter(p => png[p] && pending(raw, p)), PAR, async p => {
      // A reply stored as unparseable may parse now that parseJson repairs more: use it without spending a request.
      const old = raw.pages[p];
      if (old?.text && parseJson(old.text)) { const out = parseJson(old.text); await crop(out, png[p]); const { error, text, ...rest } = old; raw.pages[p] = { ...rest, out, rescued: true }; saveRaw(raw); return; }
      if (pacers[m].dead) return;
      const here = c.questions.filter(q => q.page === p);
      const prev = c.questions.filter(q => q.page && q.page < p).pop();
      const img = fs.readFileSync(png[p]).toString('base64');
      const t0 = Date.now();
      const r = await ask(pacers[m], [{ text: answerPrompt({ paper: c.paper, questionsHere: here, prevQuestion: prev?.text }) }, { inline_data: { mime_type: 'image/png', data: img } }], KEY);
      const runs = old?.error ? (old.runs || 1) + 1 : 1;
      if (r.error) { stats[m].failed++; raw.pages[p] = { error: r.error, runs }; saveRaw(raw); return; }
      const parsed = parseJson(r.text);
      const rec = { ms: Date.now() - t0, inTok: r.usage.promptTokenCount || 0, outTok: r.usage.candidatesTokenCount || 0, thinkTok: r.usage.thoughtsTokenCount || 0, finish: r.finish || null };
      if (!parsed) Object.assign(rec, { error: 'unparseable reply', runs, text: r.text.slice(0, 4000) });
      else { rec.out = parsed; await crop(parsed, png[p]); }
      raw.pages[p] = rec; saveRaw(raw);
      Object.assign(stats[m], { pages: stats[m].pages + 1, inTok: stats[m].inTok + rec.inTok, outTok: stats[m].outTok + rec.outTok });
    });
    if (Date.now() > DEADLINE) break;   // a copy cut off by the deadline is not passed: its images stay for the next run's model
    pass(c);
    await maybeUpload();
  }
}
await Promise.all(MODELS.map(readWith));
fs.writeFileSync('pilot/pages.json', JSON.stringify(index, null, 1));
console.log(JSON.stringify(stats));
for (const m of MODELS) if (pacers[m].dead) console.log(`${m}: day's quota spent — the next run continues`);
