// The isolated Kimi vision harness (benchmarks/screenshot-extraction/kimi-harness.mjs) against a LOCAL fake of the
// Kimi API: every spending control refuses before a paid request, a capability run sends exactly one request after
// the free checks, and the cost is computed from the reported usage. Plus the merge rules and server-side image
// validation (architect corrections 1-3). No network, no real key, no paid call.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ES module without type declarations
import { assemble, boundaryOverlap } from '../../benchmarks/screenshot-extraction/merge.mjs';
// @ts-expect-error plain ES module without type declarations
import { checkImage } from '../../benchmarks/screenshot-extraction/imageCheck.mjs';
// @ts-expect-error plain ES module without type declarations
import { HARD_CAPS, largestStage, ledgerPermission, pacingMs } from '../../benchmarks/screenshot-extraction/kimi-harness.mjs';
// @ts-expect-error plain ES module without type declarations
import { parseCheckpoints } from '../../benchmarks/screenshot-extraction/checkpoint.mjs';
// @ts-expect-error plain ES module without type declarations
import { scoreCheckpoints } from '../../benchmarks/screenshot-extraction/score-offline.mjs';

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

const fake = { listed: true, estimate: 2000 as number | null, calls: [] as { url: string; at: number; vt: number }[], chatN: 0, rpm: 3,
  failAt: 0, failStatus: 429, usageMissingAt: 0, malformedAt: 0, delayAt: 0, delayMs: 0, usage: { prompt_tokens: 2100, completion_tokens: 900 } as Record<string, unknown> };
const gh = { runs: [] as { id: number }[], jobs: new Map<number, unknown[]>(), logs: new Map<number, string | null>(), listStatus: 200 };
const STEP = 'Run the Kimi vision harness (synthetic screenshots only)';
const harnessJob = (id: number, status: string, conclusion: string | null, attempt = 1) => ({ id, run_attempt: attempt, steps: [{ name: STEP, status, conclusion }] });
let server: Server; let URL_ = '';
test.beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }); req.on('end', async () => {
      const send = (s: number, j: unknown, h: Record<string, string> = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(j)); };
      if (req.url?.startsWith('/repos/')) {
        if (req.headers.authorization !== 'Bearer ghs_TESTONLY') return send(401, {});
        if (req.url.includes('/actions/workflows/')) return gh.listStatus === 200 ? send(200, { workflow_runs: gh.runs }) : send(gh.listStatus, {});
        const jm = /\/actions\/runs\/(\d+)\/jobs/.exec(req.url); if (jm) return send(200, { jobs: gh.jobs.get(Number(jm[1])) ?? [] });
        const lm = /\/actions\/jobs\/(\d+)\/logs/.exec(req.url);
        if (lm) { const t = gh.logs.get(Number(lm[1])); if (t === null || t === undefined) return send(410, {}); res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(t); }
        return send(404, {});
      }
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'no' });
      const vt = Number(req.headers['x-rre-virtual-time'] ?? NaN);
      fake.calls.push({ url: `${req.method} ${req.url}`, at: Date.now(), vt });
      // the account's limit, enforced on the harness's simulated clock: more than fake.rpm requests in any 60 s -> 429
      if (fake.calls.filter((c) => c.vt > vt - 60_000 && c.vt <= vt).length > fake.rpm) return send(429, { error: { type: 'rate_limit_reached_error' } }, { 'retry-after': '20' });
      if (req.url === '/v1/models') return send(200, { data: fake.listed ? [{ id: 'kimi-k3' }] : [{ id: 'kimi-k2.6' }] });
      if (req.url === '/v1/tokenizers/estimate-token-count') return fake.estimate === null ? send(400, { error: { type: 'invalid_request_error' } }) : send(200, { data: { total_tokens: fake.estimate } });
      if (req.url === '/v1/chat/completions') {
        fake.chatN += 1; const n = fake.chatN;
        if (fake.delayAt === n) await new Promise((r) => setTimeout(r, fake.delayMs));
        if (fake.failAt === n) return send(fake.failStatus, { error: { type: 'rate_limit_reached_error', message: 'text sk-should-not-be-logged' } }, { 'retry-after': '30', 'x-request-id': 'req-429-test' });
        const b = JSON.parse(body); const uri: string = b.messages[1].content[0].image_url.url;
        const hit = imageIndex.get(createHash('sha256').update(Buffer.from(uri.split(',')[1], 'base64')).digest('hex'))!;
        const content = fake.malformedAt === n ? 'this is not JSON' : JSON.stringify(perfectAnswer(hit.t, hit.position));
        return send(200, { id: `chatcmpl-${n}`, model: b.model, choices: [{ finish_reason: 'stop', message: { content } }], ...(fake.usageMissingAt === n ? {} : { usage: fake.usage }) });
      }
      return send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  URL_ = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(() => new Promise<void>((r) => server.close(() => r())));
