// Stage 3C — independent analyst and reviewer stages: timing within the Supabase Free plan, the analyze-case enqueue hook,
// the worker's request gate, and the deployment files. Offline; the database behaviour is tested in
// supabase/tests/30_staged_analysis.test.sql and tests/pipeline/staged-db.spec.ts.
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runAnalysisPipeline, stageWaitAllowanceMs, STAGE_TIMING } from '../../supabase/functions/_shared/analysis-pipeline/index.ts';
import { createAnalysisWorkerHandler } from '../../supabase/functions/_shared/edge/workerHandler.ts';
import { CONFIG, FakeDb, FakeProvider, manifest, MemoryLogger, CASE } from '../pipeline/fakes';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const MIGRATION = 'supabase/migrations/20261205120000_stage3c_staged_analysis.sql';

test('stage timing fits the Free plan (150 s wall clock): analyst 105 s and reviewer 75 s each in their own invocation; the claim outlives the invocation', () => {
  expect(STAGE_TIMING.invocationBudgetMs).toBeLessThan(150_000);
  expect(STAGE_TIMING.analystCallCapMs + STAGE_TIMING.completionReserveMs + 10_000).toBeLessThanOrEqual(STAGE_TIMING.invocationBudgetMs);
  expect(STAGE_TIMING.analystCallCapMs).toBeGreaterThan(80_000); // more than the old shared window (80 s minus everything before it)
  expect(STAGE_TIMING.reviewerCallCapMs).toBeGreaterThan(45_000);
  expect(read(MIGRATION)).toContain("claim_expires_at = clock_timestamp() + interval '170 seconds'"); // > 150 s: a live worker is never expired
});

test('scheduling waits never shorten the model window: the allowance is what is left after the full call cap; longer waits go back to the queue', () => {
  expect(stageWaitAllowanceMs('ANALYST', 0)).toBe(15_000);
  expect(stageWaitAllowanceMs('REVIEWER', 0)).toBe(45_000);
  expect(stageWaitAllowanceMs('ANALYST', 10_000)).toBe(5_000);
  expect(stageWaitAllowanceMs('ANALYST', 60_000)).toBe(0); // never negative
  const src = read('supabase/functions/_shared/edge/workerHandler.ts');
  expect(src).toContain('if (wait <= allowance) { await sleep(wait); continue; }');
  expect(src).toContain("return defer(Math.min(wait, 60_000), 'PROVIDER_BUSY');"); // never parked longer than a minute
  expect(src).toContain('Math.min(maxWaitMs, Math.max(2000, stageWaitAllowanceMs(job.stage, now() - started, timing)))');
});

test('analyze-case (staged): start, reserve and check the terms, then queue — no provider request, no dispatch', async () => {
  const db = new FakeDb(await manifest({ screenshots: [] }));
  const p = new FakeProvider({});
  const queued: string[] = [];
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider: p, logger: new MemoryLogger(), config: CONFIG,
    enqueue: async (id) => { queued.push(id); } });
  expect(r).toMatchObject({ outcome: 'QUEUED', code: 'QUEUED' });
  expect(queued).toEqual([r.analysisId]);
  expect(p.requests).toHaveLength(0);
  expect(db.calls.filter((c) => c.startsWith('dispatch') || c.startsWith('complete'))).toEqual([]);
  expect(db.calls.indexOf('terms')).toBeGreaterThan(db.calls.findIndex((c) => c.startsWith('reserve')));
});

test('analyze-case (staged): a failed enqueue is recorded as ERROR (lock released, nothing dispatched); a spending refusal never queues', async () => {
  const db = new FakeDb(await manifest({ screenshots: [] }));
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider: new FakeProvider({}), logger: new MemoryLogger(), config: CONFIG,
    enqueue: async () => { throw new Error('db down'); } });
  expect(r).toMatchObject({ outcome: 'FAILED', code: 'ENQUEUE_FAILED' });
  expect(db.completions.at(-1)).toMatchObject({ status: 'ERROR', error: 'PIPELINE_ERROR: ENQUEUE_FAILED' });
  const db2 = new FakeDb(await manifest({ screenshots: [] }));
  db2.reserveError = Object.assign(new Error('x'), { code: 'SPENDING_DISABLED', name: 'DbError' });
  let queued = 0;
  await runAnalysisPipeline(CASE, { founderDb: db2, serviceDb: db2, provider: new FakeProvider({}), logger: new MemoryLogger(), config: CONFIG,
    enqueue: async () => { queued += 1; } });
  expect(queued).toBe(0);
});

