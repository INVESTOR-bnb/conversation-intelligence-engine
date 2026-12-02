// Stage 3C — independent, resumable analyst and reviewer stages, end to end against the REAL local database: the real
// analysis-worker handler and its real REST adapter (PostgREST emulated over psql as the service role), the real job
// queue, fences, checkpoints, sweep and ledger, and pg_net replaced by a recording stub (the kicks and their tokens are
// exactly what the database would send). Scripted provider; synthetic data only. Run via supabase/scripts/test-pipeline-db.sh.

import { expect, test } from '@playwright/test';
import { runAnalysisPipeline, type ProviderRequest, type ProviderResponse } from '../../supabase/functions/_shared/analysis-pipeline/index.ts';
import { createAnalysisWorkerHandler } from '../../supabase/functions/_shared/edge/workerHandler.ts';
import { analystAnswer, BODY1, BODY2, CONFIG, FakeProvider, MemoryLogger, ok, reviewAnswer } from './fakes';
import { BIZ_A, CLIENT_A, enableTestSpending, FOUNDER, makeRoomForCase, one, PsqlFounderDb, PsqlServiceDb, sql } from './psqlDb';
import { installNetStub, lastKick, LOCAL_URL, psqlFetch, PUBLISHABLE_KEY, SERVICE_KEY } from './psqlRest';

const service = new PsqlServiceDb();
let n = 0;
const ENV: Record<string, string> = {
  SUPABASE_URL: LOCAL_URL, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLISHABLE_KEY }),
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: SERVICE_KEY }), ANALYSIS_PROVIDER: 'fake', ALLOW_FAKE_PROVIDER: 'staging-only',
};

test.beforeAll(() => { sql('select tests.seed() where not exists (select 1 from public.founders)'); installNetStub(); });
test.beforeEach(() => {
  enableTestSpending();
  installNetStub();
  // jobs left by an earlier test never block this one
  sql(`update private.analysis_jobs set state = 'FAILED', last_code = 'TEST_RESET', claimed_by = null, claimed_at = null, claim_expires_at = null
       where state in ('QUEUED', 'RUNNING');
       update public.analyses set status = 'ERROR', error = 'test reset', completed_at = now() where status = 'PENDING';
       update public.cases set workflow_state = 'SUBMITTED' where workflow_state = 'ANALYZING';`);
  enableTestSpending();
});

function textCase() {
  n += 1;
  makeRoomForCase();
  const c = one(`select public.client_create_case(gen_random_uuid(), :'ref', 'Synthetic car', 'Referral', 'TEXT', :'body')`,
    { ref: `STG-${n}-${Date.now()}`, body: BODY1 }, { role: 'authenticated', sub: CLIENT_A })!;
  sql(`select public.client_submit_case(:'c')`, { c }, { role: 'authenticated', sub: CLIENT_A });
  const m1 = one(`select id from public.case_messages where case_id = :'c' and kind = 'PASTED_CONVERSATION'`, { c })!;
  const m2 = one(`insert into public.case_messages (case_id, business_id, kind, body) values (:'c', :'b', 'PROSPECT_RESPONSE', :'body') returning id`,
    { c, b: BIZ_A, body: BODY2 })!;
  return { c, m1, m2 };
}

/** What analyze-case does with Kimi: start, reserve, check the terms, queue (no provider is touched). */
async function enqueue(c: string) {
  const unused = { maxRetries: 0 as const, call: async () => { throw new Error('analyze-case never calls the provider in staged mode'); } };
  const r = await runAnalysisPipeline(c, {
    founderDb: new PsqlFounderDb(new Map()), serviceDb: service, provider: unused, logger: new MemoryLogger(), config: CONFIG,
    enqueue: async (id) => { sql(`select public.internal_job_enqueue(:'a')`, { a: id }, { role: 'service_role' }); },
  });
  expect(r).toMatchObject({ outcome: 'QUEUED', code: 'QUEUED' });
  return r.analysisId!;
}