test.beforeEach(() => {
  Object.assign(fake, { listed: true, estimate: 2000, calls: [], chatN: 0, rpm: 3, failAt: 0, failStatus: 429, usageMissingAt: 0, malformedAt: 0, delayAt: 0, delayMs: 0, usage: { prompt_tokens: 2100, completion_tokens: 900 } });
  Object.assign(gh, { runs: [{ id: 900 }], jobs: new Map([[900, [harnessJob(9001, 'in_progress', null)]]]), logs: new Map(), listStatus: 200 });
});

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const ALL = allTruths.flatMap((t) => t.images.map((im) => im.file));
const CAP_RUN = { mode: 'capability', technical_result: 'PASS', actual_usd: 0.022332 };
const WORST = (Math.ceil(2000 * 1.25) + 256) * 3e-6 + 3000 * 15e-6;
const OK_COST = 2100 * 3e-6 + 900 * 15e-6;
function ledger(o: { id?: string; mode?: string; cap?: number; images?: string[] | null; runs?: unknown[]; consumed?: unknown[] } = {}) {
  const f = join(tmp('rre-ledger-'), 'l.json');
  writeFileSync(f, JSON.stringify({ total_budget_usd: 1, active_authorization: { id: o.id ?? 'bench-test-1', mode: o.mode ?? 'benchmark', cap_usd: o.cap ?? 0.9, images: o.images ?? null },
    consumed_authorizations: o.consumed ?? [], runs: o.runs ?? [CAP_RUN] }));
  return f;
}
function limits(o: Record<string, unknown> = {}) {
  const f = join(tmp('rre-limits-'), 'l.json');
  writeFileSync(f, JSON.stringify({ verified: true, source: 'test', concurrency: 1, requests_per_minute: 3, tokens_per_minute: 500000, tokens_per_day: 1500000, min_interval_ms: 25000, safety_factor: 1.25, ...o })); return f;
}
type Run = { code: number | null; out: string; cpFile: string };
function run(mode: string, opts: { ledger: string; limits?: string; prevDir?: string; env?: Record<string, string>; onLine?: (l: string, kill: () => void) => void }): Promise<Run> {
  const cpFile = join(tmp('rre-cp-'), 'cp.jsonl');
  const child = spawn(process.execPath, [HARNESS, mode], { env: { PATH: process.env.PATH ?? '', KIMI_API_KEY: KEY, KIMI_BASE_URL: URL_, RRE_HARNESS_TEST: '1',
    RRE_LEDGER_FILE: opts.ledger, RRE_LIMITS_FILE: opts.limits ?? limits(), RRE_CHECKPOINT_DIR: opts.prevDir ?? tmp('rre-prev-'), RRE_CHECKPOINT_FILE: cpFile,
    GITHUB_API_URL_TEST: URL_, GITHUB_REPOSITORY: 'INVESTOR-bnb/conversation-intelligence-engine', GITHUB_RUN_ID: '900', GITHUB_RUN_ATTEMPT: '1', GITHUB_TOKEN: 'ghs_TESTONLY',
    RRE_TEST_VIRTUAL_CLOCK: '1', ...(opts.env ?? {}) } });
  let out = ''; let buf = '';
  child.stdout.on('data', (d) => { out += d; buf += d; const lines = buf.split('\n'); buf = lines.pop() ?? ''; for (const l of lines) opts.onLine?.(l, () => child.kill('SIGTERM')); });
  child.stderr.on('data', (d) => { out += d; });
  return new Promise((r) => child.on('exit', (code) => r({ code, out, cpFile })));
}
const record = (out: string) => JSON.parse(/LEDGER_RECORD (.*)$/m.exec(out)![1]);
const paid = () => fake.calls.filter((c) => c.url.endsWith('/v1/chat/completions')).length;
const fileRecords = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('capability: free checks, then ONE paid request; its checkpoint is in the log and the artifact file; accuracy scored; key never printed', async () => {
  const r = await run('capability', { ledger: ledger({ id: 'cap-test-1', mode: 'capability', cap: 0.1, runs: [] }) });
  expect(r.code, r.out).toBe(0);
  expect(paid()).toBe(1);
  const cps = fileRecords(r.cpFile);
  expect(cps).toHaveLength(1);
  expect(cps[0]).toMatchObject({ status: 'OK', image: 'images/S02-dark-pidgin-1.png', prompt_tokens: 2100, completion_tokens: 900, request_id: 'chatcmpl-1' });
  expect(r.out).toContain(`RRE_CHECKPOINT ${JSON.stringify(cps[0])}`);
  expect(record(r.out)).toMatchObject({ technical_result: 'PASS', accuracy_result: 'PASS', calls: 1, successful: 1, authorization: 'cap-test-1' });
  expect(record(r.out).actual_usd).toBeCloseTo(OK_COST, 6);
  expect(r.out).not.toContain(KEY);
});

