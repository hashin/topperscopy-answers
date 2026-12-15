// Joins each model's page-by-page reads into one record per answer (answers/<model>/<cid>.json: the dataset), and writes
// the review bundle out/r/<cid>.json + out/r/index.json that review/index.html reads.
//
// Linking: the existing question OCR says on which page each question starts. A segment the model marks `starts` takes the
// next question that starts on that page; a segment that does not start continues the current answer. When the number of
// starting segments on a page differs from the number of questions starting there, every answer touched is marked
// link: "uncertain" rather than guessed — the review shows how often that happens.
import fs from 'node:fs';
import path from 'node:path';

const sample = JSON.parse(fs.readFileSync('pilot/sample.json', 'utf8')).copies;
const pagesIx = fs.existsSync('pilot/pages.json') ? JSON.parse(fs.readFileSync('pilot/pages.json', 'utf8')) : {};
// The review page compares two models. raw/ also keeps Gemma 4 31B's and 26B's reads (dropped Dec 15: HTTP 503s,
// timeouts, and 26B thinking 32k tokens without answering), which stay out of it.
const REVIEW = (process.env.REVIEW_MODELS || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',');
const models = (fs.existsSync('raw') ? fs.readdirSync('raw') : []).filter(m => REVIEW.includes(m) || process.env.MOCK);
const wordsOf = s => (String(s).match(/[A-Za-z0-9]+(?:['’][A-Za-z]+)?/g) || []).length;
const blockText = b => b.k === 'bullets' ? (b.items || []).join(' ') : b.k === 'table' ? (b.rows || []).flat().join(' ') : b.text || '';

function assemble(c, raw) {
  const qs = c.questions.filter(q => q.page).sort((a, b) => a.page - b.page || a.i - b.i);
  const answers = qs.map(q => ({ i: q.i, q: q.text, marks: q.marks ? +q.marks || q.marks : null, limit: q.words ? +q.words || null : null,
    startPage: q.page, pages: [], blocks: [], figs: [], link: 'ok' }));
  const byPage = {}; for (const a of answers) (byPage[a.startPage] ||= []).push(a);
  let cur = null, unread = [];
  const pages = Object.keys(raw.pages).map(Number).sort((a, b) => a - b);
  for (const p of pages) {
    const rec = raw.pages[p];
    const starting = (byPage[p] || []).slice();
    if (!rec.out) { unread.push(p); if (starting.length) cur = starting[starting.length - 1]; if (cur) cur.link = 'gap'; continue; }
    const segs = rec.out.segments || [];
    const starts = segs.filter(s => s.starts).length;
    const mismatch = starts !== starting.length;
    for (const s of segs) {
      let a;
      if (s.starts && starting.length) a = cur = starting.shift();
      else a = cur;
      if (!a) continue;                                   // text before the first question: instructions, not an answer
      if (mismatch) a.link = 'uncertain';
      if (!a.pages.includes(p)) a.pages.push(p);
      if (s.qno && !a.qno) a.qno = String(s.qno);
      if (s.role_first === 'intro' && !a.blocks.length) a.intro = true;
      if (s.role_last === 'conclusion') a.conclusion = true;
      for (const b of s.blocks || []) {
        if (b.k === 'figure') {
          const f = (rec.out.figs || [])[b.fig];
          if (!f) continue;
          a.figs.push({ page: p, kind: f.kind || null, caption: f.caption || '', labels: f.labels || [], mermaid: f.mermaid || null, file: f.file?.key || null, box: f.box || null });
          a.blocks.push({ k: 'figure', fig: a.figs.length - 1, p });
        } else a.blocks.push({ ...b, p });
      }
    }
    // A question the page should start but the model never marked: it still begins here, so the next continuation goes to it.
    if (starting.length) { for (const a of starting) a.link = 'uncertain'; cur = starting[starting.length - 1]; }
  }
  for (const a of answers) {
    const text = a.blocks.map(blockText).join(' ');
    a.words = wordsOf(text.replace(/\[illegible\]/g, ''));
    a.illegible = (text.match(/\[illegible\]/g) || []).length;
    a.unsure = (text.match(/\[\?[^\]]*\]/g) || []).length;
    a.underlined = [...text.matchAll(/__([^_]+)__/g)].map(m => m[1].trim());
    if (!a.blocks.length) a.link = a.link === 'ok' ? 'empty' : a.link;
  }
  return { cid: c.cid, url: c.url, topper: c.topper, air: c.air, year: c.year, paper: c.paper, source: c.source,
    model: raw.model, pages: pagesIx[c.cid]?.pages || null, unreadPages: unread, answers };
}

const summary = {};
fs.mkdirSync('out/r', { recursive: true });
const index = [];
for (const c of sample) {
  const per = {};
  for (const m of models) {
    const f = `raw/${m}/${c.cid}.json`;
    if (!fs.existsSync(f)) continue;
    // Reads saved before parseJson learned LaTeX hold \\rightarrow as a carriage return + "ightarrow" (\\times as a tab…):
    // a control character directly before a letter is put back as the LaTeX command it was.
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'), (k, v) => typeof v === 'string' ? v.replace(/[\r\t\b\f](?=[a-z])/g, c => '\\' + ({ '\r': 'r', '\t': 't', '\b': 'b', '\f': 'f' })[c]) : v);
    const a = assemble(c, raw);
    fs.mkdirSync(`answers/${m}`, { recursive: true });
    fs.writeFileSync(`answers/${m}/${c.cid}.json`, JSON.stringify(a, null, 1));
    per[m] = a;
    const s = summary[m] ||= { copies: 0, answers: 0, ok: 0, uncertain: 0, empty: 0, gap: 0, words: 0, illegible: 0, figs: 0 };
    s.copies++;
    for (const x of a.answers) { s.answers++; s[x.link]++; s.words += x.words; s.illegible += x.illegible; s.figs += x.figs.length; }
  }
  if (!Object.keys(per).length) continue;
  // Review bundle: both models' answers for this copy plus the per-page view, so the page can show them side by side.
  const pagesRead = [...new Set(Object.values(per).flatMap(a => a.answers.flatMap(x => x.pages)))].sort((a, b) => a - b);
  fs.writeFileSync(`out/r/${c.cid}.json`, JSON.stringify({ cid: c.cid, url: c.url, topper: c.topper, air: c.air, year: c.year, paper: c.paper, source: c.source,
    pages: pagesRead, models: per }));
  index.push({ cid: c.cid, topper: c.topper, air: c.air, paper: c.paper, source: c.source, pages: pagesRead,
    answers: Math.max(...Object.values(per).map(a => a.answers.length)), done: Object.keys(per) });
}
// Figure totals from the raw records, not from out/: out/ holds only what this run cropped, while R2 holds every run's.
const figKeys = new Map();
for (const m of models) for (const f of fs.readdirSync(`raw/${m}`)) {
  const raw = JSON.parse(fs.readFileSync(`raw/${m}/${f}`, 'utf8'));
  for (const rec of Object.values(raw.pages)) for (const fg of rec.out?.figs || []) if (fg.file?.key) figKeys.set(fg.file.key, fg.file.bytes);
}
const figN = figKeys.size, figBytes = [...figKeys.values()].reduce((a, b) => a + b, 0);
fs.writeFileSync('out/r/index.json', JSON.stringify({ made: new Date().toISOString(), models: process.env.MOCK ? models : REVIEW, copies: index, summary, figures: { files: figN, bytes: figBytes } }));
fs.writeFileSync('pilot/summary.json', JSON.stringify({ made: new Date().toISOString(), summary, figures: { files: figN, bytes: figBytes } }, null, 1));
console.log(JSON.stringify(summary, null, 1), `\nfigures on disk: ${figN} files, ${(figBytes / 1024).toFixed(0)} KB`);
