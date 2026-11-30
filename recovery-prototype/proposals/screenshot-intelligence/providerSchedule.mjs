// PROPOSAL MODEL — offline simulation only; not runtime code and not imported by any function.
// Purpose (architect correction 1): show whether the EXISTING analysis pipeline (unchanged prompts, unchanged
// timeouts, token estimation kept) can finish inside its 130 s deadline when every Kimi request — including the
// token-estimate requests — is scheduled by a provider-wide rule shared with screenshot extraction.
//
// The timeline mirrors supabase/functions/_shared/analysis-pipeline/pipeline.ts:
//   reserve → [ANALYST] dispatch record → count (timer min(10 s, left)) → call (timeout min(analystCap, left − keep) − …)
//          → [REVIEWER] dispatch record → count → call (timeout min(reviewerCap, left)) → completion (needs left ≥ 0)
// where left = deadline − elapsed − completionReserve and keep = reviewerReserve for the analyst call.
//
// placement 'inside': the scheduler waits INSIDE provider.count/call, i.e. after the pipeline started its timer
//   (what happens if only the provider wrapper changes).
// placement 'before': the pipeline awaits the scheduler slot BEFORE it computes the timer (a small pipeline change).

/** Earliest start ≥ t allowed by the rule, given earlier starts (sorted ascending, may include other holders). */
export function nextStart(t, starts, rule) {
  if (rule.kind === 'fixed') {
    const last = starts.length ? starts[starts.length - 1] : -Infinity;
    return Math.max(t, last + rule.intervalS);
  }
  // rolling window: at most rule.max starts in any rule.windowS seconds (half-open), and ≥ rule.gapS apart
  let s = Math.max(t, starts.length ? starts[starts.length - 1] + rule.gapS : t);
  for (;;) {
    const inWin = starts.filter((x) => x > s - rule.windowS && x <= s);
    if (inWin.length < rule.max) return s;
    s = inWin[inWin.length - rule.max] + rule.windowS + 1e-3;
  }
}

/**
 * One analysis run. p: { deadlineS, completionReserveS, analystCapS, reviewerCapS, reviewerReserveS, countTimeoutS,
 * preS (auth, evidence, reservation, terms, dispatch before the first request), stepS (local work between steps),
 * countS, analystS, reviewerS, history (earlier provider starts, negative times), rule, placement }.
 * Returns { ok, failure?, margins: {...}, starts, endS }.
 */
export function simulateAnalysis(p) {
  const B = p.deadlineS - p.completionReserveS; // the pipeline's usable budget
  const starts = [...(p.history ?? [])].sort((a, b) => a - b);
  const margins = {};
  let t = p.preS;
  const fail = (failure) => ({ ok: false, failure, margins, starts: starts.filter((x) => x >= 0), endS: t });

  const request = (label, timerCap, keep, durationS) => {
    // the pipeline checks the deadline and computes its timer, then calls the provider
    const leftAtTimer = B - t;
    if (leftAtTimer < 1 + keep) return `DEADLINE_${label}`;
    const s = nextStart(t, starts, p.rule);
    const wait = s - t;
    let timer;
    if (p.placement === 'before') {
      const left = B - s;
      if (left < 1 + keep) return `DEADLINE_${label}`;
      timer = Math.min(timerCap, left - keep);
    } else {
      timer = Math.min(timerCap, leftAtTimer - keep);
    }
    const used = (p.placement === 'before' ? 0 : wait) + durationS;
    margins[label] = +(timer - used).toFixed(3);
    starts.push(s);
    if (used > timer) return `TIMEOUT_${label}`;
    t = s + durationS;
    return null;
  };

  let f = request('ANALYST_COUNT', p.countTimeoutS, 0, p.countS); if (f) return fail(f);
  t += p.stepS;
  f = request('ANALYST_CALL', p.analystCapS, p.reviewerReserveS, p.analystS); if (f) return fail(f);
  t += p.stepS * 2; // parse + dispatch record
  f = request('REVIEWER_COUNT', p.countTimeoutS, 0, p.countS); if (f) return fail(f);
  t += p.stepS;
  f = request('REVIEWER_CALL', p.reviewerCapS, 0, p.reviewerS); if (f) return fail(f);
  t += p.stepS;
  margins.BEFORE_COMPLETION = +(B - t).toFixed(3);
  if (B - t < 0) return fail('DEADLINE_BEFORE_COMPLETION');
  return { ok: true, margins, starts: starts.filter((x) => x >= 0), endS: +t.toFixed(3) };
}

export const RULES = {
  fixed25: { kind: 'fixed', intervalS: 25 },
  // the verified Tier 0 limit itself: 3 request starts per rolling 60 s, one request at a time (the lease)
  window3per60: { kind: 'window', max: 3, windowS: 60, gapS: 1 },
};

/** Measured envelope (handler.ts comment: paid-diagnose, 28 Nov 2026) and a +20 % stress envelope. */
export const MEASURED = { analystS: [32.7, 53.9], reviewerS: [7.6, 19.3] };

export function grid(base, { analyst, reviewer, counts = [0.3, 1, 3], pres = [2, 3, 5] }) {
  const out = [];
  const steps = (a, b, n = 5) => Array.from({ length: n }, (_, i) => +(a + ((b - a) * i) / (n - 1)).toFixed(2));
  for (const analystS of steps(...analyst)) for (const reviewerS of steps(...reviewer)) for (const countS of counts) for (const preS of pres) {
    out.push({ analystS, reviewerS, countS, preS, r: simulateAnalysis({ ...base, analystS, reviewerS, countS, preS }) });
  }
  return out;
}

export function summary(rows) {
  const failed = rows.filter((x) => !x.r.ok);
  let min = Infinity; let worst = null;
  for (const x of rows) for (const [k, v] of Object.entries(x.r.margins)) if (v < min) { min = v; worst = { ...x, at: k }; }
  return { cases: rows.length, failed: failed.length, failures: [...new Set(failed.map((x) => x.r.failure))], minMarginS: +min.toFixed(3),
    worst: worst && { analystS: worst.analystS, reviewerS: worst.reviewerS, countS: worst.countS, preS: worst.preS, at: worst.at } };
}