test('HTTP 429 after ten successes: all ten answers persisted before the failure, safe error details, partial accuracy INCOMPLETE; recovered offline and the nine completed scenarios scored', async () => {
  fake.failAt = 11;
  const r = await run('benchmark', { ledger: ledger() });
  expect(paid()).toBe(11);
  const cps = fileRecords(r.cpFile);
  expect(cps.filter((c) => c.status === 'OK')).toHaveLength(10);
  expect(cps.find((c) => c.status === 'ERROR')).toMatchObject({ image: 'images/S10-lowquality-1.jpg', error: { http: 429, type: 'rate_limit_reached_error', retry_after: 30 }, request_id: 'req-429-test' });
  expect(r.out).not.toContain('sk-should-not-be-logged');
  const lines = r.out.split('\n');
  const ok = lines.filter((l) => l.startsWith('RRE_CHECKPOINT ') && l.includes('"status":"OK"'));
  const markers = lines.filter((l) => l.startsWith('RRE_PAID_REQUEST'));
  for (let i = 0; i < 10; i++) expect(lines.indexOf(ok[i])).toBeLessThan(lines.indexOf(markers[i + 1])); // persisted before the next request
  const rec = record(r.out);
  expect(rec).toMatchObject({ technical_result: 'FAIL', accuracy_result: 'INCOMPLETE', successful: 10, calls: 11, scenarios_scored: 9, scenarios_missing: 3, critical_failures: 0 });
  expect(rec.actual_usd).toBeCloseTo(10 * OK_COST + WORST, 6);
  // offline, from the LOG alone (as if the artifact were lost)
  // @ts-expect-error plain ES module without type declarations
  const { recover } = await import('../../benchmarks/screenshot-extraction/recover.mjs');
  // @ts-expect-error plain ES module without type declarations
  const { scoreCheckpoints } = await import('../../benchmarks/screenshot-extraction/score-offline.mjs');
  // @ts-expect-error plain ES module without type declarations
  const { parseCheckpoints } = await import('../../benchmarks/screenshot-extraction/checkpoint.mjs');
  const dir = tmp('rre-recovered-');
  expect(recover([r.out], { outDir: dir }).kept).toBe(11);
  const recs = readdirSync(dir).flatMap((f: string) => parseCheckpoints(readFileSync(join(dir, f), 'utf8')));
  const acc = scoreCheckpoints(recs);
  expect(acc).toMatchObject({ accuracy_result: 'INCOMPLETE', scenarios_scored: 9, scenarios_missing: 3, critical_failures: 0 });
  expect(acc.results.filter((x: { status: string }) => x.status === 'PASS').map((x: { scenario: string }) => x.scenario)).toEqual(allTruths.slice(0, 9).map((t) => t.id));
  // and from the artifact file alone
  expect(scoreCheckpoints(parseCheckpoints(readFileSync(r.cpFile, 'utf8'))).scenarios_scored).toBe(9);
});

