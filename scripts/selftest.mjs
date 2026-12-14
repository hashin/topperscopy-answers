// End-to-end test with no API key and no R2: a local mock of the Gemini API answers every page with a fixed transcript
// (one answer starting per question on the page, one figure), then read → assemble → publish --dry run on the first copy.
//   node scripts/selftest.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

let calls = 0;
const srv = http.createServer((req, res) => {
  let body = ''; req.on('data', d => body += d); req.on('end', () => {
    calls++;
    const prompt = JSON.parse(body).contents[0].parts[0].text;
    const nq = (prompt.match(/^\s{2}\d+\. /gm) || []).length;
    const segs = [{ starts: false, qno: null, blocks: [{ k: 'para', text: 'continuation of the __previous__ answer [illegible] text' }] }];
    for (let i = 0; i < nq; i++) segs.push({ starts: true, qno: String(i + 1), role_first: 'intro', blocks: [
      { k: 'para', text: 'Intro line for this answer.' }, { k: 'heading', text: 'Dimensions' },
      { k: 'bullets', items: ['first point', 'second [?point]'] }, { k: 'figure', fig: 0 }] });
    const out = { kind: 'answer', segments: segs, figs: [{ box: [300, 150, 600, 850], kind: 'flowchart', caption: 'mock figure', labels: ['a', 'b'], mermaid: 'graph TD; A-->B' }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '```json\n' + JSON.stringify(out) + '\n```' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1800, candidatesTokenCount: 600 } }));
  });
}).listen(0);
const port = srv.address().port;
const env = { ...process.env, GEMINI_API_KEY: 'mock', GEMINI_API_BASE: `http://127.0.0.1:${port}` };
// Async on purpose: a synchronous child would block this process, and with it the mock server the child is calling.
const run = args => new Promise((ok, no) => { const c = spawn('node', args, { env, stdio: 'inherit' }); c.on('close', k => k ? no(new Error(args.join(' ') + ' exited ' + k)) : ok()); });
// The mock answers instantly; lift the pacing so the test is quick.
env.MOCK = '1';
try {
  await run(['scripts/read.mjs', '--copies', '1', '--minutes', '10', '--models', 'mock-a,mock-b', '--par', '8']);
  await run(['scripts/assemble.mjs']);
  await run(['scripts/publish.mjs', '--dry']);
  const ix = JSON.parse(fs.readFileSync('out/r/index.json', 'utf8'));
  const c = JSON.parse(fs.readFileSync(`out/r/${ix.copies[0].cid}.json`, 'utf8'));
  const a = c.models['mock-a'].answers;
  const fail = [];
  if (calls < 2) fail.push('no API calls');
  if (!a.length || a.some(x => !x.blocks.length)) fail.push('an answer has no text');
  if (a.filter(x => x.link === 'ok').length !== a.length) fail.push(`links: ${a.map(x => x.link).join(',')}`);
  if (!a[0].figs[0]?.file) fail.push('figure not cropped');
  console.log(fail.length ? 'SELFTEST FAILED: ' + fail.join('; ') : `SELFTEST OK: ${calls} calls, ${a.length} answers linked, figure ${a[0].figs[0].file}`);
  process.exitCode = fail.length ? 1 : 0;
} finally { srv.close(); }
