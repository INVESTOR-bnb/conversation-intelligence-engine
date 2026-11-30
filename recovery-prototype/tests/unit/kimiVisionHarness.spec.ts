// The isolated Kimi vision harness (benchmarks/screenshot-extraction/kimi-harness.mjs) against a LOCAL fake of the
// Kimi API: every spending control refuses before a paid request, a capability run sends exactly one request after
// the free checks, and the cost is computed from the reported usage. Plus the merge rules and server-side image
// validation (architect corrections 1-3). No network, no real key, no paid call.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ES module without type declarations
import { assemble, boundaryOverlap } from '../../benchmarks/screenshot-extraction/merge.mjs';
// @ts-expect-error plain ES module without type declarations
import { checkImage } from '../../benchmarks/screenshot-extraction/imageCheck.mjs';
// @ts-expect-error plain ES module without type declarations
import { HARD_CAPS, ledgerPermission } from '../../benchmarks/screenshot-extraction/kimi-harness.mjs';

const DIR = fileURLToPath(new URL('../../benchmarks/screenshot-extraction/', import.meta.url));
const HARNESS = `${DIR}kimi-harness.mjs`;
const KEY = `sk-TESTONLY${'x'.repeat(24)}`;
type Exp = { seq: number; side: string; text: string; time_raw: string | null; date_label: string | null; kind: string; quoted: unknown; flags: string[]; fully_visible: boolean; sources: { position: number }[]; sender_label: string | null };
type Truth = { id: string; screenshot_owner_role: string; chat_type: string; images: { position: number; file: string; sha256: string }[]; expected_messages: Exp[] };
const truth = (id: string): Truth => JSON.parse(readFileSync(`${DIR}scenarios/${id}.json`, 'utf8'));
const allTruths = (JSON.parse(readFileSync(`${DIR}benchmark-set.json`, 'utf8')).scenarios as string[]).map(truth);

/** What a perfect model would answer for one image (side only; roles are assigned by the harness). */
function perfectAnswer(t: Truth, position: number) {
  const words = (s: string) => s.replace(/\s+/g, ' ').trim().split(' ');
  return {
    chat_type: t.chat_type === 'GROUP' ? 'GROUP' : 'ONE_TO_ONE', theme: 'LIGHT', readable: 'YES', notes: [],
    messages: t.expected_messages.filter((m) => m.sources.some((s) => s.position === position)).map((m) => {
      const w = words(m.text); const k = Math.max(1, Math.floor(w.length / 2));
      const text = m.fully_visible === false ? (m.flags.includes('CROPPED_TOP') ? w.slice(-k) : w.slice(0, k)).join(' ') : m.text;
      return { side: m.side, sender_label: m.sender_label, text, time_raw: m.fully_visible === false && m.flags.includes('CROPPED_BOTTOM') ? null : m.time_raw,
        date_label: m.date_label, kind: m.kind, quoted: m.quoted, flags: m.flags, box: null, confidence: 'HIGH' };
    }),
  };
}
const imageIndex = new Map<string, { t: Truth; position: number }>();
for (const t of allTruths) for (const im of t.images) imageIndex.set(createHash('sha256').update(readFileSync(`${DIR}${im.file}`)).digest('hex'), { t, position: im.position });