test('continuation: only the unfinished images are requested; preserved answers are never requested again; all 12 scenarios scored', async () => {
  fake.failAt = 11;
  const first = await run('benchmark', { ledger: ledger() });
  // @ts-expect-error plain ES module without type declarations
  const { recover } = await import('../../benchmarks/screenshot-extraction/recover.mjs');
  const dir = tmp('rre-prev-'); recover([first.out], { outDir: dir });
  Object.assign(fake, { calls: [], chatN: 0, failAt: 0 });
  gh.runs.push({ id: 800 }); gh.jobs.set(800, [harnessJob(8001, 'completed', 'failure')]); gh.logs.set(8001, first.out);
  const rest = ['images/S10-lowquality-1.jpg', 'images/S11-naira-dates-1.png', 'images/S12-edited-forwarded-1.png'];
  const r = await run('benchmark', { ledger: ledger({ id: 'bench-cont-1', images: rest, runs: [CAP_RUN, { mode: 'benchmark', actual_usd: record(first.out).actual_usd }] }), prevDir: dir });
  expect(r.code, r.out).toBe(0);
  expect(paid()).toBe(3);
  expect(fileRecords(r.cpFile).map((c) => c.image)).toEqual(rest);
  expect(record(r.out)).toMatchObject({ technical_result: 'PASS', accuracy_result: 'PASS', scenarios_scored: 12, critical_failures: 0 });
  Object.assign(fake, { calls: [], chatN: 0 });
  const r2 = await run('benchmark', { ledger: ledger({ id: 'bench-cont-2', images: ['images/S01-light-basic-1.png'] }), prevDir: dir });
  expect(r2.out).toContain('already preserved with identical inputs; not requested again');
  expect(paid()).toBe(0);
});

test('fingerprints are validated before combining: a preserved answer from different inputs is reported and never merged', async () => {
  const dir = tmp('rre-prev-');
  writeFileSync(join(dir, 'old.jsonl'), JSON.stringify({ schema: 'rre-vision-checkpoint/1', status: 'OK', image: 'images/S01-light-basic-1.png', image_sha256: 'x'.repeat(64),
    inputs_fingerprint: 'f'.repeat(64), raw_answer: '{}', run_id: '1', authorization: 'old' }) + '\n');
  fake.estimate = null; // stop before any paid request
  const r = await run('benchmark', { ledger: ledger(), prevDir: dir });
  expect(r.out).toContain('NOTE  preserved answer for images/S01-light-basic-1.png not used: inputs fingerprint differs');
  expect(record(r.out).images_reused).toEqual([]);
  expect(paid()).toBe(0);
});

test('malformed answer: kept as a checkpoint, the run continues, the scenario is unscored and accuracy is FAIL (never PASS)', async () => {
  fake.malformedAt = 2;
  const r = await run('benchmark', { ledger: ledger() });
  expect(paid()).toBe(13);
  expect(fileRecords(r.cpFile).find((c) => c.image === 'images/S02-dark-pidgin-1.png')).toMatchObject({ status: 'OK', raw_answer: 'this is not JSON' });
  expect(record(r.out)).toMatchObject({ technical_result: 'PASS', accuracy_result: 'FAIL', scenarios_scored: 11 });
  expect(r.out).toContain('S02-dark-pidgin: UNSCORED_INVALID_ANSWER');
});

