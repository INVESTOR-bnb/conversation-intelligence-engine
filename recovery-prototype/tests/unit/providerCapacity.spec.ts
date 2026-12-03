// Stage 3A: the analysis pipeline under the provider-wide scheduler (token counts included), with a virtual clock.
// Prompts unchanged (hash pinned here); token estimation kept; timeouts unchanged; spending checks unchanged.
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runAnalysisPipeline } from '../../supabase/functions/_shared/analysis-pipeline/index.ts';
import { awaitProviderSlot, SlotUnavailable, withProviderSlots, type CapacityDb, type Purpose } from '../../supabase/functions/_shared/edge/providerCapacity.ts';
import { DbError } from '../../supabase/functions/_shared/analysis-pipeline/types.ts';
import { analystAnswer, CASE, CONFIG, FakeDb, FakeProvider, manifest, MemoryLogger, ok, reviewAnswer } from '../pipeline/fakes';

test('the analyst and reviewer prompts are frozen (prompts.ts SHA-256 pinned at the Stage 3D freeze; Stage 3B was 0768db07…, Stage 3A 103b332a…)', () => {
  const src = readFileSync(new URL('../../supabase/functions/_shared/analysis-pipeline/prompts.ts', import.meta.url));
  expect(createHash('sha256').update(src).digest('hex')).toBe('357d86eee63b4bedb37a71c6ba73bb2923e0424fc276791eb37cb21180ab46fa');
});

/** A scheduler with the database's rule (≤ rpm starts per rolling window) on a virtual clock. */
function virtualScheduler(rpm = 3, windowMs = 60_000, startAt = 0) {
  let t = startAt;
  const starts: { at: number; purpose: Purpose }[] = [];
  const db: CapacityDb = {
    async acquire() { return { granted: true }; },
    async release() { /* nothing */ },
    async schedule(_holder, purpose) {
      const inWin = starts.filter((s) => s.at > t - windowMs);
      if (inWin.length >= rpm) return { granted: false, waitMs: inWin[inWin.length - rpm].at + windowMs - t + 1 };
      starts.push({ at: t, purpose });
      return { granted: true };
    },
  };
  return { db, starts, now: () => t, sleep: async (ms: number) => { t += ms; } };
}

test('awaitProviderSlot waits exactly as the scheduler says; gives up (SLOT_DEADLINE) rather than exceed the allowed wait; refuses without the lease', async () => {
  const v = virtualScheduler(3, 60_000);
  for (let i = 0; i < 3; i++) await awaitProviderSlot(v.db, 'h', 'ESTIMATE', 0, v.sleep, v.now);
  expect(v.now()).toBe(0);
  await awaitProviderSlot(v.db, 'h', 'GENERATE', 70_000, v.sleep, v.now);
  expect(v.now()).toBe(60_001); // the 4th start waited for the first to leave the window
  const full = virtualScheduler(3, 60_000);
  for (let i = 0; i < 3; i++) await awaitProviderSlot(full.db, 'h', 'ESTIMATE', 0, full.sleep, full.now);
  await expect(awaitProviderSlot(full.db, 'h', 'GENERATE', 1000, full.sleep, full.now)).rejects.toEqual(new SlotUnavailable('SLOT_DEADLINE'));
  expect(full.starts).toHaveLength(3); // nothing admitted, nothing sent
  const refusing: CapacityDb = { ...v.db, schedule: async () => { throw new DbError('LEASE_NOT_HELD'); } };
  await expect(awaitProviderSlot(refusing, 'h', 'ESTIMATE', 60_000, v.sleep, v.now)).rejects.toEqual(new SlotUnavailable('SLOT_REFUSED'));
});

test('the pipeline schedules all four Kimi request starts (count, call, count, call) in order and still completes inside its deadline', async () => {
  const v = virtualScheduler(3, 60_000);
  const db = new FakeDb(await manifest());
  const inner = new FakeProvider({ ANALYST: ok(analystAnswer()) as never, REVIEWER: ok(reviewAnswer('UPHOLD_WITH_CONCERNS')) as never });
  const provider = withProviderSlots(inner, v.db, 'analysis:t', v.sleep, v.now);
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider, logger: new MemoryLogger(),
    config: { ...CONFIG, deadlineMs: 130_000, completionReserveMs: 15_000, now: v.now } });
  expect(r).toMatchObject({ outcome: 'COMPLETED' });
  expect(v.starts.map((s) => s.purpose)).toEqual(['ESTIMATE', 'GENERATE', 'ESTIMATE', 'GENERATE']);
  expect(v.starts[3].at - v.starts[0].at).toBeGreaterThanOrEqual(60_000); // 3 per rolling minute, estimates counted
  expect(inner.requests).toHaveLength(2);
});

