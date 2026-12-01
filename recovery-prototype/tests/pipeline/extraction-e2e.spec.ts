// Stage 3A end to end against the REAL local database (fake Supabase HTTP layer, mock Kimi API; no network, no paid
// request): founder requests extraction → extract-screenshots processes one image per call → draft v1 (deterministic
// merge) → the business confirms → analyze-case (fake provider) analyses the confirmed transcript (manifest v3).
// Also: resumability after an interrupted invocation, duplicates, screenshot viewing (cross-tenant, expiry).
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createExtractScreenshotsHandler, createScreenshotViewHandler } from '../../supabase/functions/_shared/extraction/handlers.ts';
import { createAnalyzeCaseHandler } from '../../supabase/functions/_shared/edge/handler.ts';
// @ts-expect-error plain ES module without type declarations
import { parseCheckpoints } from '../../benchmarks/screenshot-extraction/checkpoint.mjs';
import { FakeSupabase, PUBLISHABLE, SECRET } from './fakeSupabase';
import { BIZ_A, CLIENT_A, CLIENT_B, enableTestSpending, FOUNDER, makeRoomForCase, one, sql } from './psqlDb';

const DIR = fileURLToPath(new URL('../../benchmarks/screenshot-extraction/', import.meta.url));
const KIMI_KEY = `sk-TESTONLY${'k'.repeat(24)}`;
const answers = new Map<string, string>(); // image sha256 → preserved benchmark answer
for (const f of readdirSync(`${DIR}results/checkpoints`).filter((x) => x.endsWith('.jsonl'))) {
  for (const r of parseCheckpoints(readFileSync(`${DIR}results/checkpoints/${f}`, 'utf8'))) if (r.status === 'OK') answers.set(r.image_sha256, r.raw_answer);
}
const fake = new FakeSupabase();
let kimi: Server; let KIMI_URL = '';
const kimiCalls: string[] = [];
let kimiFail: number | null = null;
const logs: string[] = [];
let n = 0;

test.beforeAll(async () => {
  sql('select tests.seed() where not exists (select 1 from public.founders)');
  await fake.start();
  kimi = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${KIMI_KEY}`) { res.writeHead(401); return res.end('{}'); }
      kimiCalls.push(req.url ?? '');
      const send = (s: number, j: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.url === '/v1/tokenizers/estimate-token-count') return send(200, { data: { total_tokens: 4095 } });
      if (req.url === '/v1/chat/completions') {
        if (kimiFail) return send(kimiFail, { error: { type: 'rate_limit_reached_error' } });
        const b = JSON.parse(body);
        const sha = createHash('sha256').update(Buffer.from(b.messages[1].content[0].image_url.url.split(',')[1], 'base64')).digest('hex');
        return send(200, { id: `chatcmpl-${kimiCalls.length}`, model: 'kimi-k3', choices: [{ finish_reason: 'stop', message: { content: answers.get(sha) } }],
          usage: { prompt_tokens: 4472, completion_tokens: 450, total_tokens: 4922 } });
      }
      return send(404, {});
    });
  });
  await new Promise<void>((r) => kimi.listen(0, '127.0.0.1', () => r()));
  KIMI_URL = `http://127.0.0.1:${(kimi.address() as { port: number }).port}`;
});
test.afterAll(async () => { await fake.stop(); await new Promise((r) => kimi.close(r)); });
test.beforeEach(() => {
  enableTestSpending(); // also resets the provider capacity (lease, request log)
  sql(`update private.extraction_spend_config set enabled = true, monthly_allowance_usd = 5, per_business_daily_usd = 5 where id = 1;
       delete from public.audit_log where action = 'SCREENSHOTS_VIEWED'`);
  fake.requests = []; fake.clock = () => Date.now(); kimiCalls.length = 0; kimiFail = null; logs.length = 0;
});