test('missing usage and timeout: ERROR checkpoint, charged at the worst case, run stopped, no retry; earlier answers kept', async () => {
  fake.usageMissingAt = 3;
  let r = await run('benchmark', { ledger: ledger() });
  expect(paid()).toBe(3);
  expect(fileRecords(r.cpFile).map((c) => c.status)).toEqual(['OK', 'OK', 'ERROR']);
  expect(fileRecords(r.cpFile)[2].error.kind).toBe('UNTRUSTED_USAGE');
  expect(record(r.out).worst_case_charged_usd).toBeCloseTo(WORST, 6);
  Object.assign(fake, { calls: [], chatN: 0, usageMissingAt: 0, delayAt: 2, delayMs: 800 });
  r = await run('benchmark', { ledger: ledger(), env: { RRE_TEST_TIMEOUT_MS: '200' } });
  expect(paid()).toBe(2);
  expect(fileRecords(r.cpFile).map((c) => [c.status, c.error?.kind ?? null])).toEqual([['OK', null], ['ERROR', 'TIMEOUT']]);
  expect(record(r.out).accuracy_result).toBe('INCOMPLETE');
});

test('interrupted run (SIGTERM, as on cancel or timeout): completed answers are already persisted; the record charges the in-flight request at its worst case', async () => {
  fake.delayAt = 3; fake.delayMs = 3000;
  let seen = 0;
  const r = await run('benchmark', { ledger: ledger(), onLine: (l, kill) => { if (l.startsWith('RRE_CHECKPOINT ')) { seen++; if (seen === 2) setTimeout(kill, 300); } } });
  expect(r.code).toBe(143);
  expect(fileRecords(r.cpFile).filter((c) => c.status === 'OK')).toHaveLength(2);
  const rec = record(r.out);
  expect(rec.stop).toBe('interrupted by SIGTERM');
  expect(rec.images_failed).toEqual([{ image: 'images/S03-quoted-reply-1.png', error: 'INTERRUPTED' }]);
  expect(rec.worst_case_charged_usd).toBeCloseTo(WORST, 6);
  expect(rec.actual_usd).toBeCloseTo(2 * OK_COST + WORST, 6);
});

test('cumulative budget: remaining = USD 1.00 minus every recorded run; a reservation that does not fit is refused before any paid request, with the stage that fits', async () => {
  const real = JSON.parse(readFileSync(`${DIR}spend-ledger.json`, 'utf8'));
  expect(ledgerPermission({ ...real, active_authorization: { id: 'bench-x-1', mode: 'benchmark', cap_usd: 0.9, images: null } }, 'benchmark'))
    .toEqual({ ok: true, authorization: 'bench-x-1', cap: 0.430084, images: null, committed: 0.569916, remaining: 0.430084 });
  const r = await run('benchmark', { ledger: ledger({ runs: [CAP_RUN, { mode: 'benchmark', actual_usd: 0.85 }] }) }); // remaining 0.127668
  expect(r.out).toMatch(/worst-case reservation USD 0\.\d+ for 13 image\(s\) exceeds the cap USD 0\.1277; staged execution: the first 2 image\(s\) fit/);
  expect(paid()).toBe(0);
  const worst = (e: number) => (Math.ceil(e * 1.25) + 256) * 3e-6 + 3000 * 15e-6;
  const ests = ALL.map((f) => (f.includes('S04') ? 1676 : 4095)); // run-53 estimates
  expect(largestStage(ests.map(worst), 0.704395)).toEqual({ images: 11, worst_usd: 0.663303 });
});

