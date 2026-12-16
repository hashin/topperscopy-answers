// Gemini API, free tier, paced per model. Limits copied from topperscopy/ocr-pipeline.mjs MODEL_LIMITS (AI Studio, 2026-12-01).
// Quotas are per Google Cloud PROJECT: give this repo a key from a different project than topperscopy's OCR, or the two
// pipelines spend one quota and the question OCR slows down.
export const MODEL_LIMITS = {
  'gemini-3.5-flash-lite': { rpm: 15, tpm: 250e3, rpd: 500 },
  'gemini-3.1-flash-lite': { rpm: 15, tpm: 250e3, rpd: 500 },
  'gemma-4-31b-it':        { rpm: 30, tpm: 16e3,  rpd: 14400 },
  'gemma-4-26b-a4b-it':    { rpm: 30, tpm: 16e3,  rpd: 14400 },
};
// Node's fetch gives up waiting for response headers after 300 s ("fetch failed", UND_ERR_HEADERS_TIMEOUT) whatever
// AbortSignal says: 2 Gemma pages hit it on Dec 14. This agent waits as long as TIMEOUT does.
import { Agent } from 'undici';
const slow = new Agent({ headersTimeout: 900000, bodyTimeout: 900000 });
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function pacer(name) {
  const L = MODEL_LIMITS[name] || { rpm: 10, tpm: 250e3, rpd: 500 };
  return { name, L, next: 0, tok: 2500, used: 0, dead: false };
}
const cost = m => process.env.MOCK ? 0 : 1.05 * Math.max(60000 / m.L.rpm, 60000 * m.tok / m.L.tpm);

// 32768 output tokens: Gemma's hidden thinking counts against this limit, and at 8192 it spent all of it on 5 pages
// (finish MAX_TOKENS, empty reply). A page's answer itself is a few hundred tokens; the limit only caps a runaway.
// One request with retries. Returns { text, usage } or { error, perDay }.
// Gemma 4 thinks before it answers and spent a median 107 s a page in the first run (p90 207 s, Dec 14): the old 240 s
// cut-off aborted ~20 % of its pages, and four aborted tries made "gave up after retries". A slow model gets 15 minutes.
const TIMEOUT = name => /gemma/.test(name) ? 900000 : 240000;

// Gemma thinking off (Dec 16): thinking level "minimal" is the Gemini API's off switch for Gemma 4 (Gemma-on-Gemini-API
// docs). With thinking on, 31B took a median 105 s a page and timed out on 50 tries; 26B thought 32k tokens without an
// answer on 75 of 194 pages. read.mjs logs thinkTok per page, so a non-zero count shows the switch did not take.
const config = name => /gemma/.test(name)
  ? { temperature: 0, maxOutputTokens: 8192, thinkingConfig: { thinkingLevel: 'minimal' } }
  : { temperature: 0, maxOutputTokens: 32768 };

export async function ask(m, parts, key, tries = 3) {
  const why = [];
  for (let t = 0; t < tries; t++) {
    const now = Date.now(), at = Math.max(now, m.next); m.next = at + cost(m);
    if (at > now) await sleep(at - now);
    let res;
    try {
      res = await fetch(`${process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com'}/v1beta/models/${m.name}:generateContent?key=${key}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: config(m.name) }),
        signal: AbortSignal.timeout(TIMEOUT(m.name)), dispatcher: slow });
    } catch (e) { why.push(e.name === 'TimeoutError' ? 'timeout' : 'network: ' + String(e.cause?.code || e.message).slice(0, 60)); await sleep(10000); continue; }
    if (res.ok) {
      const j = await res.json().catch(() => ({}));
      const usage = j.usageMetadata || {};
      if (usage.promptTokenCount) m.tok = Math.round(0.7 * m.tok + 0.3 * usage.promptTokenCount);
      m.used++;
      const text = (j?.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
      return { text, usage, finish: j?.candidates?.[0]?.finishReason };
    }
    const body = await res.text();
    if (res.status === 429 && /PerDay|per day/i.test(body)) { m.dead = true; return { error: 'quota (per day)', perDay: true }; }
    why.push('HTTP ' + res.status);
    if (res.status === 429 || res.status >= 500) { await sleep(1000 * Math.min(70, (+(body.match(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/) || [])[1] || 20) + 2)); continue; }
    return { error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
  }
  return { error: 'gave up after retries: ' + why.join(', ') };
}

// Models answer with prose or code fences round the JSON now and then; take the outermost object.
export function parseJson(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  // Flash-Lite drops the key of a bullet list now and then: {"k": "bullets", [ … ] }.
  const body = s.slice(a, b + 1).replace(/("k":\s*"bullets")\s*,\s*\[/g, "$1, \"items\": [");
  try { return JSON.parse(fixLatex(body)); } catch {}
  try { return JSON.parse(body); } catch { return null; }
}

// Models write arrows and symbols as LaTeX inside JSON strings ("$\\hookrightarrow$" with ONE backslash): \h is no JSON escape,
// so the reply did not parse (15 Gemma pages, Dec 14), and \rightarrow, \times, \beta, \frac parse as a control character
// plus letters. Double a backslash that starts a LaTeX command; \n before a letter stays a newline (it is one, far more often).
export function fixLatex(s) {
  return s.replace(/\\(.)([a-zA-Z]*)/g, (all, c, rest) => {
    if (c === "\"" || c === "\\" || c === "/") return all;
    if (c === "u" && /^[0-9a-fA-F]{4}/.test(rest)) return all;
    if (c === "n") return /^(abla|eq|e|ot|i|u|eg|ewline)$/.test(rest) ? "\\" + all : all;
    if ("bfrt".includes(c) && !rest) return all;
    return "\\" + all;
  });
}