/** One worker invocation, triggered by the newest kick's token (or a given one); awaited (no waitUntil in tests). */
async function work(provider: FakeProvider, token = lastKick()?.token ?? '', timing?: Parameters<typeof createAnalysisWorkerHandler>[0]['timing']) {
  const h = createAnalysisWorkerHandler({ env: (k) => ENV[k], fetch: psqlFetch as typeof fetch, log: () => {}, provider, timing,
    models: { analyst: CONFIG.analyst, reviewer: CONFIG.reviewer } });
  const res = await h(new Request(`${LOCAL_URL}/functions/v1/analysis-worker`, { method: 'POST', headers: { 'x-rre-worker-token': token } }));
  return { status: res.status, ...(await res.json()) as { state: string; code?: string } };
}

const job = (a: string) => one(`select stage || ':' || state || ':' || coalesce(last_code, '-') from private.analysis_jobs where analysis_id = :'a'`, { a });
const ui = (c: string) => JSON.parse(one(`select public.founder_analysis_jobs(:'c')`, { c }, { role: 'authenticated', sub: FOUNDER })!);
const ledger = (a: string) => one(`select status || ':' || coalesce(settled_by, '-') from private.ai_spend_ledger where analysis_id = :'a'`, { a });
const analysis = (a: string) => JSON.parse(one(`select row_to_json(x) from public.analyses x where id = :'a'`, { a })!);
const tick = () => JSON.parse(one(`select private.analysis_tick()`)!);
const expireClaim = (a: string) => sql(`update private.analysis_jobs set claim_expires_at = clock_timestamp() - interval '1 second' where analysis_id = :'a'`, { a });
const roles = (p: FakeProvider) => p.requests.map((r) => r.role).join(',');
/** A provider reply the test releases by hand (a long-running request while the test acts on the database). */
function gate() {
  let release!: (r: ProviderResponse) => void;
  let started!: () => void;
  const begun = new Promise<void>((r) => { started = r; });
  const reply = (_: ProviderRequest) => { started(); return new Promise<ProviderResponse>((r) => { release = r; }); };
  return { reply, begun, release: (r: ProviderResponse) => release(r) };
}

test('happy path: queued → analyst stage (checkpoint) → reviewer stage → completed through the real contract, browser never involved', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  expect(ui(c)[0]).toMatchObject({ ui_state: 'QUEUED', stage: 'ANALYST' });
  expect(lastKick()).toMatchObject({ reason: 'QUEUED' });
  const p = new FakeProvider({ ANALYST: ok(analystAnswer(m1, m2), 1100, 600), REVIEWER: ok(reviewAnswer('UPHOLD', m1), 1500, 300) });
  expect(await work(p)).toMatchObject({ status: 200, state: 'CHECKPOINTED' });
  expect(job(a)).toBe('REVIEWER:QUEUED:ANALYST_CHECKPOINTED');
  expect(ui(c)[0].ui_state).toBe('REVIEWING');
  expect(lastKick()?.reason).toBe('CHECKPOINT'); // the reviewer stage was kicked at once, in its own invocation
  expect(await work(p)).toMatchObject({ state: 'COMPLETED', code: 'OK' });
  expect(roles(p)).toBe('ANALYST,REVIEWER'); // exactly one request per role
  const x = analysis(a);
  expect([x.status, x.output.contract_version, x.output.adversarial_review.verdict]).toEqual(['COMPLETE', 'rre-analysis/3', 'UPHOLD']);
  expect([x.input_tokens, x.output_tokens]).toEqual([2600, 900]);
  expect(Number(x.estimated_cost_usd)).toBe(Math.round(((1100 * 2 + 600 * 10) + (1500 * 4 + 300 * 20)) / 1e6 * 1e4) / 1e4);
  expect(ledger(a)).toBe('SETTLED:REPORTED_USAGE');
  expect(one(`select count(*) from private.analysis_checkpoints where analysis_id = :'a'`, { a })).toBe('0'); // deleted on completion
  expect(ui(c)[0].ui_state).toBe('COMPLETED');
  expect(one(`select workflow_state from public.cases where id = :'c'`, { c })).toBe('AWAITING_ADMIN_REVIEW');
});

