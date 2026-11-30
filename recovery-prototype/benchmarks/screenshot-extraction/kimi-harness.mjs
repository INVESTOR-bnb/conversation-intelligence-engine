#!/usr/bin/env node
// Isolated Kimi vision harness (version 2, after run 53): synthetic screenshots only; started only by the protected
// workflow targets paid-vision-capability / paid-vision-benchmark (environment staging-paid, Kimi key only).
//
//   node kimi-harness.mjs capability | benchmark
//
// Safeguards, in order, all before any paid request unless stated:
//   1. Ledger (spend-ledger.json, changed only by reviewed commits): one ACTIVE authorisation {id, mode, cap_usd,
//      images}; cumulative budget: cap = min(authorisation cap, hard cap, total_budget_usd - sum of every recorded
//      run's actual_usd across all screenshot experiments).
//   2. Verified account limits (kimi-account-limits.json): no request while unverified or if concurrency is not 1.
//      Every Kimi request (model list, token estimates, chat completions) goes through ONE RateLimiter
//      (ratelimit.mjs): one request in flight, at least 25 s between request starts (Tier 0: 3 requests/minute),
//      longer if the tokens-per-minute limit requires it; the run's worst-case tokens must fit the daily limit.
//   3. Images validated server-side; benchmark inputs equal benchmark-freeze.json.
//   4. Continuation: preserved answers in results/checkpoints/*.jsonl whose inputs fingerprint equals the current one
//      are reused; those images are never requested again. A fingerprint mismatch is reported and never merged.
//   5. Durable one-time guard (runGuard.mjs) on the authorisation id; model listed.
//   6. Up-front reservation: the free token estimate for every image to be requested; worst case (estimate × 1.25 + 256
//      input, max_completion_tokens output) summed must fit the cap, otherwise refused with the largest stage that fits.
//   7. Per request: marker line first (synchronous), one request, no retry; then a CHECKPOINT (raw answer, usage,
//      latency, request id, or the safe error details) to the log AND the artifact file, before the next request.
//   8. A provider error, timeout, untrusted usage or output above the cap stops the run; it is charged at its worst case.
//      SIGINT/SIGTERM (cancel, timeout) writes the ledger record with any in-flight request at its worst case.
//   9. Accuracy is scored from all preserved answers: PASS only when every scenario is scored with zero critical
//      failures; INCOMPLETE when some are missing; FAIL on a critical failure or an invalid answer.
import { appendFileSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputsFingerprint, parseCheckpoints, usableCheckpoints, writeCheckpoint } from './checkpoint.mjs';
import { checkImage } from './imageCheck.mjs';
import { EXTRACT_PROMPT_VERSION, EXTRACT_SCHEMA, EXTRACT_SYSTEM, extractUser } from './prompt.mjs';
import { freezeDifferences } from './freeze.mjs';
import { checkOneTime, marker } from './runGuard.mjs';
import { intervalFromLimits, maxStartsInWindow, RateLimiter, realClock, virtualClock } from './ratelimit.mjs';
import { scoreCheckpoints } from './score-offline.mjs';
import { SCORING_POLICY } from './score.mjs';
import { KIMI } from '../../supabase/scripts/paid-staging.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MODEL = 'kimi-k3';
export const HARD_CAPS = Object.freeze({ capability: 0.10, benchmark: 0.90 });
export const MAX_OUT = Object.freeze({ capability: 4000, benchmark: 3000 });
export const CAPABILITY_SCENARIO = 'S02-dark-pidgin';
const PRICE_IN = KIMI.in / 1e6; const PRICE_OUT = KIMI.out / 1e6;
const TEST = process.env.RRE_HARNESS_TEST === '1';
const TIMEOUT_MS = { capability: 90_000, benchmark: 60_000 };

const out = [];
const secrets = [];
const redact = (s) => { let t = String(s); for (const v of secrets) if (v) t = t.split(v).join('[REDACTED]'); return t; };
const log = (s = '') => { const t = redact(s); writeSync(1, `${t}\n`); out.push(t); };
class Stop extends Error {}
const usd = (n) => `USD ${n.toFixed(4)}`;
const tok = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const safeId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(v) ? v : null);
const safeWord = (v) => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(v) ? v : null);
const testUrl = (v) => (TEST && v && /^http:\/\/127\.0\.0\.1:\d+$/.test(v) ? v : null);
const kimiBase = () => testUrl(process.env.KIMI_BASE_URL) ?? 'https://api.moonshot.ai';
const githubBase = () => testUrl(process.env.GITHUB_API_URL_TEST) ?? 'https://api.github.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const worstCase = (est, mode) => (Math.ceil(est * 1.25) + 256) * PRICE_IN + MAX_OUT[mode] * PRICE_OUT;

