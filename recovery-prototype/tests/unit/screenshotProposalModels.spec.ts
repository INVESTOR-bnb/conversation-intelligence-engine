// Offline demonstrations for the screenshot-intelligence specification (architect corrections 1 and 2).
// Proposal models only: no runtime code, no network, no paid request.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ES module without type declarations
import { grid, MEASURED, RULES, simulateAnalysis, summary } from '../../proposals/screenshot-intelligence/providerSchedule.mjs';
// @ts-expect-error plain ES module without type declarations
import { ExtractionStore } from '../../proposals/screenshot-intelligence/extractionJob.mjs';

const SRC = fileURLToPath(new URL('../../supabase/functions/', import.meta.url));
const num = (file: string, re: RegExp) => Number(re.exec(readFileSync(`${SRC}${file}`, 'utf8'))![1].replace(/_/g, ''));
// the simulation uses the pipeline's REAL constants, read from source so a change breaks this test
const BASE = {
  deadlineS: num('_shared/edge/config.ts', /Math\.min\((\d+), Math\.max\(30000/) / 1000,
  completionReserveS: num('_shared/edge/handler.ts', /completionReserveMs: (\d+)/) / 1000,
  analystCapS: num('_shared/edge/handler.ts', /PAID_ANALYST_TIMEOUT_MS = (\d+)/) / 1000,
  reviewerCapS: num('_shared/edge/handler.ts', /PAID_REVIEWER_TIMEOUT_MS = (\d+)/) / 1000,
  reviewerReserveS: num('_shared/edge/handler.ts', /PAID_REVIEWER_RESERVE_MS = (\d+)/) / 1000,
  countTimeoutS: num('_shared/analysis-pipeline/modelCall.ts', /COUNT_TIMEOUT_MS = ([\d_]+)/) / 1000,
  stepS: 0.5, history: [] as number[],
};
const ENV = { analyst: MEASURED.analystS, reviewer: MEASURED.reviewerS };
const STRESS = { analyst: [MEASURED.analystS[0], MEASURED.analystS[1] * 1.2], reviewer: [MEASURED.reviewerS[0], MEASURED.reviewerS[1] * 1.2] };

test('pipeline constants as read from source: 130 s deadline, 15 s completion reserve, analyst 80 s, reviewer 45 s, reserve 35 s, count 10 s', () => {
  expect(BASE).toMatchObject({ deadlineS: 130, completionReserveS: 15, analystCapS: 80, reviewerCapS: 45, reviewerReserveS: 35, countTimeoutS: 10 });
});

test('a fixed 25 s spacing (counting the token estimates) cannot fit the existing analysis in 130 s, wherever the wait happens', () => {
  for (const placement of ['inside', 'before']) {
    const s = summary(grid({ ...BASE, rule: RULES.fixed25, placement }, ENV));
    expect(s.failed).toBeGreaterThan(0);
    expect(s.failures).toEqual(expect.arrayContaining(['TIMEOUT_ANALYST_CALL', 'TIMEOUT_REVIEWER_CALL']));
  }
  // the slowest measured analyst alone: the call can wait only 52 s of the 53.9 s it needs
  const r = simulateAnalysis({ ...BASE, rule: RULES.fixed25, placement: 'before', analystS: 53.9, reviewerS: 7.6, countS: 0.3, preS: 3 });
  expect(r).toMatchObject({ ok: false, failure: 'TIMEOUT_ANALYST_CALL' });
});

test('the verified limit (3 starts per rolling 60 s, one at a time) fits the measured envelope even without a pipeline change, but only by ~1.2 s, and fails under +20 % latency', () => {
  const m = summary(grid({ ...BASE, rule: RULES.window3per60, placement: 'inside' }, ENV));
  expect(m.failed).toBe(0);
  expect(m.minMarginS).toBeLessThan(2);
  const s = summary(grid({ ...BASE, rule: RULES.window3per60, placement: 'inside' }, STRESS));
  expect(s.failed).toBeGreaterThan(0);
});

test('REQUIRED: verified limit + quiet-start admission + the pipeline awaiting its slot before starting each timer → 0 failures, ≥ 6.8 s margin, measured and +20 %', () => {
  for (const env of [ENV, STRESS]) {
    const s = summary(grid({ ...BASE, rule: RULES.window3per60, placement: 'before' }, env));
    expect(s.failed).toBe(0);
    expect(s.minMarginS).toBeGreaterThanOrEqual(6.8);
  }
});

test('quiet-start admission is necessary: if extraction used the window just before, the analysis times out → the lease must refuse PROVIDER_BUSY (no spend) until 60 s are quiet', () => {
  const s = summary(grid({ ...BASE, rule: RULES.window3per60, placement: 'before', history: [-51, -26, -1] }, ENV));
  expect(s.failed).toBeGreaterThan(0);
});

test('every schedule respects the provider limit: never more than 3 starts in any 60 s, all 4 analysis requests counted', () => {
  for (const x of grid({ ...BASE, rule: RULES.window3per60, placement: 'before' }, STRESS)) {
    expect(x.r.starts).toHaveLength(4);
    for (const s of x.r.starts) expect(x.r.starts.filter((y: number) => y > s - 60 && y <= s).length).toBeLessThanOrEqual(3);
  }
});

// ---------------------------------------------------------------- resumability (correction 2)
const T = 1_000_000;
test('closing Chrome after the claim: the server-side invocation still records the answer; reopening shows it; nothing is re-sent', () => {
  const st = new ExtractionStore();
  const { jobId } = st.request('case-1', 'k1', [1, 2]);
  const c = st.claim(jobId, 'inv-a', T); expect(c.send).toEqual({ position: 1, attempt: 1 });
  st.send(jobId, 'inv-a', 1, 1);
  // browser gone; the function (EdgeRuntime background task) finishes and records
  expect(st.record(jobId, 'inv-a', 1, 1, { ok: true, answer: '{...}' })).toEqual({ ok: true });
  // the founder reopens Chrome much later: progress comes from the server
  expect(st.view(jobId)[0]).toMatchObject({ state: 'DONE' });
  const c2 = st.claim(jobId, 'inv-b', T + 600_000); expect(c2.send).toEqual({ position: 2, attempt: 1 });
  expect(st.sends.filter((s: { position: number }) => s.position === 1)).toHaveLength(1);
});

test('two tabs, a double tap and a replayed request: exactly one claim, one paid request; the same idempotency key returns the same job', () => {
  const st = new ExtractionStore();
  const a = st.request('case-1', 'k1', [1]); const b = st.request('case-1', 'k1', [1]);
  expect(b).toEqual(a);
  expect(st.request('case-1', 'k2', [1])).toEqual({ refused: 'JOB_ALREADY_ACTIVE' });
  const c1 = st.claim(a.jobId, 'tab-1', T); const c2 = st.claim(a.jobId, 'tab-2', T + 10);
  expect(c1.send).toBeTruthy(); expect(c2.busy).toBe(true);
  expect(() => st.send(a.jobId, 'tab-2', 1, 1)).toThrow();
});

test('runtime killed mid-request (or network lost before the record): the claim expires to INTERRUPTED with the worst case HELD; it is NOT re-sent automatically; the job continues; only the founder retries, once', () => {
  const st = new ExtractionStore({ ttlMs: 180_000 });
  const { jobId } = st.request('case-1', 'k1', [1, 2]);
  st.claim(jobId, 'inv-a', T); st.send(jobId, 'inv-a', 1, 1); // then the worker dies; no record
  expect(st.claim(jobId, 'inv-b', T + 60_000).busy).toBe(true); // still within the TTL: nothing else starts
  const c = st.claim(jobId, 'inv-c', T + 181_000);
  expect(st.view(jobId)[0]).toMatchObject({ state: 'INTERRUPTED', held: true, attempt: 1 });
  expect(c.send).toEqual({ position: 2, attempt: 1 }); // moves on; image 1 is not re-requested
  expect(st.record(jobId, 'inv-a', 1, 1, { ok: true, answer: 'late' })).toEqual({ ignored: true }); // a dead claim cannot write
  st.send(jobId, 'inv-c', 2, 1); st.record(jobId, 'inv-c', 2, 1, { ok: true, answer: '{...}' });
  expect(st.retry(jobId, 1)).toEqual({ ok: true });
  const r = st.claim(jobId, 'inv-d', T + 200_000); expect(r.send).toEqual({ position: 1, attempt: 2 }); st.send(jobId, 'inv-d', 1, 2);
  expect(st.retry(jobId, 2)).toEqual({ refused: 'NOT_RETRYABLE' }); // DONE is terminal
  expect(st.sends).toHaveLength(3); // image 1 twice (original + explicit retry), image 2 once
});