const fake = { listed: true, estimate: 2000 as number | null, chatStatus: 200, calls: [] as string[], usage: { prompt_tokens: 2100, completion_tokens: 900 } as Record<string, unknown> | null };
/** GitHub run history the guard reads: earlier runs, their jobs (with the harness step) and job logs. */
const gh = { runs: [] as { id: number }[], jobs: new Map<number, unknown[]>(), logs: new Map<number, string | null>(), listStatus: 200, calls: [] as string[] };
const STEP = 'Run the Kimi vision harness (synthetic screenshots only)';
const harnessJob = (id: number, status: string, conclusion: string | null, attempt = 1) => ({ id, run_attempt: attempt, steps: [{ name: STEP, status, conclusion }] });
let server: Server; let URL_ = '';
test.beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
      const send = (s: number, j: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.url?.startsWith('/repos/')) {
        gh.calls.push(req.url);
        if (req.headers.authorization !== 'Bearer ghs_TESTONLY') return send(401, {});
        if (req.url.includes('/actions/workflows/')) return gh.listStatus === 200 ? send(200, { workflow_runs: gh.runs }) : send(gh.listStatus, {});
        const jm = /\/actions\/runs\/(\d+)\/jobs/.exec(req.url); if (jm) return send(200, { jobs: gh.jobs.get(Number(jm[1])) ?? [] });
        const lm = /\/actions\/jobs\/(\d+)\/logs/.exec(req.url);
        if (lm) { const t = gh.logs.get(Number(lm[1])); if (t === null || t === undefined) return send(410, {}); res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(t); }
        return send(404, {});
      }
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'no' });
      fake.calls.push(`${req.method} ${req.url}`);
      if (req.url === '/v1/models') return send(200, { data: fake.listed ? [{ id: 'kimi-k3' }, { id: 'kimi-k2.6' }] : [{ id: 'kimi-k2.6' }] });
      if (req.url === '/v1/tokenizers/estimate-token-count') return fake.estimate === null ? send(400, { error: 'unsupported' }) : send(200, { data: { total_tokens: fake.estimate } });
      if (req.url === '/v1/chat/completions') {
        if (fake.chatStatus !== 200) return send(fake.chatStatus, { error: 'x' });
        const b = JSON.parse(body); const uri: string = b.messages[1].content[0].image_url.url;
        const sha = createHash('sha256').update(Buffer.from(uri.split(',')[1], 'base64')).digest('hex');
        const hit = imageIndex.get(sha)!;
        return send(200, { id: 'r1', model: b.model, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(perfectAnswer(hit.t, hit.position)) } }], usage: fake.usage });
      }
      return send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  URL_ = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(() => new Promise<void>((r) => server.close(() => r())));
test.beforeEach(() => {
  Object.assign(fake, { listed: true, estimate: 2000, chatStatus: 200, calls: [], usage: { prompt_tokens: 2100, completion_tokens: 900 } });
  Object.assign(gh, { runs: [{ id: 900 }, { id: 800 }], jobs: new Map([[900, [harnessJob(9001, 'in_progress', null)]], [800, [{ id: 8001, run_attempt: 1, steps: [{ name: 'Gate', status: 'completed', conclusion: 'success' }] }]]]),
    logs: new Map(), listStatus: 200, calls: [] });
});

function ledger(runs: unknown[] = [], approved = { capability: 0.1, benchmark: 0.9 }, authorizations: Record<string, string> = { capability: 'cap-test-1', benchmark: 'bench-test-1' }) {
  const f = join(mkdtempSync(join(tmpdir(), 'rre-ledger-')), 'l.json'); writeFileSync(f, JSON.stringify({ approved_usd: approved, authorizations, runs })); return f;
}
function run(mode: string, ledgerFile: string, env: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
  // the current run is 900 (its own harness job 9001 is in progress and must not block itself)
  const child = spawn(process.execPath, [HARNESS, mode], { env: { PATH: process.env.PATH ?? '', KIMI_API_KEY: KEY, KIMI_BASE_URL: URL_, RRE_HARNESS_TEST: '1', RRE_LEDGER_FILE: ledgerFile,
    GITHUB_API_URL_TEST: URL_, GITHUB_REPOSITORY: 'INVESTOR-bnb/conversation-intelligence-engine', GITHUB_RUN_ID: '900', GITHUB_RUN_ATTEMPT: '1', GITHUB_TOKEN: 'ghs_TESTONLY', ...env } });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  return new Promise((r) => child.on('exit', (code) => r({ code, out })));
}
const record = (out: string) => JSON.parse(/LEDGER_RECORD (.*)$/m.exec(out)![1]);
const paid = () => fake.calls.filter((c) => c.endsWith('/v1/chat/completions')).length;