test('lost trigger: a kick that never arrives is recovered by the minute sweep; replayed and forged tokens are refused', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  const lost = lastKick()!.token;
  sql(`delete from net.calls`); // pg_net lost the request (unlogged queue, crash)
  expect(tick().kicked).toBe(true);
  const p = new FakeProvider({ ANALYST: ok(analystAnswer(m1, m2)), REVIEWER: ok(reviewAnswer('UPHOLD', m1)) });
  expect(await work(p)).toMatchObject({ state: 'CHECKPOINTED' });
  expect(await work(p, lastKick()!.token)).toMatchObject({ state: 'COMPLETED' });
  expect(job(a)).toBe('REVIEWER:COMPLETED:OK');
  // the lost token still redeems once if it arrives late: there is simply nothing to do
  expect(await work(p, lost)).toMatchObject({ status: 200, state: 'IDLE' });
  expect(await work(p, lost)).toMatchObject({ status: 401, state: 'UNAUTHORIZED' }); // replay
  expect(await work(p, 'f'.repeat(64))).toMatchObject({ status: 401 });               // forged
  expect(await work(p, 'x')).toMatchObject({ status: 401 });                          // malformed (no database call)
  expect(roles(p)).toBe('ANALYST,REVIEWER');
});

test('duplicate invocations: two workers at once — one claims, the other finds it running; one paid request per role', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  sql(`select private.analysis_kick('DUPLICATE')`);
  const tokens = sql(`select headers ->> 'x-rre-worker-token' from net.calls order by id desc limit 2`);
  const g = gate();
  const p = new FakeProvider({ ANALYST: g.reply, REVIEWER: ok(reviewAnswer('UPHOLD', m1)) });
  const first = work(p, tokens[0]);
  await g.begun;
  expect(await work(p, tokens[1])).toMatchObject({ state: 'BUSY' });
  g.release(ok(analystAnswer(m1, m2)));
  expect(await first).toMatchObject({ state: 'CHECKPOINTED' });
  expect(roles(p)).toBe('ANALYST');
  expect(await work(p)).toMatchObject({ state: 'COMPLETED' });
  expect(roles(p)).toBe('ANALYST,REVIEWER');
  expect(job(a)).toBe('REVIEWER:COMPLETED:OK');
});

test('worker terminated AFTER its dispatch: the stage is INTERRUPTED, the request stays HELD, nothing is re-sent; the late worker is fenced out', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  const g = gate();
  const p = new FakeProvider({ ANALYST: g.reply, REVIEWER: ok(reviewAnswer('UPHOLD', m1)) });
  const zombie = work(p);
  await g.begun;
  expect(ui(c)[0].ui_state).toBe('ANALYSING');
  expect(one(`select analyst_dispatched_at is not null from private.ai_spend_ledger where analysis_id = :'a'`, { a })).toBe('t');
  expireClaim(a); // the invocation hit the 150 s wall clock: its claim (170 s) expires
  tick();
  expect(job(a)).toBe('ANALYST:INTERRUPTED:INTERRUPTED_ANALYST');
  expect(ledger(a)).toBe('HELD:UNKNOWN_USAGE');
  expect(analysis(a)).toMatchObject({ status: 'ERROR', error: 'PIPELINE_ERROR: INTERRUPTED_ANALYST' });
  expect(ui(c)[0].ui_state).toBe('INTERRUPTED');
  g.release(ok(analystAnswer(m1, m2), 1200, 700)); // the "dead" worker's request returns after all
  expect(await zombie).toMatchObject({ state: 'FENCED' });
  expect(job(a)).toBe('ANALYST:INTERRUPTED:INTERRUPTED_ANALYST');
  expect(one(`select status || ':' || analyst_input_tokens from private.ai_spend_ledger where analysis_id = :'a'`, { a })).toBe('HELD:1200'); // usage kept for reconciliation
  expect(one(`select count(*) from private.analysis_checkpoints where analysis_id = :'a'`, { a })).toBe('0');
  expect(tick().kicked).toBe(false); // nothing queued: no automatic paid retry
  expect(roles(p)).toBe('ANALYST');
});

