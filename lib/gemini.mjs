// Gemini API, free tier, paced per model. Limits copied from topperscopy/ocr-pipeline.mjs MODEL_LIMITS (AI Studio, 2026-12-01).
// Quotas are per Google Cloud PROJECT: give this repo a key from a different project than topperscopy's OCR, or the two
// pipelines spend one quota and the question OCR slows down.
export const MODEL_LIMITS = {
  'gemini-3.5-flash-lite': { rpm: 15, tpm: 250e3, rpd: 500 },
  'gemini-3.1-flash-lite': { rpm: 15, tpm: 250e3, rpd: 500 },
  'gemma-4-31b-it':        { rpm: 30, tpm: 16e3,  rpd: 14400 },
  'gemma-4-26b-a4b-it':    { rpm: 30, tpm: 16e3,  rpd: 14400 },
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function pacer(name) {
  const L = MODEL_LIMITS[name] || { rpm: 10, tpm: 250e3, rpd: 500 };
  return { name, L, next: 0, tok: 2500, used: 0, dead: false };
}
const cost = m => process.env.MOCK ? 0 : 1.05 * Math.max(60000 / m.L.rpm, 60000 * m.tok / m.L.tpm);

// One request with retries. Returns { text, usage } or { error, perDay }.
export async function ask(m, parts, key, tries = 4) {
  for (let t = 0; t < tries; t++) {
    const now = Date.now(), at = Math.max(now, m.next); m.next = at + cost(m);
    if (at > now) await sleep(at - now);
    let res;
    try {
      res = await fetch(`${process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com'}/v1beta/models/${m.name}:generateContent?key=${key}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, maxOutputTokens: 8192 } }),
        signal: AbortSignal.timeout(240000) });
    } catch (e) { await sleep(10000); continue; }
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
    if (res.status === 429 || res.status >= 500) { await sleep(1000 * Math.min(70, (+(body.match(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/) || [])[1] || 20) + 2)); continue; }
    return { error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
  }
  return { error: 'gave up after retries' };
}

// Models answer with prose or code fences round the JSON now and then; take the outermost object.
export function parseJson(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