test('rate limiter in the harness (simulated clock): every Kimi request, estimates included, ≥ 25 s apart and never more than 3 in 60 s; a full 13-image run meets an RPM-3 account without a 429', async () => {
  const r = await run('benchmark', { ledger: ledger() });
  expect(r.code, r.out).toBe(0);
  expect(fake.calls.filter((c) => c.url.includes('/estimate-token-count'))).toHaveLength(13); // estimates are rate-limited too
  const vts = fake.calls.map((c) => c.vt);
  expect(vts.every((v) => Number.isFinite(v))).toBe(true); // every Kimi request went through the limiter
  for (let i = 1; i < vts.length; i++) expect(vts[i] - vts[i - 1]).toBeGreaterThanOrEqual(25_000);
  expect(record(r.out)).toMatchObject({ technical_result: 'PASS', accuracy_result: 'PASS', kimi_requests: 27, max_kimi_requests_in_60s: 3, interval_ms: 25000 });
  expect(r.out).toContain('rate limiter: 25000 ms between Kimi request starts, one at a time');
});

test('a stricter account (2 per minute) answers 429 during the free estimates: the harness stops before any paid request, with no retry', async () => {
  fake.rpm = 2;
  const r = await run('benchmark', { ledger: ledger() });
  expect(r.out).toMatch(/token estimate unavailable for images\/S0\d[^ ]* \(HTTP 429 rate_limit_reached_error\); no paid request sent/);
  expect(paid()).toBe(0);
  const urls = fake.calls.map((c) => c.url);
  expect(urls.filter((u) => u.includes('estimate')).length).toBe(urls.length - 1); // models + estimates only; the failed one not repeated
  expect(record(r.out)).toMatchObject({ technical_result: 'FAIL', accuracy_result: 'INCOMPLETE', calls: 0 });
});

test('unverified limits, or a concurrency other than 1, refuse before any Kimi request', async () => {
  let r = await run('capability', { ledger: ledger({ id: 'cap-test-1', mode: 'capability', cap: 0.1, runs: [] }), limits: limits({ verified: false }) });
  expect(r.out).toContain('Kimi account limits are not verified or concurrency is not 1'); expect(fake.calls).toEqual([]);
  r = await run('capability', { ledger: ledger({ id: 'cap-test-2', mode: 'capability', cap: 0.1, runs: [] }), limits: limits({ concurrency: 2 }) });
  expect(r.out).toContain('concurrency is not 1'); expect(fake.calls).toEqual([]);
  expect(pacingMs({ verified: true, concurrency: 1, requests_per_minute: 60, tokens_per_minute: 1e9, safety_factor: 1 }, 5000)).toBe(25_000); // never below the floor
});

test('ledger: no active authorisation, a consumed id or a mode mismatch refuses; the cap never exceeds the hard cap', () => {
  expect(ledgerPermission({ total_budget_usd: 1, active_authorization: null, runs: [] }, 'benchmark')).toMatchObject({ ok: false, reason: 'no active authorisation in the ledger' });
  expect(ledgerPermission({ total_budget_usd: 1, active_authorization: { id: 'a-1', mode: 'benchmark', cap_usd: 0.9 }, consumed_authorizations: [{ id: 'a-1' }], runs: [CAP_RUN] }, 'benchmark')).toMatchObject({ ok: false });
  expect(ledgerPermission({ total_budget_usd: 1, active_authorization: { id: 'a-2', mode: 'capability', cap_usd: 5 }, runs: [] }, 'capability')).toMatchObject({ ok: true, cap: HARD_CAPS.capability });
  expect(ledgerPermission({ total_budget_usd: 1, active_authorization: { id: 'a-3', mode: 'capability', cap_usd: 0.1 }, runs: [] }, 'benchmark')).toMatchObject({ ok: false });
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
  const L = () => ledger({ id: 'cap-test-9', mode: 'capability', cap: 0.1, runs: [] });
  gh.runs.push({ id: 700 }); gh.jobs.set(700, [harnessJob(7001, 'completed', 'failure')]);
  gh.logs.set(7001, 'RRE_PAID_REQUEST mode=capability authorization=cap-test-9 image=x\n');
  let r = await run('capability', { ledger: L() });
  expect(r.out).toContain('authorisation cap-test-9 was already used in run 700'); expect(paid()).toBe(0);
  gh.jobs.set(700, [harnessJob(7001, 'in_progress', null)]);
  r = await run('capability', { ledger: L() }); expect(r.out).toContain('concurrent dispatch'); expect(paid()).toBe(0);
  gh.jobs.set(700, [harnessJob(7001, 'completed', 'cancelled')]); gh.logs.set(7001, null);
  r = await run('capability', { ledger: L() }); expect(r.out).toContain('cannot be read'); expect(paid()).toBe(0);
  gh.logs.set(7001, 'nothing paid here\n');
  r = await run('capability', { ledger: L(), env: { GITHUB_RUN_ATTEMPT: '2' } }); expect(r.out).toContain('re-run attempt 2'); expect(paid()).toBe(0);
  gh.listStatus = 503;
  r = await run('capability', { ledger: L() }); expect(r.out).toContain('could not list workflow runs (HTTP 503)'); expect(paid()).toBe(0);
  gh.listStatus = 200;
  r = await run('capability', { ledger: L() }); expect(r.code, r.out).toBe(0); expect(paid()).toBe(1);
});