const ENV: Record<string, string> = {
  SUPABASE_URL: '', SUPABASE_ANON_KEY: PUBLISHABLE, SUPABASE_SERVICE_ROLE_KEY: SECRET, ALLOW_PAID_PROVIDER: 'staging-only', KIMI_API_KEY: KIMI_KEY,
  ANALYSIS_PROVIDER: 'fake', ALLOW_FAKE_PROVIDER: 'staging-only',
};
const env = (name: string) => (name === 'SUPABASE_URL' ? fake.url : ENV[name]);
let inv = 0;
const extract = createExtractScreenshotsHandlerLazy();
function createExtractScreenshotsHandlerLazy() {
  return (body: unknown, token: string) => createExtractScreenshotsHandler({ env, fetch, log: (l) => logs.push(l), kimiBaseUrl: KIMI_URL, invocationId: () => `t${++inv}-0000` })(
    new Request('http://fn/extract-screenshots', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
}
const view = (caseId: string, token: string) => createScreenshotViewHandler({ env, fetch, log: (l) => logs.push(l) })(
  new Request('http://fn/screenshot-view', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ case_id: caseId }) }));
const analyze = (caseId: string) => createAnalyzeCaseHandler({ env, fetch, log: (l) => logs.push(l) })(
  new Request('http://fn/analyze-case', { method: 'POST', headers: { authorization: `Bearer ${fake.tokenFor(FOUNDER)}`, 'content-type': 'application/json' }, body: JSON.stringify({ case_id: caseId }) }));
const json = async (r: Response) => ({ status: r.status, body: await r.json() as Record<string, unknown> });

/** A submitted screenshot case of client A with the two S05 overlap screenshots (real benchmark images). */
function overlapCase(owner = 'SELLER') {
  n += 1;
  makeRoomForCase();
  const c = one(`select public.client_create_case(gen_random_uuid(), :'ref', 'Synthetic terrace', 'Referral', 'SCREENSHOTS')`, { ref: `EX-${n}` }, { role: 'authenticated', sub: CLIENT_A })!;
  sql(`select public.client_set_screenshot_owner_role(:'c', :'o')`, { c, o: owner }, { role: 'authenticated', sub: CLIENT_A });
  const truth = JSON.parse(readFileSync(`${DIR}scenarios/S05-overlap.json`, 'utf8'));
  for (const im of truth.images) {
    const bytes = new Uint8Array(readFileSync(`${DIR}${im.file}`));
    const path = `${BIZ_A}/${c}/${im.position}-${im.sha256}.png`;
    fake.storage.set(path, bytes);
    sql(`begin; set local session_replication_role = replica;
         insert into storage.objects (bucket_id, name, owner_id, metadata) values ('case-screenshots', :'path', :'u', '{"mimetype": "image/png"}');
         insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by, width, height)
           values (:'c', :'b', :'p', :'path', 'image/png', :'size', :'sha', :'u', 1082, 2402); commit;`,
      { c, b: BIZ_A, p: String(im.position), path, size: String(bytes.length), sha: im.sha256, u: CLIENT_A });
  }
  sql(`update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = :'c'`, { c });
  return c;
}
const request = (c: string, key = crypto.randomUUID()) => JSON.parse(one(`select public.founder_request_extraction(:'c', :'k')`, { c, k: key }, { role: 'authenticated', sub: FOUNDER })!);