const VIRTUAL = TEST && process.env.RRE_TEST_VIRTUAL_CLOCK === '1';
async function api(path, { method = 'GET', body, timeoutMs = 20_000, at = null } = {}) {
  let res;
  try {
    res = await fetch(`${kimiBase()}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${process.env.KIMI_API_KEY}`, ...(body ? { 'content-type': 'application/json' } : {}),
        ...(VIRTUAL && at !== null ? { 'x-rre-virtual-time': String(at) } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    return { ok: false, status: 0, kind: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'CONNECTION' };
  }
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  const err = json && typeof json === 'object' && json.error && typeof json.error === 'object' ? json.error : null;
  const retry = res.headers.get('retry-after');
  return { ok: res.ok, status: res.status, json, requestId: safeId(res.headers.get('x-request-id')),
    error: res.ok ? null : { http: res.status, type: safeWord(err?.type), code: safeWord(typeof err?.code === 'number' ? String(err.code) : err?.code),
      retry_after: retry && /^\d{1,6}$/.test(retry) ? Number(retry) : null } };
}

const unwrap = (c) => { const t = String(c ?? '').replace(/^﻿/, '').trim(); const m = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(t); return m ? m[1] : t; };

/** The active authorisation and the cap left in the cumulative screenshot-experiment budget. */
export function ledgerPermission(ledger, mode) {
  const runs = Array.isArray(ledger?.runs) ? ledger.runs : [];
  const committed = +runs.reduce((n, r) => n + (Number(r.actual_usd) || 0), 0).toFixed(6);
  const total = Number(ledger?.total_budget_usd);
  if (!(total > 0)) return { ok: false, reason: 'no total budget in the ledger' };
  const remaining = +(total - committed).toFixed(6);
  const a = ledger.active_authorization;
  if (!a || typeof a !== 'object') return { ok: false, reason: 'no active authorisation in the ledger', committed, remaining };
  if (a.mode !== mode) return { ok: false, reason: `the active authorisation is for ${a.mode}, not ${mode}`, committed, remaining };
  if ((ledger.consumed_authorizations ?? []).some((c) => c.id === a.id)) return { ok: false, reason: `authorisation ${a.id} is already consumed`, committed, remaining };
  if (mode === 'benchmark' && !runs.some((r) => r.mode === 'capability' && r.technical_result === 'PASS')) return { ok: false, reason: 'the benchmark needs a recorded capability PASS first' };
  const cap = +Math.min(Number(a.cap_usd) || 0, HARD_CAPS[mode], remaining).toFixed(6);
  if (!(cap > 0)) return { ok: false, reason: `no budget left (committed ${committed} of ${total})`, committed, remaining };
  return { ok: true, authorization: a.id, cap, images: Array.isArray(a.images) ? a.images : null, committed, remaining };
}

/** Interval between Kimi request starts from VERIFIED limits (never below 25 s); null when unverified. */
export const pacingMs = intervalFromLimits;

/** Largest prefix of the planned images whose summed worst case fits the cap (for staged execution). */
export function largestStage(worsts, cap) {
  let sum = 0; let k = 0;
  for (const w of worsts) { if (sum + w > cap) break; sum += w; k++; }
  return { images: k, worst_usd: +sum.toFixed(6) };
}

async function main() {
  const mode = process.argv[2];
  if (!['capability', 'benchmark'].includes(mode ?? '')) { console.error('usage: kimi-harness.mjs capability|benchmark'); return 2; }
  const key = process.env.KIMI_API_KEY ?? '';
  if (!key) { console.error('refused: KIMI_API_KEY is not set'); return 2; }
  secrets.push(key);
  const ledgerFile = (TEST && process.env.RRE_LEDGER_FILE) || join(HERE, 'spend-ledger.json');
  const limitsFile = (TEST && process.env.RRE_LIMITS_FILE) || join(HERE, 'kimi-account-limits.json');
  const prevDir = (TEST && process.env.RRE_CHECKPOINT_DIR) || join(HERE, 'results', 'checkpoints');
  const cpFile = process.env.RRE_CHECKPOINT_FILE || null;
  const timeoutMs = (TEST && Number(process.env.RRE_TEST_TIMEOUT_MS)) || TIMEOUT_MS[mode];
  const s = { mode, model: MODEL, prompt_version: EXTRACT_PROMPT_VERSION, scoring_policy: SCORING_POLICY, commit: process.env.GITHUB_SHA ?? null,
    run_id: process.env.GITHUB_RUN_ID ?? null, authorization: null, calls: 0, successful: 0, prompt_tokens: 0, completion_tokens: 0,
    reported_usage_usd: 0, worst_case_charged_usd: 0, actual_usd: 0, images_completed: [], images_failed: [], images_reused: [],
    technical_result: 'FAIL', accuracy_result: 'NOT_RUN', result: 'FAIL', stop: null };
  let inFlight = null; let finished = false; let limiterRef = null;
  const finish = () => {
    if (finished) return; finished = true;
    if (inFlight) { s.worst_case_charged_usd += inFlight.worst; s.images_failed.push({ image: inFlight.image, error: 'INTERRUPTED' }); inFlight = null; }
    s.actual_usd = +(s.reported_usage_usd + s.worst_case_charged_usd).toFixed(6);
    s.reported_usage_usd = +s.reported_usage_usd.toFixed(6); s.worst_case_charged_usd = +s.worst_case_charged_usd.toFixed(6);
    s.date = new Date().toISOString().slice(0, 10);
    if (limiterRef) { s.kimi_requests = limiterRef.starts.length; s.max_kimi_requests_in_60s = maxStartsInWindow(limiterRef.starts); s.interval_ms = limiterRef.intervalMs; }
    log(`RESULT: technical ${s.technical_result}, accuracy ${s.accuracy_result} — ${s.calls} paid request(s), ${usd(s.actual_usd)} (${usd(s.reported_usage_usd)} reported usage + ${usd(s.worst_case_charged_usd)} worst case for failed/interrupted)`);
    log(`LEDGER_RECORD ${JSON.stringify(s)}`);
    const f = process.env.GITHUB_STEP_SUMMARY;
    if (f) { try { appendFileSync(f, `\n\`\`\`\n${out.join('\n')}\n\`\`\`\n`); } catch { /* optional */ } }
  };
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { s.stop = `interrupted by ${sig}`; finish(); process.exit(143); });

  const newRecords = [];
  let fingerprint = null; let reused = []; let plannedFiles = null;
  try {
    log(`== Kimi vision harness v2: ${mode} (synthetic screenshots only; no Supabase, no analysis)`);
    const perm = ledgerPermission(JSON.parse(readFileSync(ledgerFile, 'utf8')), mode);
    if (!perm.ok) throw new Stop(perm.reason);
    s.authorization = perm.authorization;
    log(`cumulative screenshot budget: committed ${usd(perm.committed)}, remaining ${usd(perm.remaining)}; this run's cap ${usd(perm.cap)} (authorisation ${perm.authorization})`);
    const limits = JSON.parse(readFileSync(limitsFile, 'utf8'));
    if (intervalFromLimits(limits, 8000) === null) throw new Stop('Kimi account limits are not verified or concurrency is not 1 (kimi-account-limits.json); no request is sent');
    const limiter = new RateLimiter({ intervalMs: intervalFromLimits(limits, 8000), clock: VIRTUAL ? virtualClock(1_700_000_000_000) : realClock });
    limiterRef = limiter;
    const kimi = (path, opts = {}) => limiter.run((at) => api(path, { ...opts, at }));
    log(`rate limiter: ${limiter.intervalMs} ms between Kimi request starts, one at a time (verified ${limits.tier ?? ''} limits: ${limits.requests_per_minute} requests/min, ${limits.tokens_per_minute} tokens/min, ${limits.tokens_per_day ?? '?'} tokens/day)`);

    // images: the authorisation's list (or every image of the mode), validated and frozen
    const set = mode === 'capability' ? [CAPABILITY_SCENARIO] : JSON.parse(readFileSync(join(HERE, 'benchmark-set.json'), 'utf8')).scenarios;
    const truths = set.map((id) => JSON.parse(readFileSync(join(HERE, 'scenarios', `${id}.json`), 'utf8')));
    const all = truths.flatMap((t) => t.images.map((im) => ({ truth: t, image: im })));
    if (perm.images && perm.images.some((f) => !all.some((w) => w.image.file === f))) throw new Stop('the authorisation names an image outside the frozen set');
    const planned = perm.images ? all.filter((w) => perm.images.includes(w.image.file)) : all;
    plannedFiles = planned.map((w) => w.image.file);
    for (const w of planned) {
      w.bytes = readFileSync(join(HERE, w.image.file)); w.check = checkImage(w.bytes, w.image.sha256);
      if (!w.check.ok) throw new Stop(`image ${w.image.file} refused before any request: ${w.check.reason}`);
    }
    log(`PASS  ${planned.length} planned image(s) validated server-side (structure, dimensions, size, SHA-256)`);
    const diffs = freezeDifferences();
    if (diffs.length) throw new Stop(`inputs differ from benchmark-freeze.json: ${diffs.slice(0, 5).join(', ')}`);
    fingerprint = inputsFingerprint();
    log(`PASS  frozen inputs: prompt ${EXTRACT_PROMPT_VERSION}, scoring ${SCORING_POLICY}; inputs fingerprint ${fingerprint.slice(0, 16)}…`);

    // continuation: reuse preserved answers with the same inputs fingerprint
    let prev = [];
    try { prev = readdirSync(prevDir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => parseCheckpoints(readFileSync(join(prevDir, f), 'utf8'))); } catch { prev = []; }
    const { byImage, rejected } = usableCheckpoints(prev, fingerprint);
    for (const r of rejected) log(`NOTE  preserved answer for ${r.image} not used: ${r.reason}`);
    reused = [...byImage.values()];
    const todo = planned.filter((w) => !byImage.has(w.image.file));
    s.images_reused = planned.filter((w) => byImage.has(w.image.file)).map((w) => w.image.file);
    if (s.images_reused.length) log(`PASS  ${s.images_reused.length} image(s) already preserved with identical inputs; not requested again`);
    if (!todo.length) log('nothing left to request');

    if (todo.length) {
      const guard = await checkOneTime({ mode, authorization: perm.authorization, baseUrl: githubBase() });
      if (!guard.ok) throw new Stop(`one-time guard: ${guard.reason}`);
      log(`PASS  one-time guard: authorisation ${perm.authorization} unused in ${guard.checkedRuns} earlier run(s); attempt 1; no harness running elsewhere`);
      const models = await kimi('/v1/models');
      if (!(models.ok && Array.isArray(models.json?.data) && models.json.data.some((m) => m?.id === MODEL))) throw new Stop(`model ${MODEL} is not listed by /v1/models (HTTP ${models.status})`);
      log(`PASS  model ${MODEL} is listed by /v1/models`);

      // up-front reservation from free estimates (rate-limited like every Kimi request)
      for (const w of todo) {
        w.messages = [{ role: 'system', content: EXTRACT_SYSTEM }, { role: 'user', content: [
          { type: 'image_url', image_url: { url: `data:${w.check.mime};base64,${Buffer.from(w.bytes).toString('base64')}` } }, { type: 'text', text: extractUser(w.image.position) }] }];
        const est = await kimi('/v1/tokenizers/estimate-token-count', { method: 'POST', body: { model: MODEL, messages: w.messages } });
        w.est = tok(est.json?.data?.total_tokens);
        if (!est.ok || !w.est) throw new Stop(`token estimate unavailable for ${w.image.file} (HTTP ${est.status}${est.error?.type ? ` ${est.error.type}` : ''}); no paid request sent`);
        w.worst = worstCase(w.est, mode);
      }
      const reserve = +todo.reduce((n, w) => n + w.worst, 0).toFixed(6);
      if (reserve > perm.cap) {
        const st = largestStage(todo.map((w) => w.worst), perm.cap);
        throw new Stop(`worst-case reservation ${usd(reserve)} for ${todo.length} image(s) exceeds the cap ${usd(perm.cap)}; staged execution: the first ${st.images} image(s) fit (${usd(st.worst_usd)}); no paid request sent`);
      }
      log(`PASS  up-front reservation ${usd(reserve)} for ${todo.length} image(s) fits the cap ${usd(perm.cap)}`);
      const dayTokens = todo.reduce((n, w) => n + w.est + Math.ceil(w.est * 1.25) + 256 + MAX_OUT[mode], 0);
      if (limits.tokens_per_day > 0 && dayTokens > limits.tokens_per_day) throw new Stop(`worst-case tokens ${dayTokens} exceed the daily limit ${limits.tokens_per_day}; no paid request sent`);
      log(`PASS  worst-case tokens ${dayTokens} within the daily limit ${limits.tokens_per_day ?? 'n/a'}; ${todo.length} paid request(s) ≈ ${Math.ceil(((2 * todo.length) * limiter.intervalMs) / 60000)} min of pacing`);

      for (const w of todo) {
        const res = await limiter.run((at) => {
          inFlight = { image: w.image.file, worst: w.worst };
          writeSync(1, `${marker(mode, perm.authorization)} image=${w.image.file} worst_case_usd=${w.worst.toFixed(4)}\n`);
          w.t0 = Date.now();
          return api('/v1/chat/completions', { method: 'POST', timeoutMs, at, body: {
          model: MODEL, messages: w.messages, max_completion_tokens: MAX_OUT[mode], reasoning_effort: 'low',
          response_format: { type: 'json_schema', json_schema: { name: 'rre_screenshot_extract', strict: true, schema: EXTRACT_SCHEMA } } } });
        });
        const seconds = +((Date.now() - w.t0) / 1000).toFixed(3);
        s.calls += 1;
        const u = res.json?.usage; const pIn = tok(u?.prompt_tokens); const pOut = tok(u?.completion_tokens);
        const base = { run_id: s.run_id, authorization: perm.authorization, mode, image: w.image.file, image_sha256: w.image.sha256, scenario: w.truth.id,
          inputs_fingerprint: fingerprint, prompt_version: EXTRACT_PROMPT_VERSION, model: MODEL, estimate_tokens: w.est, seconds, at: new Date().toISOString() };
        if (!res.ok || res.json?.model !== MODEL || pIn === null || pOut === null) {
          s.worst_case_charged_usd += w.worst; inFlight = null;
          const error = res.error ?? { http: res.status, kind: res.kind ?? (res.ok ? 'UNTRUSTED_USAGE' : 'HTTP') };
          if (res.ok) error.kind = res.json?.model !== MODEL ? 'MODEL_MISMATCH' : 'UNTRUSTED_USAGE';
          if (res.status === 0) error.kind = res.kind;
          s.images_failed.push({ image: w.image.file, error });
          const rec = { ...base, status: 'ERROR', error, request_id: res.requestId, counted_usd: +w.worst.toFixed(6) };
          newRecords.push(rec); writeCheckpoint(rec, cpFile);
          throw new Stop(`request for ${w.image.file} failed: ${JSON.stringify(error)}; counted at its worst case ${usd(w.worst)}; no retry`);
        }
        const cost = pIn * PRICE_IN + pOut * PRICE_OUT;
        s.reported_usage_usd += cost; s.prompt_tokens += pIn; s.completion_tokens += pOut; s.successful += 1; inFlight = null;
        const content = String(res.json?.choices?.[0]?.message?.content ?? '');
        const rec = { ...base, status: 'OK', request_id: safeId(res.json?.id), finish_reason: res.json?.choices?.[0]?.finish_reason ?? null,
          prompt_tokens: pIn, completion_tokens: pOut, reasoning_tokens: tok(u?.completion_tokens_details?.reasoning_tokens), cost_usd: +cost.toFixed(6),
          raw_answer: content.slice(0, 60_000) };
        newRecords.push(rec); writeCheckpoint(rec, cpFile); // persisted BEFORE the next request
        s.images_completed.push(w.image.file);
        // score the scenario now if this was its last image, so its result is in the log before the next request
        if (w.truth.images.every((im) => [...reused, ...newRecords].some((r) => r.status === 'OK' && r.image === im.file))) {
          const one = scoreCheckpoints([...reused, ...newRecords], { fingerprint, scenarios: [w.truth.id] }).results[0];
          writeSync(1, `RRE_RESULT_SCENARIO ${JSON.stringify({ ...one, scored_at: new Date().toISOString(), immediate: true })}\n`);
        }
        let valid = false; try { valid = !(await import('./prompt.mjs')).validateExtraction(JSON.parse(unwrap(content))).length; } catch { valid = false; }
        log(`call ${s.calls}: ${w.image.file}: estimate ${w.est} / input ${pIn}, output ${pOut}${rec.reasoning_tokens !== null ? ` (reasoning ${rec.reasoning_tokens})` : ''}, ${seconds} s, ${usd(cost)}, finish ${rec.finish_reason}, ${valid ? 'schema valid' : 'INVALID answer (kept; scenario will be unscored)'}`);
        if (pOut > MAX_OUT[mode]) throw new Stop(`provider reported ${pOut} completion tokens above max_completion_tokens ${MAX_OUT[mode]}; stopped`);
      }
    }
    s.technical_result = 'PASS';
  } catch (e) {
    if (e instanceof Stop) { /* reported below */ }
    s.stop = e instanceof Stop ? e.message : `unexpected error (${e?.name ?? 'error'})`;
    log(`STOPPED: ${s.stop}`);
  }
  // accuracy from every preserved answer (earlier runs with identical inputs + this run), even after a stop
  if (fingerprint) {
    const set = mode === 'capability' ? [CAPABILITY_SCENARIO] : JSON.parse(readFileSync(join(HERE, 'benchmark-set.json'), 'utf8')).scenarios;
    const acc = scoreCheckpoints([...reused, ...newRecords], { fingerprint, scenarios: set });
    // stage scope: the scenarios whose every image this authorisation (or earlier preserved answers) covers
    const covered = new Set([...(plannedFiles ?? []), ...reused.map((r) => r.image)]);
    const inScope = set.filter((id) => JSON.parse(readFileSync(join(HERE, 'scenarios', `${id}.json`), 'utf8')).images.every((im) => covered.has(im.file)));
    const scoped = acc.results.filter((r) => inScope.includes(r.scenario));
    const stageCritical = scoped.reduce((n, r) => n + (r.score?.critical?.length ?? 0), 0);
    s.benchmark_complete = acc.scenarios_scored === acc.scenarios_total;
    s.stage_scope = { scenarios_in_scope: inScope, images_in_scope: covered.size, scenarios_total: acc.scenarios_total };
    s.stage_accuracy = stageCritical > 0 || scoped.some((r) => r.status === 'UNSCORED_INVALID_ANSWER') ? 'FAIL'
      : scoped.some((r) => r.status === 'MISSING') ? 'INCOMPLETE' : inScope.length ? 'PASS' : 'NOT_RUN';
    s.accuracy_result = acc.accuracy_result; s.critical_failures = acc.critical_failures; s.fidelity_errors = acc.fidelity_errors;
    s.messages_requiring_review = acc.messages_requiring_review; s.scenarios_scored = acc.scenarios_scored; s.scenarios_missing = acc.scenarios_missing;
    log(`== EXTRACTION ACCURACY (${SCORING_POLICY})`);
    log(`      this stage: ${s.stage_accuracy} over ${inScope.length} scenario(s) in scope (${covered.size} image(s)) — a PARTIAL result, not the benchmark result`);
    log(`      full benchmark: ${acc.accuracy_result} — ${acc.scenarios_scored}/${acc.scenarios_total} scenarios scored${s.benchmark_complete ? '' : ' (complete only when every scenario is scored)'}; ${acc.critical_failures} critical, ${acc.fidelity_errors} fidelity, ${acc.messages_requiring_review} to review`);
    for (const r of acc.results) {
      log(r.score ? `${r.scenario}: ${r.status} ${JSON.stringify(r.score.metrics)}${r.score.critical.length ? ` CRITICAL ${JSON.stringify(r.score.critical)}` : ''}${(r.score.fidelity_errors ?? []).length ? ` FIDELITY ${JSON.stringify(r.score.fidelity_errors)}` : ''}` : `${r.scenario}: ${r.status}`);
      log(`RRE_RESULT_SCENARIO ${JSON.stringify(r)}`);
    }
  }
  s.result = s.technical_result;
  finish();
  return s.technical_result === 'PASS' ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