test('capability: free checks first (images, model list, estimate), then exactly ONE paid request; cost from usage; key never printed', async () => {
  const r = await run('capability', ledger());
  expect(r.code, r.out).toBe(0);
  expect(fake.calls).toEqual(['GET /v1/models', 'POST /v1/tokenizers/estimate-token-count', 'POST /v1/chat/completions']);
  const rec = record(r.out);
  expect(rec).toMatchObject({ mode: 'capability', model: 'kimi-k3', calls: 1, prompt_tokens: 2100, completion_tokens: 900, result: 'PASS',
    technical_result: 'PASS', accuracy_result: 'PASS', critical_failures: 0, authorization: 'cap-test-1' });
  // the durable marker is written before the paid request, and the full result is preserved for review
  expect(r.out.indexOf('RRE_PAID_REQUEST mode=capability authorization=cap-test-1')).toBeLessThan(r.out.indexOf('call 1:'));
  const json = JSON.parse(r.out.split('RRE_RESULT_JSON_BEGIN\n')[1].split('\nRRE_RESULT_JSON_END')[0]);
  expect(json).toMatchObject({ schema: 'rre-vision-run/2', scoring_policy: 'rre-score-v2', prompt_version: 'rre-extract-v0.2' });
  const sc = JSON.parse(/^RRE_RESULT_SCENARIO (.*)$/m.exec(r.out)![1]); // the complete per-image record, one line per scenario
  expect(sc.images[0]).toMatchObject({ prompt_tokens: 2100, completion_tokens: 900, finish_reason: 'stop' });
  expect(JSON.parse(sc.images[0].raw_answer).messages.length).toBe(5); // the raw model answer, unchanged
  expect(sc.diff.rows.every((x: { exact: boolean }) => x.exact)).toBe(true);
  expect(sc.transcript.messages[0].speaker).toBe('PROSPECT');
  expect(sc.transcript.verification_required).toBe(true);
  expect(r.out).toContain('== TECHNICAL CAPABILITY'); expect(r.out).toContain('== EXTRACTION ACCURACY');
  expect(rec.actual_usd).toBeCloseTo(2100 * 3e-6 + 900 * 15e-6, 6); // USD 0.0198
  expect(r.out).toContain('S02-dark-pidgin: PASS');
  expect(r.out).not.toContain(KEY);
});

test('spending controls refuse BEFORE any paid request: ledger already used, model not listed, estimate unavailable, worst case over the cap, tampered image', async () => {
  let r = await run('capability', ledger([{ mode: 'capability', date: '2026-11-30', result: 'PASS' }]));
  expect(r.out).toContain('capability has already run'); expect(fake.calls).toEqual([]);

  fake.listed = false; r = await run('capability', ledger());
  expect(r.out).toContain('is not listed'); expect(paid()).toBe(0);

  fake.calls = []; fake.listed = true; fake.estimate = null; r = await run('capability', ledger());
  expect(r.out).toContain('token estimate unavailable'); expect(paid()).toBe(0);

  fake.calls = []; fake.estimate = 30_000; // 30k × 3/M + 4000 × 15/M = 0.15 > 0.10
  r = await run('capability', ledger());
  expect(r.out).toContain('stopped before sending'); expect(paid()).toBe(0);
  expect(record(r.out).result).toBe('FAIL');

  fake.calls = []; fake.estimate = 2000; // a ledger asking for more than the hard cap is clamped to it
  expect(ledgerPermission({ approved_usd: { capability: 5 }, authorizations: { capability: 'cap-x-1' }, runs: [] }, 'capability')).toEqual({ ok: true, cap: HARD_CAPS.capability, authorization: 'cap-x-1' });
  expect(ledgerPermission({ approved_usd: { capability: 0.1 }, runs: [] }, 'capability')).toMatchObject({ ok: false, reason: 'no authorisation id for capability in the ledger' });
  expect(ledgerPermission({ approved_usd: { benchmark: 0.9 }, runs: [] }, 'benchmark')).toMatchObject({ ok: false });
});

test('untrusted usage counts the full worst case and stops; an HTTP error stops; never retried', async () => {
  fake.usage = null;
  let r = await run('capability', ledger());
  expect(paid()).toBe(1);
  expect(r.out).toContain('untrusted usage');
  expect(record(r.out).actual_usd).toBeCloseTo((Math.ceil(2000 * 1.25) + 256) * 3e-6 + 4000 * 15e-6, 6);
  fake.calls = []; fake.usage = { prompt_tokens: 1, completion_tokens: 1 }; fake.chatStatus = 429;
  r = await run('capability', ledger());
  expect(paid()).toBe(1); expect(r.out).toContain('HTTP 429'); expect(record(r.out).result).toBe('FAIL');
});