test('Stage 1 shape (11 images, S01–S10): each scenario scored as soon as its last image is preserved; stage accuracy is reported separately from the full benchmark, which stays INCOMPLETE', async () => {
  const s1 = ALL.filter((f) => !/S1[12]-/.test(f));
  expect(s1).toHaveLength(11);
  const r = await run('benchmark', { ledger: ledger({ id: 'bench-s1-test', cap: 0.7, images: s1 }) });
  expect(r.code, r.out).toBe(0);
  expect(paid()).toBe(11);
  const rec = record(r.out);
  expect(rec).toMatchObject({ technical_result: 'PASS', stage_accuracy: 'PASS', accuracy_result: 'INCOMPLETE', benchmark_complete: false, scenarios_scored: 10, scenarios_missing: 2 });
  expect(rec.stage_scope).toMatchObject({ images_in_scope: 11, scenarios_total: 12 });
  expect(rec.stage_scope.scenarios_in_scope).toHaveLength(10);
  expect(r.out).toContain('this stage: PASS over 10 scenario(s) in scope (11 image(s)) — a PARTIAL result, not the benchmark result');
  // the S01 result is logged immediately, before the request for the next image
  const lines = r.out.split('\n');
  const s01 = lines.findIndex((l) => l.startsWith('RRE_RESULT_SCENARIO ') && l.includes('"scenario":"S01-light-basic"') && l.includes('"immediate":true'));
  const nextMarker = lines.findIndex((l) => l.startsWith('RRE_PAID_REQUEST') && l.includes('S02-dark-pidgin'));
  expect(s01).toBeGreaterThan(-1);
  expect(s01).toBeLessThan(nextMarker);
  // S05 (two images) is scored only after its second image
  const s05 = lines.findIndex((l) => l.startsWith('RRE_RESULT_SCENARIO ') && l.includes('"scenario":"S05-overlap"') && l.includes('"immediate":true'));
  expect(s05).toBeGreaterThan(lines.findIndex((l) => l.startsWith('RRE_PAID_REQUEST') && l.includes('S05-overlap-2')));
});

