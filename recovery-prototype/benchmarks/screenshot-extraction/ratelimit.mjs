// Central rate limiter for EVERY Kimi API request the harness makes (model list, token estimates, chat
// completions): Kimi's documentation does not exempt the token-estimate endpoint from rate limits, so it is counted.
//   * concurrency 1: one request in flight at a time (a queue; the next starts only after the previous resolved);
//   * a minimum interval between request STARTS, never below HARD_MIN_INTERVAL_MS (25 s): with Tier 0's 3 requests
//     per minute this allows at most 3 starts in any 60-second window (t, t+25, t+50; the 4th at t+75);
//   * tokens per minute and per day from the verified account limits can only lengthen the interval or refuse.
// The clock is injectable so tests can run hours of simulated time in milliseconds.
export const HARD_MIN_INTERVAL_MS = 25_000;

export const realClock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
export function virtualClock(start = 0) {
  const c = { t: start, now: () => c.t, sleep: async (ms) => { c.t += Math.max(0, ms); } };
  return c;
}

/** Interval between request starts from verified limits; null when the limits are not verified. */
export function intervalFromLimits(limits, tokensPerRequest = 0) {
  if (!limits?.verified || !(limits.requests_per_minute > 0) || !(limits.tokens_per_minute > 0)) return null;
  if (Number(limits.concurrency) !== 1) return null; // the harness only supports concurrency 1
  const f = Math.max(1, Number(limits.safety_factor) || 1);
  return Math.ceil(Math.max(HARD_MIN_INTERVAL_MS, Number(limits.min_interval_ms) || 0,
    (60_000 / limits.requests_per_minute) * f, ((tokensPerRequest * 60_000) / limits.tokens_per_minute) * f));
}

export class RateLimiter {
  #clock; #interval; #last = null; #queue = Promise.resolve(); #starts = [];
  constructor({ intervalMs, clock = realClock }) {
    if (!(intervalMs >= HARD_MIN_INTERVAL_MS)) throw new Error(`interval below the ${HARD_MIN_INTERVAL_MS} ms floor`);
    this.#interval = intervalMs; this.#clock = clock;
  }
  get starts() { return [...this.#starts]; }
  get intervalMs() { return this.#interval; }
  /** Runs fn when allowed: after every earlier request has finished and the interval since the last start has passed. */
  run(fn) {
    const p = this.#queue.then(async () => {
      if (this.#last !== null) {
        const wait = this.#last + this.#interval - this.#clock.now();
        if (wait > 0) await this.#clock.sleep(wait);
      }
      this.#last = this.#clock.now(); this.#starts.push(this.#last);
      return fn(this.#last);
    });
    this.#queue = p.catch(() => {}); // a failed request still holds its slot; the queue continues
    return p;
  }
}

/** Largest number of starts in any window of windowMs (for tests and reports). */
export function maxStartsInWindow(starts, windowMs = 60_000) {
  let best = 0;
  for (let i = 0; i < starts.length; i++) { let n = 0; for (let j = i; j < starts.length && starts[j] - starts[i] < windowMs; j++) n++; best = Math.max(best, n); }
  return best;
}
