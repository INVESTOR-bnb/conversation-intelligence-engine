// The central Kimi rate limiter (benchmarks/screenshot-extraction/ratelimit.mjs) on a simulated clock: 25 s floor,
// one request in flight, at most 3 starts in any 60 s (Tier 0: 3 requests per minute), limits from the verified file.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ES module without type declarations
import { HARD_MIN_INTERVAL_MS, intervalFromLimits, maxStartsInWindow, RateLimiter, virtualClock } from '../../benchmarks/screenshot-extraction/ratelimit.mjs';

const LIMITS = JSON.parse(readFileSync(fileURLToPath(new URL('../../benchmarks/screenshot-extraction/kimi-account-limits.json', import.meta.url)), 'utf8'));

test('the verified account limits (Tier 0: concurrency 1, 3 RPM, 500k TPM, 1.5M TPD) give a 25 s interval', () => {
  expect(LIMITS).toMatchObject({ verified: true, tier: 'Tier 0', concurrency: 1, requests_per_minute: 3, tokens_per_minute: 500000, tokens_per_day: 1500000, auto_recharge: false });
  expect(intervalFromLimits(LIMITS, 8000)).toBe(25_000);
  expect(intervalFromLimits({ ...LIMITS, requests_per_minute: 2 }, 8000)).toBe(37_500); // 60/2 × 1.25
  expect(intervalFromLimits({ ...LIMITS, tokens_per_minute: 10_000 }, 8000)).toBe(60_000); // tokens can lengthen it
  expect(intervalFromLimits({ ...LIMITS, verified: false }, 8000)).toBeNull();
  expect(intervalFromLimits({ ...LIMITS, concurrency: 2 }, 8000)).toBeNull();
  expect(() => new RateLimiter({ intervalMs: 10_000 })).toThrow(/floor/);
  expect(HARD_MIN_INTERVAL_MS).toBe(25_000);
});

test('sequential requests start at least 25 s apart and never more than 3 in any 60 s window', async () => {
  const clock = virtualClock(0); const lim = new RateLimiter({ intervalMs: 25_000, clock });
  for (let i = 0; i < 10; i++) await lim.run(async () => { await clock.sleep(1_000); }); // each request takes 1 s
  expect(lim.starts).toEqual([0, 25_000, 50_000, 75_000, 100_000, 125_000, 150_000, 175_000, 200_000, 225_000]);
  expect(maxStartsInWindow(lim.starts)).toBe(3);
});

test('concurrency 1: requests issued at the same moment run one at a time; a slow request delays the next start', async () => {
  const clock = virtualClock(0); const lim = new RateLimiter({ intervalMs: 25_000, clock });
  let inFlight = 0; let maxInFlight = 0;
  const work = (ms: number) => lim.run(async () => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await clock.sleep(ms); inFlight--; return clock.now(); });
  const ends = await Promise.all([work(40_000), work(1_000), work(1_000)]);
  expect(maxInFlight).toBe(1);
  expect(lim.starts).toEqual([0, 40_000, 65_000]); // the second waits for the slow first one to finish
  expect(ends).toEqual([40_000, 41_000, 66_000]);
});

test('a failed request (e.g. HTTP 429) still holds its slot: the next request waits the full interval', async () => {
  const clock = virtualClock(0); const lim = new RateLimiter({ intervalMs: 25_000, clock });
  await expect(lim.run(async () => { throw new Error('429'); })).rejects.toThrow('429');
  await lim.run(async () => undefined);
  expect(lim.starts).toEqual([0, 25_000]);
});