test('Stage 1 (run 58) and Stage 2 (run 60) are consumed and recorded; only the one-time fixture validation is open (not usable by this harness); USD 0.430084 left of USD 1', () => {
  const real = JSON.parse(readFileSync(`${DIR}spend-ledger.json`, 'utf8'));
  expect(real.consumed_authorizations.map((a: { id: string }) => a.id)).toEqual(['cap-2026-11-30-1', 'bench-2026-11-30-1', 'bench-s1-2026-11-30-1', 'bench-s2-2026-11-30-1']);
  const s1 = real.runs.find((r: { authorization: string }) => r.authorization === 'bench-s1-2026-11-30-1');
  expect(s1).toMatchObject({ run: 'https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46404355164', commit: '8aa5c8c77a1b2815aef8921dda1e905df2905084',
    calls: 11, successful_calls: 11, actual_usd: 0.231234, technical_result: 'PASS', stage_accuracy: 'PASS', accuracy_result: 'INCOMPLETE', critical_failures: 0 });
  const s2 = real.runs.find((r: { authorization: string }) => r.authorization === 'bench-s2-2026-11-30-1');
  expect(s2).toMatchObject({ run: 'https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46409673990', commit: '1518b286164bbef85daaf82ca080608e5a8e76b0',
    calls: 2, successful_calls: 2, actual_usd: 0.043077, technical_result: 'PASS', accuracy_result: 'PASS', benchmark_complete: true, scenarios_scored: 12, critical_failures: 0 });
  // the only active authorisation is the one-time fixture validation (validation/real-android-v1); the benchmark and
  // capability modes of this harness cannot use it
  expect(real.active_authorization).toMatchObject({ id: 'val-fixtures-2026-11-30-1', mode: 'validation', cap_usd: 0.4 });
  expect(ledgerPermission(real, 'benchmark')).toMatchObject({ ok: false, reason: 'the active authorisation is for validation, not benchmark', committed: 0.569916, remaining: 0.430084 });
  expect(ledgerPermission(real, 'capability')).toMatchObject({ ok: false });
});

const REAL_CP = `${DIR}results/checkpoints`;
const stage1Only = () => { const d = tmp('rre-s1-'); writeFileSync(join(d, 's1.jsonl'), readFileSync(`${REAL_CP}/bench-s1-2026-11-30-1-run46404355164.jsonl`)); return d; };
test('the preserved answers reproduce both CI scores offline: run 58 alone = 10/10 PASS, INCOMPLETE; all 13 answers = full benchmark PASS 12/12', () => {
  const s1 = parseCheckpoints(readFileSync(`${REAL_CP}/bench-s1-2026-11-30-1-run46404355164.jsonl`, 'utf8'));
  const s2 = parseCheckpoints(readFileSync(`${REAL_CP}/bench-s2-2026-11-30-1-run46409673990.jsonl`, 'utf8'));
  expect(s1).toHaveLength(11); expect(s2).toHaveLength(2);
  expect([...s1, ...s2].every((r: { status: string }) => r.status === 'OK')).toBe(true);
  const r1 = scoreCheckpoints(s1);
  expect(r1).toMatchObject({ accuracy_result: 'INCOMPLETE', scenarios_scored: 10, scenarios_missing: 2, critical_failures: 0, fidelity_errors: 1, messages_requiring_review: 5, rejected_records: [] });
  const all = scoreCheckpoints([...s1, ...s2]);
  expect(all).toMatchObject({ accuracy_result: 'PASS', scenarios_scored: 12, scenarios_missing: 0, scenarios_invalid: 0, critical_failures: 0, fidelity_errors: 1, messages_requiring_review: 5, rejected_records: [] });
  expect(all.results.every((x: { status: string }) => x.status === 'PASS')).toBe(true);
});

test('Stage 2 shape with the REAL preserved Stage 1 answers: only S11 and S12 are requested; the full benchmark is scored over all 12 scenarios', async () => {
  const r = await run('benchmark', { ledger: ledger({ id: 'bench-s2-test', cap: 0.15, images: ['images/S11-naira-dates-1.png', 'images/S12-edited-forwarded-1.png'] }), prevDir: stage1Only() });
  expect(r.code, r.out).toBe(0);
  expect(paid()).toBe(2);
  const rec = record(r.out);
  expect(rec.images_completed).toEqual(['images/S11-naira-dates-1.png', 'images/S12-edited-forwarded-1.png']);
  expect(rec).toMatchObject({ technical_result: 'PASS', accuracy_result: 'PASS', benchmark_complete: true, scenarios_scored: 12, scenarios_missing: 0, critical_failures: 0 });
  for (const f of ALL.filter((x) => !/S1[12]-/.test(x))) expect(r.out).not.toContain(`image=${f}`); // no Stage 1 image is requested again
});
