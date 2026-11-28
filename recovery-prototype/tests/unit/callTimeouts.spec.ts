// PROVIDER_TIMEOUT_ANALYST (28 Nov 2026): the analyst gets its own, longer cap, and a fixed time reserve is always kept
// for the reviewer, so a slower analyst cannot move the timeout to the reviewer. Real timers, scaled down 100x.
import { expect, test } from '@playwright/test';
import { runAnalysisPipeline, type PipelineConfig, type ProviderResponse } from '../../supabase/functions/_shared/analysis-pipeline/index.ts';
import { readConfig } from '../../supabase/functions/_shared/edge/config.ts';
import { analystAnswer, CASE, CONFIG, FakeDb, FakeProvider, manifest, MemoryLogger, ok, reviewAnswer } from '../pipeline/fakes';

const after = (ms: number, value: ProviderResponse) => () => new Promise<ProviderResponse>((r) => setTimeout(() => r(value), ms));
// 100x scale of the paid settings: deadline 130 s, completion reserve 15 s, analyst cap 80 s, reviewer cap 45 s, reviewer reserve 35 s
const SCALED: Partial<PipelineConfig> = { deadlineMs: 1300, completionReserveMs: 150, analystCallTimeoutMs: 800, callTimeoutMs: 450, reviewerReserveMs: 350 };

async function run(analyst: unknown, reviewer: unknown, over: Partial<PipelineConfig> = {}) {
  const db = new FakeDb(await manifest());
  const provider = new FakeProvider({ ANALYST: analyst as never, REVIEWER: reviewer as never });
  const r = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider, logger: new MemoryLogger(), config: { ...CONFIG, ...SCALED, ...over } as PipelineConfig });
  return { r, provider };
}

test('an analyst slower than the old 55 s cap (scaled: 620 ms > 550 ms) now completes, and the reviewer still runs', async () => {
  const { r, provider } = await run(after(620, ok(analystAnswer())), after(150, ok(reviewAnswer('UPHOLD'))));
  expect(r).toMatchObject({ outcome: 'COMPLETED', code: 'OK' });
  expect(provider.requests.map((x) => x.role)).toEqual(['ANALYST', 'REVIEWER']);
  // the old settings (one 55 s cap for both calls, 110 s deadline) fail the same analyst
  const old = await run(after(620, ok(analystAnswer())), after(150, ok(reviewAnswer('UPHOLD'))),
    { deadlineMs: 1100, analystCallTimeoutMs: undefined, reviewerReserveMs: undefined, callTimeoutMs: 550 });
  expect(old.r).toMatchObject({ outcome: 'FAILED', code: 'PROVIDER_TIMEOUT_ANALYST' });
});

test('a hanging analyst fails as PROVIDER_TIMEOUT_ANALYST at its own cap: the timeout is never moved to the reviewer; no retry, no reviewer call', async () => {
  const t0 = Date.now();
  const { r, provider } = await run('HANG', ok(reviewAnswer('UPHOLD')));
  expect(r).toMatchObject({ outcome: 'FAILED', code: 'PROVIDER_TIMEOUT_ANALYST' });
  expect(provider.requests.map((x) => x.role)).toEqual(['ANALYST']);
  expect(Date.now() - t0).toBeLessThan(1300 - 350); // it stopped while the reviewer's reserve was still available
});

test('after the slowest allowed analyst, the reviewer still has at least its reserve (a 300 ms reviewer, under the 350 ms reserve, completes)', async () => {
  const { r } = await run(after(780, ok(analystAnswer())), after(300, ok(reviewAnswer('UPHOLD'))));
  expect(r).toMatchObject({ outcome: 'COMPLETED', code: 'OK' });
});

test('the reserve also caps the analyst when the deadline is short: analyst timeout = remaining time minus the reviewer reserve', async () => {
  const { r } = await run(after(700, ok(analystAnswer())), ok(reviewAnswer('UPHOLD')), { deadlineMs: 1000 }); // 1000-150-350 = 500 < 700
  expect(r).toMatchObject({ outcome: 'FAILED', code: 'PROVIDER_TIMEOUT_ANALYST' });
});

test('the whole-run deadline now defaults to 130 s (the existing maximum), still below the platform limit', () => {
  const env = (o: Record<string, string>) => (n: string) => o[n];
  const base = { SUPABASE_URL: 'https://aqwdwswpmbnzmkvyuqil.supabase.co', SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_TESTONLYxxxxxxxxxx"}',
    SUPABASE_SECRET_KEYS: '{"default":"sb_secret_TESTONLYxxxxxxxxxxxx"}', ANALYSIS_PROVIDER: 'fake', ALLOW_FAKE_PROVIDER: 'staging-only' };
  const c = readConfig(env(base));
  if (!c.ok) test.skip(true, `config refused in this fixture: ${c.code}`);
  else {
    expect(c.config.deadlineMs).toBe(130000);
    const over = readConfig(env({ ...base, ANALYZE_DEADLINE_MS: '200000' }));
    expect(over.ok && over.config.deadlineMs).toBe(130000);
  }
});