test('worker terminated BEFORE any dispatch: the expired claim is queued again and the next invocation completes the stage', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  sql(`select public.internal_job_claim('inv-dead-worker-1')`, {}, { role: 'service_role' }); // claimed, then the worker died
  expireClaim(a);
  tick();
  expect(job(a)).toBe('ANALYST:QUEUED:CLAIM_EXPIRED');
  const p = new FakeProvider({ ANALYST: ok(analystAnswer(m1, m2)), REVIEWER: ok(reviewAnswer('UPHOLD', m1)) });
  expect(await work(p, lastKick()!.token)).toMatchObject({ state: 'CHECKPOINTED' });
  expect(await work(p)).toMatchObject({ state: 'COMPLETED' });
  expect(ledger(a)).toBe('SETTLED:REPORTED_USAGE');
});

test('a provider slower than the analyst window: PROVIDER_TIMEOUT_ANALYST, HELD, no retry and no reviewer-only recovery (no analyst answer exists)', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  const p = new FakeProvider({ ANALYST: () => new Promise((r) => setTimeout(() => r(ok(analystAnswer(m1, m2))), 600)), REVIEWER: ok(reviewAnswer('UPHOLD', m1)) });
  const timing = { invocationBudgetMs: 5000, analystCallCapMs: 300, reviewerCallCapMs: 300, completionReserveMs: 500 };
  expect(await work(p, undefined, timing)).toMatchObject({ state: 'FAILED', code: 'PROVIDER_TIMEOUT_ANALYST' });
  expect(ledger(a)).toBe('HELD:UNKNOWN_USAGE');
  expect(ui(c)[0]).toMatchObject({ ui_state: 'FAILED', retry_review_allowed: false });
  expect(tick().kicked).toBe(false);
});

test('evidence changed between the stages: the reviewer stage stops before its dispatch; the analyst usage settles; no recovery on stale evidence', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  const p = new FakeProvider({ ANALYST: ok(analystAnswer(m1, m2)), REVIEWER: ok(reviewAnswer('UPHOLD', m1)) });
  expect(await work(p)).toMatchObject({ state: 'CHECKPOINTED' });
  sql(`alter table public.cases disable trigger user; update public.cases set evidence_version = evidence_version + 1 where id = :'c';
       alter table public.cases enable trigger user;`, { c });
  expect(await work(p)).toMatchObject({ state: 'FAILED', code: 'STALE_EVIDENCE' });
  expect(roles(p)).toBe('ANALYST');
  expect(one(`select reviewer_dispatched_at is null from private.ai_spend_ledger where analysis_id = :'a'`, { a })).toBe('t');
  expect(ledger(a)).toBe('SETTLED:REPORTED_USAGE');
  expect(ui(c)[0]).toMatchObject({ ui_state: 'FAILED', retry_review_allowed: false });
});