test('benchmark: only after a recorded capability PASS; all 13 images within USD 0.90; stops at the cap', async () => {
  let r = await run('benchmark', ledger());
  expect(r.out).toContain('needs a recorded capability PASS'); expect(fake.calls).toEqual([]);
  const okLedger = () => ledger([{ mode: 'capability', date: '2026-11-30', result: 'PASS' }]);
  r = await run('benchmark', okLedger());
  expect(r.code, r.out).toBe(0);
  expect(paid()).toBe(13); // every image is evaluated when no safeguard stops the run
  expect(record(r.out)).toMatchObject({ calls: 13, result: 'PASS', critical_failures: 0, scoring_policy: 'rre-score-v2', scenarios_scored: 12, authorization: 'bench-test-1' });
  expect(r.out).toContain('PASS  frozen inputs: prompt rre-extract-v0.2, scoring rre-score-v2, 13 images');
  expect(r.out.match(/^RRE_RESULT_SCENARIO /gm)).toHaveLength(12);
  // each call costs USD 0.072 (9,000 × 3/M + 3,000 × 15/M); the worst case checked before each is 0.0795 (estimate + margin):
  // after 11 calls (0.792) the 12th would risk 0.8715 (fits); after 12 (0.864) the 13th would risk 0.9435 > 0.90: refused
  fake.calls = []; fake.estimate = 9000; fake.usage = { prompt_tokens: 9000, completion_tokens: 3000 };
  r = await run('benchmark', okLedger());
  expect(paid()).toBe(12);
  expect(r.out).toContain('stopped before sending');
  expect(record(r.out).actual_usd).toBeCloseTo(12 * 0.072, 6);
  expect(record(r.out).actual_usd).toBeLessThanOrEqual(0.9);
});

test('merge: a proven 2-message boundary overlap is merged once; identical messages are never removed on text and time alone', () => {
  const o = truth('S05-overlap');
  const imgs = o.images.map((im) => ({ position: im.position, sha256: im.sha256, owner_role: 'SELLER', extraction: perfectAnswer(o, im.position) }));
  const t = assemble(imgs);
  expect(t.messages).toHaveLength(8);
  expect(t.messages.filter((m: { flags: string[] }) => m.flags.includes('DUPLICATE_OVERLAP'))).toHaveLength(2);
  const msg = (text: string) => ({ side: 'LEFT', sender_label: null, text, time_raw: '10:00', date_label: null, kind: 'TEXT', quoted: null, flags: [], box: null, confidence: 'HIGH' });
  const a = { chat_type: 'ONE_TO_ONE', theme: 'LIGHT', readable: 'YES', notes: [], messages: [msg('Hi'), msg('Ok')] };
  const b = { ...a, messages: [msg('Ok'), msg('Price?')] }; // only ONE matching message at the boundary
  expect(boundaryOverlap(a.messages, b.messages)).toBe(0);
  const t2 = assemble([{ position: 1, sha256: 'a'.repeat(64), owner_role: 'SELLER', extraction: a }, { position: 2, sha256: 'b'.repeat(64), owner_role: 'SELLER', extraction: b }]);
  expect(t2.messages.map((m: { text: string }) => m.text)).toEqual(['Hi', 'Ok', 'Ok', 'Price?']);
  expect(t2.messages.filter((m: { flags: string[] }) => m.flags.includes('POSSIBLE_DUPLICATE'))).toHaveLength(2);
});

test('ownership: per image; mixed or unknown ownership makes every speaker UNCLEAR; group senders are OTHER', () => {
  const s = truth('S01-light-basic'); const ans = perfectAnswer(s, 1);
  expect(assemble([{ position: 1, sha256: s.images[0].sha256, owner_role: 'SELLER', extraction: ans }]).messages.map((m: { speaker: string }) => m.speaker))
    .toEqual(['PROSPECT', 'SELLER', 'PROSPECT', 'PROSPECT']);
  expect(assemble([{ position: 1, sha256: s.images[0].sha256, owner_role: 'PROSPECT', extraction: ans }]).messages[1].speaker).toBe('PROSPECT');
  const mixed = assemble([{ position: 1, sha256: 'a'.repeat(64), owner_role: 'SELLER', extraction: ans }, { position: 2, sha256: 'b'.repeat(64), owner_role: 'PROSPECT', extraction: ans }]);
  expect(mixed.screenshot_owner_role).toBe('UNKNOWN');
  expect(mixed.messages.every((m: { speaker: string }) => m.speaker === 'UNCLEAR')).toBe(true);
  expect(mixed.notes.join(' ')).toContain('mixed ownership is not supported');
  const g = truth('S08-group');
  expect(assemble([{ position: 1, sha256: g.images[0].sha256, owner_role: 'SELLER', extraction: perfectAnswer(g, 1) }]).messages.map((m: { speaker: string }) => m.speaker))
    .toEqual(['OTHER', 'SELLER', 'OTHER', 'OTHER']);
});