test('end to end: one image per call → draft v1 (overlap merged) → business confirms → analysis of the confirmed transcript (manifest v3)', async () => {
  const c = overlapCase();
  const job = request(c).job_id;
  const founder = fake.tokenFor(FOUNDER);
  const s1 = await json(await extract({ job_id: job }, founder));
  expect(s1.body).toMatchObject({ state: 'PROCESSED', position: 1, ok: true });
  const s2 = await json(await extract({ job_id: job }, founder));
  expect(s2.body).toMatchObject({ state: 'PROCESSED', position: 2, ok: true });
  const s3 = await json(await extract({ job_id: job }, founder));
  expect(s3.body).toMatchObject({ state: 'COMPLETE', draftVersion: 1 });
  // job budget gate: both estimates are measured and checked BEFORE the first paid request; the measured estimate is reused
  expect(kimiCalls).toEqual(['/v1/tokenizers/estimate-token-count', '/v1/tokenizers/estimate-token-count', '/v1/chat/completions', '/v1/chat/completions']);
  expect(one(`select budget_worst_case_usd::text from public.screenshot_extraction_jobs where id = :'j'`, { j: job })).toBe('0.120102');
  expect(one(`select count(*) from private.provider_request_log`)).toBe('4'); // every start logged, estimates included
  expect(one(`select sum(cost_usd)::text from public.screenshot_extraction_images where job_id = :'j'`, { j: job })).toBe('0.040332');
  expect(fake.requests.filter((x) => x.path.startsWith('/storage/v1/object/authenticated')).every((x) => x.cred === `user:${FOUNDER}`)).toBe(true);

  // the business reviews the draft and confirms it
  const st = JSON.parse(one(`select public.client_transcript_state(:'c')`, { c }, { role: 'authenticated', sub: FOUNDER })!);
  expect(st.latest.version).toBe(1);
  const msgs = st.latest.transcript.messages;
  expect(msgs).toHaveLength(8); // S05: 8 messages, the 2-message overlap merged once
  expect(msgs.filter((m: { flags: string[] }) => m.flags.includes('DUPLICATE_OVERLAP'))).toHaveLength(2);
  expect(new Set(msgs.map((m: { speaker: string }) => m.speaker))).toEqual(new Set(['PROSPECT', 'SELLER']));
  expect(analyzeBlocked(await json(await analyze(c)))).toBe('TRANSCRIPT_NOT_CONFIRMED');
  sql(`select public.client_confirm_transcript(:'c', 1, :'s')`, { c, s: st.latest.sha256 }, { role: 'authenticated', sub: FOUNDER });

  const a = await json(await analyze(c));
  expect(a.body.outcome, `${JSON.stringify(a.body)} ${logs.slice(-4).join(' | ')}`).toBe('COMPLETED');
  const m = JSON.parse(one(`select evidence_manifest::text from public.analyses where id = :'a'`, { a: String(a.body.analysis_id) })!);
  expect(m.manifest_version).toBe(3);
  expect(m.screenshots).toEqual([]);
  expect(logs.join('\n')).not.toContain(KIMI_KEY);
  expect(logs.join('\n')).not.toMatch(/Corolla|available\?/); // no conversation text in logs
});
function analyzeBlocked(r: { status: number; body: Record<string, unknown> }) { return r.body.code; }

test('resume after an interrupted invocation: the expired claim is HELD and never re-sent; the job continues; a replay after completion sends nothing', async () => {
  const c = overlapCase();
  const job = request(c).job_id;
  // an invocation claimed image 1 and died before recording (browser closed, runtime killed)
  sql(`select tests.budget_checked(:'j')`, { j: job }); // the job budget gate ran (measured estimates) before the crash
  sql(`select public.internal_claim_extraction_image(:'j', 'inv-dead-000000')`, { j: job }, { role: 'service_role' });
  // ... after it had dispatched the paid request (so its cost may be billed)
  sql(`update public.screenshot_extraction_images set claimed_at = now() - interval '10 minutes', reserved_usd = 0.060051, input_bound = 5017, dispatched_at = now() - interval '9 minutes'
       where job_id = :'j' and position = 1`, { j: job });
  const founder = fake.tokenFor(FOUNDER);
  const s = await json(await extract({ job_id: job }, founder));
  expect(s.body).toMatchObject({ state: 'PROCESSED', position: 2, ok: true }); // continues with the next image
  expect(one(`select state || ':' || held_usd from public.screenshot_extraction_images where job_id = :'j' and position = 1`, { j: job })).toBe('INTERRUPTED:0.060051');
  const done = await json(await extract({ job_id: job }, founder));
  expect(done.body).toMatchObject({ state: 'COMPLETE', draftVersion: 1 });
  const calls = kimiCalls.length;
  expect((await json(await extract({ job_id: job }, founder))).body).toMatchObject({ state: 'COMPLETE' });
  expect(kimiCalls.length).toBe(calls); // a replay after completion sends nothing
  const st = JSON.parse(one(`select public.client_transcript_state(:'c')`, { c }, { role: 'authenticated', sub: FOUNDER })!);
  expect(st.latest.transcript.messages[0]).toMatchObject({ kind: 'UNREADABLE_SCREENSHOT' }); // the business must type or remove it
});