test('the wait happens BEFORE the provider timer: a 60 s wait does not consume the reviewer call timeout', async () => {
  const v = virtualScheduler(3, 60_000);
  const db = new FakeDb(await manifest());
  const inner = new FakeProvider({ ANALYST: ok(analystAnswer()) as never, REVIEWER: ok(reviewAnswer('UPHOLD_WITH_CONCERNS')) as never });
  const provider = withProviderSlots(inner, v.db, 'analysis:t', v.sleep, v.now);
  // reviewer call timeout 200 ms (CONFIG) — far below the 60 s virtual wait: if the wait were inside the timer it would time out
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider, logger: new MemoryLogger(),
    config: { ...CONFIG, deadlineMs: 130_000, completionReserveMs: 15_000, now: v.now } });
  expect(r.code).not.toMatch(/TIMEOUT/);
  expect(r.outcome).toBe('COMPLETED');
});

test('a start that cannot be admitted before the deadline: nothing is sent, usage reported as 0/0, the run fails cleanly', async () => {
  const v = virtualScheduler(3, 60_000);
  // the window is already full (another holder's starts just now): the reviewer's call would have to wait past the deadline
  const db = new FakeDb(await manifest());
  const inner = new FakeProvider({ ANALYST: ok(analystAnswer()) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  const provider = withProviderSlots(inner, v.db, 'analysis:t', v.sleep, v.now);
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider, logger: new MemoryLogger(),
    config: { ...CONFIG, deadlineMs: 70_000, completionReserveMs: 15_000, now: v.now } });
  expect(r.outcome).toBe('FAILED');
  expect(r.code).toMatch(/^(PROVIDER_SLOT_UNAVAILABLE_REVIEWER|DEADLINE_REVIEWER)$/);
  expect(inner.requests.map((x) => x.role)).toEqual(['ANALYST']); // the reviewer generation request was never sent
  expect(db.calls).toContain('usage:REVIEWER:0:0');
});

test('a refused slot (lease lost) before the analyst call: no generation request, zero usage, FAILED', async () => {
  const db = new FakeDb(await manifest());
  const inner = new FakeProvider({ ANALYST: ok(analystAnswer()) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  const lost: CapacityDb = { acquire: async () => ({ granted: true }), release: async () => {}, schedule: async () => { throw new DbError('LEASE_NOT_HELD'); } };
  const provider = withProviderSlots(inner, lost, 'analysis:t', async () => {}, () => 0);
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider, logger: new MemoryLogger(), config: { ...CONFIG, now: () => 0 } });
  expect(r).toMatchObject({ outcome: 'FAILED', code: 'PROVIDER_SLOT_UNAVAILABLE_ANALYST' });
  expect(inner.requests).toHaveLength(0);
  expect(db.calls).toContain('usage:ANALYST:0:0');
});

// ---------------------------------------------------------------- A. evidence freshness (load time + before each dispatch)
test('freshness: stale at load time → refused before any reservation or provider request', async () => {
  const db = new FakeDb(await manifest());
  db.freshness = () => ({ current: false, reason: 'TRANSCRIPT_HEAD_CHANGED' });
  const inner = new FakeProvider({ ANALYST: ok(analystAnswer()) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider: inner, logger: new MemoryLogger(), config: CONFIG });
  expect(r).toMatchObject({ outcome: 'FAILED', code: 'STALE_EVIDENCE' });
  expect(inner.requests).toHaveLength(0);
  expect(db.calls.some((c) => c.startsWith('reserve'))).toBe(false);
});

test('freshness: evidence changes after the analyst call → the reviewer is never dispatched; checked before every dispatch', async () => {
  const db = new FakeDb(await manifest());
  db.freshness = (n) => (n <= 2 ? { current: true, reason: null } : { current: false, reason: 'EVIDENCE_VERSION_CHANGED' });
  const inner = new FakeProvider({ ANALYST: ok(analystAnswer()) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider: inner, logger: new MemoryLogger(), config: CONFIG });
  expect(r).toMatchObject({ outcome: 'FAILED', code: 'STALE_EVIDENCE' });
  expect(inner.requests.map((x) => x.role)).toEqual(['ANALYST']);
  expect(db.freshnessCalls).toBe(3); // load, before the analyst dispatch, before the reviewer dispatch
  expect(db.calls.filter((c) => c.startsWith('dispatch'))).toEqual(['dispatch:ANALYST']);
});

test('freshness unknown (database error) fails closed before spending', async () => {
  const db = new FakeDb(await manifest());
  db.evidenceCurrent = async () => { throw new DbError('NETWORK_ERROR'); };
  const inner = new FakeProvider({ ANALYST: ok(analystAnswer()) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider: inner, logger: new MemoryLogger(), config: CONFIG });
  expect(r).toMatchObject({ outcome: 'FAILED', code: 'EVIDENCE_FRESHNESS_UNKNOWN' });
  expect(inner.requests).toHaveLength(0);
});