test('server-side image validation: real PNG/JPEG pass; hash mismatch, trailing data, truncation, non-image and oversize are refused', () => {
  const png = readFileSync(`${DIR}images/S01-light-basic-1.png`); const jpg = readFileSync(`${DIR}images/S10-lowquality-1.jpg`);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  expect(checkImage(png, sha(png))).toMatchObject({ ok: true, type: 'png', width: 1082, height: 2402 });
  expect(checkImage(jpg, sha(jpg))).toMatchObject({ ok: true, type: 'jpeg' });
  expect(checkImage(png, 'f'.repeat(64)).reason).toContain('hash does not match');
  const trailing = Buffer.concat([png, Buffer.from('<script>alert(1)</script>')]);
  expect(checkImage(trailing, sha(trailing)).reason).toContain('after the PNG end marker');
  const cut = png.subarray(0, png.length - 100);
  expect(checkImage(cut, sha(cut)).ok).toBe(false);
  const txt = Buffer.from('GIF89a this is not allowed');
  expect(checkImage(txt, sha(txt)).reason).toContain('not a PNG or JPEG');
  const big = Buffer.from(png); big.writeUInt32BE(5000, 16); // IHDR width 5000 (CRC is not trusted either way)
  expect(checkImage(big, sha(big)).reason).toContain('too large in pixels');
});

test('one-time guard (durable, from GitHub run history): refuses before ANY Kimi request on reuse, re-run, concurrency, unreadable logs or API failure', async () => {
  const L = () => ledger();
  // an earlier run already used this authorisation (even if it crashed afterwards: the marker is in its log)
  gh.runs.push({ id: 700 }); gh.jobs.set(700, [harnessJob(7001, 'completed', 'failure')]);
  gh.logs.set(7001, 'PASS  1 image(s) validated\nRRE_PAID_REQUEST mode=capability authorization=cap-test-1 image=x\n');
  let r = await run('capability', L());
  expect(r.out).toContain('authorisation cap-test-1 was already used in run 700'); expect(fake.calls).toEqual([]);
  // a different, earlier authorisation does not block a new one
  gh.logs.set(7001, 'RRE_PAID_REQUEST mode=capability authorization=cap-old-0 image=x\n');
  r = await run('capability', L()); expect(r.code, r.out).toBe(0); expect(paid()).toBe(1);
  // the harness still running in another run (concurrent dispatch)
  fake.calls = []; gh.jobs.set(700, [harnessJob(7001, 'in_progress', null)]);
  r = await run('capability', L()); expect(r.out).toContain('concurrent dispatch'); expect(fake.calls).toEqual([]);
  // an earlier harness run whose log cannot be read counts as used (fail closed)
  gh.jobs.set(700, [harnessJob(7001, 'completed', 'cancelled')]); gh.logs.set(7001, null);
  r = await run('capability', L()); expect(r.out).toContain('cannot be read'); expect(fake.calls).toEqual([]);
  // a re-run attempt never sends (attempt 1 may already have paid)
  gh.logs.set(7001, 'nothing paid here\n');
  r = await run('capability', L(), { GITHUB_RUN_ATTEMPT: '2' }); expect(r.out).toContain('re-run attempt 2'); expect(fake.calls).toEqual([]);
  // an earlier ATTEMPT of the current run that used it (job of run 900, attempt 1, seen from attempt 1 is itself; from a
  // rerun the attempt check already refuses) — and a skipped harness step is ignored
  gh.jobs.set(700, [harnessJob(7001, 'completed', 'skipped')]);
  r = await run('capability', L()); expect(r.code, r.out).toBe(0);
  // GitHub API unavailable: refuse
  fake.calls = []; gh.listStatus = 503;
  r = await run('capability', L()); expect(r.out).toContain('could not list workflow runs (HTTP 503)'); expect(fake.calls).toEqual([]);
  // no token in the run context: refuse
  gh.listStatus = 200;
  r = await run('capability', L(), { GITHUB_TOKEN: '' }); expect(r.out).toContain('token missing'); expect(fake.calls).toEqual([]);
});