test('C. resume after an invocation died BEFORE dispatching: the image is simply processed again (same attempt, nothing held, retry unused)', async () => {
  const c = overlapCase();
  const job = request(c).job_id;
  sql(`select tests.budget_checked(:'j')`, { j: job }); // the job budget gate ran (measured estimates) before the crash
  sql(`select public.internal_claim_extraction_image(:'j', 'inv-dead-000001')`, { j: job }, { role: 'service_role' });
  sql(`update public.screenshot_extraction_images set claimed_at = now() - interval '10 minutes' where job_id = :'j' and position = 1`, { j: job });
  const founder = fake.tokenFor(FOUNDER);
  expect((await json(await extract({ job_id: job }, founder))).body).toMatchObject({ state: 'PROCESSED', position: 1, ok: true });
  expect(one(`select state || ':' || attempt || ':' || held_usd::float8 || ':' || release_count from public.screenshot_extraction_images where job_id = :'j' and position = 1`, { j: job })).toBe('DONE:1:0:1');
  expect(Number(one(`select count(*) from public.screenshot_extraction_images where job_id = :'j' and position = 1`, { j: job }))).toBe(1);
});

test('duplicates and refusals: same idempotency key → same job; a business token is refused; a provider 429 is recorded once, never retried', async () => {
  const c = overlapCase();
  const key = crypto.randomUUID();
  const j1 = request(c, key); const j2 = request(c, key);
  expect(j2).toMatchObject({ job_id: j1.job_id, replayed: true });
  const asClient = await json(await extract({ job_id: j1.job_id }, fake.tokenFor(CLIENT_A)));
  expect(asClient.status).toBe(403);
  kimiFail = 429;
  const s = await json(await extract({ job_id: j1.job_id }, fake.tokenFor(FOUNDER)));
  expect(s.body).toMatchObject({ state: 'PROCESSED', ok: false, code: 'PROVIDER_HTTP_429' });
  expect(kimiCalls.filter((x) => x === '/v1/chat/completions')).toHaveLength(1);
  expect(one(`select held_usd::text from public.screenshot_extraction_images where job_id = :'j' and position = 1`, { j: j1.job_id })).toBe('0.060051');
});

test('screenshot viewing (Stage 3A-1: founder only): the founder gets 5-minute signed URLs; the case\'s own business and another business are refused; an expired URL no longer works; every view is audited', async () => {
  const c = overlapCase();
  request(c);
  const own = await json(await view(c, fake.tokenFor(CLIENT_A)));
  expect([own.status, own.body.code]).toEqual([404, 'NOT_FOUND']); // the business does not review the screenshots
  const mine = await json(await view(c, fake.tokenFor(FOUNDER)));
  expect(mine.status).toBe(200);
  expect(mine.body.expires_in_seconds).toBe(300);
  const shots = mine.body.screenshots as { position: number; url: string }[];
  expect(shots.map((s) => s.position)).toEqual([1, 2]);
  expect(fake.signRequests.every((r) => r.expiresIn === 300)).toBe(true);
  expect((await fetch(shots[0].url)).status).toBe(200);
  const theirs = await json(await view(c, fake.tokenFor(CLIENT_B)));
  expect([theirs.status, theirs.body.code]).toEqual([404, 'NOT_FOUND']);
  const now = Date.now(); fake.clock = () => now + 301_000;
  expect((await fetch(shots[0].url)).status).toBe(400);
  expect(Number(one(`select count(*) from public.audit_log where action = 'SCREENSHOTS_VIEWED' and case_id = :'c'`, { c }))).toBe(1);
});