test('analyze-case: Kimi is always staged (the request answers 202 QUEUED); the inline path stays for the fake and Anthropic providers', () => {
  const src = read('supabase/functions/_shared/edge/handler.ts');
  const staged = src.slice(src.indexOf('if (config.kimi) {'), src.indexOf("// Stage 3A: the Kimi account is shared with screenshot extraction."));
  expect(staged).toContain('enqueue: (id) => serviceDb.enqueueJob(id)');
  expect(staged).toContain("result.outcome === 'QUEUED' ? 202");
  expect(staged).not.toMatch(/new KimiProvider|capacity\.acquire/); // no provider and no lease in analyze-case
});

test('the worker: a malformed or missing token is refused before any database call; no CORS; only POST', async () => {
  let calls = 0;
  const h = createAnalysisWorkerHandler({ env: () => undefined, fetch: (async () => { calls += 1; return new Response('{}'); }) as typeof fetch, log: () => {} });
  for (const headers of [{}, { 'x-rre-worker-token': 'abc' }, { 'x-rre-worker-token': 'G'.repeat(64) }]) {
    const res = await h(new Request('https://x.invalid/functions/v1/analysis-worker', { method: 'POST', headers }));
    expect(res.status).toBe(401);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  }
  expect((await h(new Request('https://x.invalid/', { method: 'GET' }))).status).toBe(405);
  expect(calls).toBe(0);
});

test('deployment file: one transaction embedding the migration verbatim (sha256 in the header); HELD reservations allowed, in-flight work refused; nothing scheduled', () => {
  const mig = read(MIGRATION);
  const deploy = read('supabase/deploy/stage3c_deploy.sql');
  const sha = createHash('sha256').update(mig).digest('hex');
  expect(deploy).toContain(`20261205120000_stage3c_staged_analysis.sql  ${sha}`);
  expect(deploy).toContain(mig);
  expect(deploy.match(/^begin;$/gm)).toHaveLength(1);
  expect(deploy.trim().endsWith('commit;')).toBe(true);
  expect(deploy).toContain("exists (select 1 from private.ai_spend_ledger where status = 'RESERVED')"); // HELD (awaiting reconciliation) does not block
  expect(deploy).not.toMatch(/create extension|cron\.schedule|kick_enabled = true|enabled = true/i);
  const schedule = read('supabase/deploy/stage3c_schedule.sql');
  expect(schedule).toContain("cron.schedule('rre-analysis-tick', '* * * * *', 'select private.analysis_tick()')");
  expect(schedule).toContain('SCHEDULE REFUSED (nothing changed): spending is ON');
  expect(schedule).not.toMatch(/ai_spend_config set enabled|vault|secret_key|service_role_key|sb_secret_/i); // no credential anywhere
});

test('the worker deploy script: analysis-worker only, JWT check OFF for it alone, no settings, no prune; analyze-case keeps its JWT check', () => {
  const s = read('supabase/scripts/deploy-analysis-worker.sh');
  expect(s).toContain('FN=analysis-worker');
  expect(s).toContain("printf '\\n[functions.%s]\\nverify_jwt = false\\n' \"$FN\"");
  expect(s).toContain('cli functions deploy "$FN" --use-api');
  const code = s.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  expect(code).not.toMatch(/--prune|secrets set|--no-verify-jwt|KIMI_API_KEY=|ANALYSIS_PROVIDER=/);
  expect(read('supabase/scripts/deploy-analyze-case-2a6d.sh')).toContain("printf '\\n[functions.%s]\\nverify_jwt = true\\n' \"$FN\"");
});

test('the emergency stop also stops queued stages at once (no worker needed)', () => {
  const stop = read('supabase/admin/emergency_stop.sql');
  expect(stop).toContain("if to_regprocedure('private.analysis_queue_cleanup()') is not null then");
  expect(stop).toContain('perform private.analysis_queue_cleanup();');
});