test('reviewer failure keeps the analyst work; the founder\'s reviewer-only recovery reuses it (separate reservation, analyst never re-sent)', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  const p = new FakeProvider({ ANALYST: ok(analystAnswer(m1, m2), 1100, 600), REVIEWER: ok({ verdict: 'MAYBE' }, 1400, 50) });
  expect(await work(p)).toMatchObject({ state: 'CHECKPOINTED' });
  expect(await work(p)).toMatchObject({ state: 'FAILED', code: 'SCHEMA_INVALID_REVIEWER' });
  expect(analysis(a).status).toBe('ERROR');
  expect(ledger(a)).toBe('SETTLED:REPORTED_USAGE');
  expect(one(`select count(*) from private.analysis_checkpoints where analysis_id = :'a'`, { a })).toBe('1');
  expect(ui(c)[0]).toMatchObject({ ui_state: 'FAILED', retry_review_allowed: true });
  // the founder decides (paid): a reviewer-only recovery
  const r = one(`select public.founder_retry_review(:'a')`, { a }, { role: 'authenticated', sub: FOUNDER })!;
  expect(one(`select analyst_reused_from = :'a' and analyst_in_price = 0 and status = 'RESERVED' from private.ai_spend_ledger where analysis_id = :'r'`, { a, r })).toBe('t');
  expect(ui(c)[0]).toMatchObject({ analysis_id: r, ui_state: 'REVIEWING', review_only: true });
  p.replies.REVIEWER = ok(reviewAnswer('UPHOLD_WITH_CONCERNS', m1), 1500, 300);
  expect(await work(p)).toMatchObject({ state: 'COMPLETED' });
  expect(roles(p)).toBe('ANALYST,REVIEWER,REVIEWER'); // the analyst request was never repeated
  const x = analysis(r);
  expect([x.status, x.version, x.output.adversarial_review.verdict]).toEqual(['COMPLETE', 2, 'UPHOLD_WITH_CONCERNS']);
  expect([x.input_tokens, x.output_tokens]).toEqual([1500, 300]); // this analysis paid for the review only
  expect(one(`select status || ':' || actual_usd from private.ai_spend_ledger where analysis_id = :'r'`, { r }))
    .toBe(`SETTLED:${(Math.ceil((1500 * 4 + 300 * 20) / 1e6 * 1e4) / 1e4).toFixed(4)}`);
  expect(analysis(a)).toMatchObject({ status: 'ERROR' }); // the failed analysis stays as it was
  expect(one(`select count(*) from private.analysis_checkpoints where analysis_id = :'a'`, { a })).toBe('0'); // used: deleted
});

test('spending switched off mid-job: the running request finishes and is recorded, then no further dispatch; the analyst work is kept', async () => {
  const { c, m1, m2 } = textCase();
  const a = await enqueue(c);
  const g = gate();
  const p = new FakeProvider({ ANALYST: g.reply, REVIEWER: ok(reviewAnswer('UPHOLD', m1)) });
  const running = work(p);
  await g.begun;
  sql(`\\ir ${process.cwd()}/supabase/admin/emergency_stop.sql`);
  g.release(ok(analystAnswer(m1, m2)));
  expect(await running).toMatchObject({ state: 'CHECKPOINTED' }); // already dispatched: finished and recorded
  expect(job(a)).toBe('REVIEWER:QUEUED:ANALYST_CHECKPOINTED');
  tick(); // the sweep stops the queued reviewer stage (no worker needed)
  expect(job(a)).toBe('REVIEWER:FAILED:SPENDING_DISABLED');
  expect(roles(p)).toBe('ANALYST');
  expect(ledger(a)).toBe('SETTLED:REPORTED_USAGE');
  expect(one(`select count(*) from private.analysis_checkpoints where analysis_id = :'a'`, { a })).toBe('1');
  expect(() => sql(`select public.founder_retry_review(:'a')`, { a }, { role: 'authenticated', sub: FOUNDER })).toThrow(/SPENDING_DISABLED/);
  enableTestSpending();
  expect(ui(c)[0].retry_review_allowed).toBe(true); // recoverable once the founder switches spending back on
});

test('the worker endpoint: only POST with a valid single-use token; no input is read; a configuration error refuses', async () => {
  const h = createAnalysisWorkerHandler({ env: (k) => ENV[k], fetch: psqlFetch as typeof fetch, log: () => {} });
  expect((await h(new Request(`${LOCAL_URL}/x`, { method: 'GET' }))).status).toBe(405);
  expect((await h(new Request(`${LOCAL_URL}/x`, { method: 'POST' }))).status).toBe(401);
  const bad = createAnalysisWorkerHandler({ env: (k) => ({ ...ENV, SUPABASE_SECRET_KEYS: undefined } as Record<string, string | undefined>)[k], fetch: psqlFetch as typeof fetch, log: () => {} });
  expect((await bad(new Request(`${LOCAL_URL}/x`, { method: 'POST', headers: { 'x-rre-worker-token': 'a'.repeat(64) } }))).status).toBe(503);
});
