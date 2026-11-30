#!/usr/bin/env node
// One-time paid validation of the six PROGRAMMATICALLY RENDERED SYNTHETIC fixtures (P1–P4, RA2, RA6-plus) with the
// validated extraction settings (kimi-k3, prompt rre-extract-v0.2, max_completion_tokens 3000). Reuses the FROZEN
// benchmark modules unchanged (prompt, image check, one-time guard, rate limiter, checkpoints): same pacing (≥ 25 s
// between request starts, one at a time, estimates included), same durable checkpoints (log + artifact), no retry of
// any paid request, worst case reserved up front against the cap and the cumulative USD 1 screenshot budget.
// The model receives ONLY the image and the frozen prompt — never the manifest or any expected answer.
// Usage (GitHub workflow target paid-vision-validation only): node validation/real-android-v1/run-validation.mjs
import { readFileSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCheckpoint } from '../../benchmarks/screenshot-extraction/checkpoint.mjs';
import { checkImage } from '../../benchmarks/screenshot-extraction/imageCheck.mjs';
import { EXTRACT_PROMPT_VERSION, EXTRACT_SCHEMA, EXTRACT_SYSTEM, extractUser } from '../../benchmarks/screenshot-extraction/prompt.mjs';
import { checkOneTime, marker } from '../../benchmarks/screenshot-extraction/runGuard.mjs';
import { intervalFromLimits, maxStartsInWindow, RateLimiter, realClock, virtualClock } from '../../benchmarks/screenshot-extraction/ratelimit.mjs';
import { KIMI } from '../../supabase/scripts/paid-staging.mjs';
import { scoreValidation } from './score-validation.mjs';
import { scoreValidationV2 } from './score-validation-v2.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH = join(HERE, '../../benchmarks/screenshot-extraction');
export const MODE = 'validation';
export const POLICY_1 = 'rre-fixture-validation/1';
export const POLICY_2 = 'rre-fixture-validation/2';
/** Score preserved answers with the authorised policy, over the authorised fixtures only (offline; no request). */
export function scoreWith(policy, records, manifest, images) {
  const m = { ...manifest, fixtures: manifest.fixtures.filter((f) => images.includes(f.file)) };
  return policy === POLICY_2 ? scoreValidationV2(records, m) : scoreValidation(records, m);
}
export const MODEL = 'kimi-k3';
export const HARD_CAP_USD = 0.40;
export const MAX_OUT = 3000;
export const ENVELOPE = Object.freeze({ minWidth: 600, maxWidth: 1600, minHeight: 400, maxHeight: 3600, maxAspect: 3.4 }); // = EXTRACTION_ENVELOPE (Stage 3A)
const PRICE_IN = KIMI.in / 1e6; const PRICE_OUT = KIMI.out / 1e6;
const TEST = process.env.RRE_HARNESS_TEST === '1';
const VIRTUAL = TEST && process.env.RRE_TEST_VIRTUAL_CLOCK === '1';
const TIMEOUT_MS = 60_000;

/** Worst case of one image: the LARGER of the benchmark harness policy and the Stage 3A reservation policy. */
export function worstCase(est) {
  const harness = (Math.ceil(est * 1.25) + 256) * PRICE_IN + MAX_OUT * PRICE_OUT;
  const stage3a = (Math.ceil(est * 1.10) + 512) * PRICE_IN + MAX_OUT * PRICE_OUT;
  return +Math.max(harness, stage3a).toFixed(6);
}
export function envelopeProblem(w, h) {
  const e = ENVELOPE;
  if (w < e.minWidth || w > e.maxWidth || h < e.minHeight || h > e.maxHeight) return 'outside the extraction envelope';
  if (h / w > e.maxAspect) return 'too tall for the extraction envelope';
  return null;
}
/** The active validation authorisation and the cap left in the cumulative screenshot budget. */
export function validationPermission(ledger, manifestFiles) {
  const runs = Array.isArray(ledger?.runs) ? ledger.runs : [];
  const committed = +runs.reduce((n, r) => n + (Number(r.actual_usd) || 0), 0).toFixed(6);
  const remaining = +((Number(ledger?.total_budget_usd) || 0) - committed).toFixed(6);
  const a = ledger?.active_authorization;
  if (!a || a.mode !== MODE) return { ok: false, reason: 'no active validation authorisation in the ledger', committed, remaining };
  if ((ledger.consumed_authorizations ?? []).some((c) => c.id === a.id)) return { ok: false, reason: `authorisation ${a.id} is already consumed`, committed, remaining };
  // the authorisation names the fixtures it covers: all six (as run 71) or a subset, in manifest order, each once
  const imgs = Array.isArray(a.images) ? a.images : [];
  const inOrder = manifestFiles.filter((f) => imgs.includes(f));
  if (!imgs.length || JSON.stringify(inOrder) !== JSON.stringify(imgs)) return { ok: false, reason: 'the authorisation must name manifest fixtures, each once, in manifest order', committed, remaining };
  // scoring policy: policy 1 unless the reviewed authorisation names policy 2 (historical authorisations are unchanged)
  const policy = a.scoring_policy ?? POLICY_1;
  if (![POLICY_1, POLICY_2].includes(policy)) return { ok: false, reason: `unknown scoring policy ${policy}`, committed, remaining };
  const cap = +Math.min(Number(a.cap_usd) || 0, HARD_CAP_USD, remaining).toFixed(6);
  if (!(cap > 0)) return { ok: false, reason: `no budget left (committed ${committed})`, committed, remaining };
  return { ok: true, authorization: a.id, cap, committed, remaining, images: imgs, policy };
}

const secrets = [];
const redact = (s) => { let t = String(s); for (const v of secrets) if (v) t = t.split(v).join('[REDACTED]'); return t; };
const log = (s = '') => writeSync(1, `${redact(s)}\n`);
class Stop extends Error {}
const usd = (n) => `USD ${n.toFixed(4)}`;
const tok = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const safeId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(v) ? v : null);
const testUrl = (v) => (TEST && v && /^http:\/\/127\.0\.0\.1:\d+$/.test(v) ? v : null);
const kimiBase = () => testUrl(process.env.KIMI_BASE_URL) ?? 'https://api.moonshot.ai';
const githubBase = () => testUrl(process.env.GITHUB_API_URL_TEST) ?? 'https://api.github.com';

async function api(path, { method = 'GET', body, timeoutMs = 20_000, at = null } = {}) {
  let res;
  try {
    res = await fetch(`${kimiBase()}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${process.env.KIMI_API_KEY}`, ...(body ? { 'content-type': 'application/json' } : {}),
        ...(VIRTUAL && at !== null ? { 'x-rre-virtual-time': String(at) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    return { ok: false, status: 0, kind: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'CONNECTION' };
  }
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, json, requestId: safeId(res.headers.get('x-request-id')) };
}

async function main() {
  const key = process.env.KIMI_API_KEY ?? '';
  if (!key) { log('refused: KIMI_API_KEY is not set'); return 2; }
  secrets.push(key);
  const manifest = JSON.parse(readFileSync(join(HERE, 'fixtures-manifest.json'), 'utf8'));
  const files = manifest.fixtures.map((f) => f.file);
  const ledgerFile = (TEST && process.env.RRE_LEDGER_FILE) || join(BENCH, 'spend-ledger.json');
  const limitsFile = (TEST && process.env.RRE_LIMITS_FILE) || join(BENCH, 'kimi-account-limits.json');
  const cpFile = process.env.RRE_CHECKPOINT_FILE || null;
  const s = { mode: MODE, model: MODEL, prompt_version: EXTRACT_PROMPT_VERSION, commit: process.env.GITHUB_SHA ?? null, run_id: process.env.GITHUB_RUN_ID ?? null,
    authorization: null, calls: 0, successful: 0, prompt_tokens: 0, completion_tokens: 0, reported_usage_usd: 0, worst_case_charged_usd: 0, actual_usd: 0,
    images_completed: [], images_failed: [], technical_result: 'FAIL', stop: null };
  let inFlight = null; let finished = false; let limiter = null; let authorised = null;
  const records = [];
  const finish = () => {
    if (finished) return; finished = true;
    if (inFlight) { s.worst_case_charged_usd += inFlight.worst; s.images_failed.push({ image: inFlight.image, error: 'INTERRUPTED' }); inFlight = null; }
    s.actual_usd = +(s.reported_usage_usd + s.worst_case_charged_usd).toFixed(6);
    s.reported_usage_usd = +s.reported_usage_usd.toFixed(6); s.worst_case_charged_usd = +s.worst_case_charged_usd.toFixed(6);
    if (limiter) { s.kimi_requests = limiter.starts.length; s.max_kimi_requests_in_60s = maxStartsInWindow(limiter.starts); s.interval_ms = limiter.intervalMs; }
    log(`RESULT: technical ${s.technical_result} — ${s.calls} paid request(s), ${usd(s.actual_usd)} (${usd(s.reported_usage_usd)} reported + ${usd(s.worst_case_charged_usd)} worst case for failed/interrupted)`);
    log(`LEDGER_RECORD ${JSON.stringify(s)}`);
  };
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { s.stop = `interrupted by ${sig}`; finish(); process.exit(143); });

  try {
    log('== Synthetic fixture validation (programmatically rendered images; no Supabase, no analysis, no expected answer sent)');
    const perm = validationPermission(JSON.parse(readFileSync(ledgerFile, 'utf8')), files);
    if (!perm.ok) throw new Stop(perm.reason);
    s.authorization = perm.authorization;
    log(`cumulative screenshot budget: committed ${usd(perm.committed)}, remaining ${usd(perm.remaining)}; this run's cap ${usd(perm.cap)} (authorisation ${perm.authorization})`);
    const limits = JSON.parse(readFileSync(limitsFile, 'utf8'));
    const interval = intervalFromLimits(limits, 8000);
    if (interval === null) throw new Stop('Kimi account limits are not verified or concurrency is not 1; no request is sent');
    limiter = new RateLimiter({ intervalMs: interval, clock: VIRTUAL ? virtualClock(1_700_000_000_000) : realClock });
    const kimi = (path, opts = {}) => limiter.run((at) => api(path, { ...opts, at }));
    log(`rate limiter: ${limiter.intervalMs} ms between Kimi request starts, one at a time (estimates included)`);

    // ---- fixtures: committed bytes must equal the manifest; image checks and the extraction envelope before any request
    authorised = perm;
    const work = manifest.fixtures.filter((f) => perm.images.includes(f.file)).map((f) => {
      const bytes = readFileSync(join(HERE, f.file));
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (sha !== f.sha256) throw new Stop(`${f.file}: SHA-256 differs from the manifest; no request sent`);
      const c = checkImage(bytes, f.sha256);
      if (!c.ok) throw new Stop(`${f.file}: ${c.reason}; no request sent`);
      const env = envelopeProblem(c.width, c.height);
      if (env) throw new Stop(`${f.file}: ${env}; no request sent`);
      return { f, bytes, check: c, position: f.file.startsWith('images/P') ? Number(f.file.match(/P(\d)/)[1]) : 1 };
    });
    log(`PASS  ${work.length} fixture(s), scoring policy ${perm.policy}: SHA-256 equal to the manifest, PNG structure valid, inside the extraction envelope (${work.map((w) => `${w.check.width}×${w.check.height}`).join(', ')})`);

    const guard = await checkOneTime({ mode: MODE, authorization: perm.authorization, baseUrl: githubBase() });
    if (!guard.ok) throw new Stop(`one-time guard: ${guard.reason}`);
    log(`PASS  one-time guard: authorisation ${perm.authorization} unused in ${guard.checkedRuns} earlier run(s); no harness running elsewhere`);
    const models = await kimi('/v1/models');
    if (!(models.ok && Array.isArray(models.json?.data) && models.json.data.some((m) => m?.id === MODEL))) throw new Stop(`model ${MODEL} is not listed (HTTP ${models.status})`);
    log(`PASS  model ${MODEL} is listed`);

    // ---- free token estimates → worst-case reservation, all up front
    for (const w of work) {
      w.messages = [{ role: 'system', content: EXTRACT_SYSTEM }, { role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(w.bytes).toString('base64')}` } }, { type: 'text', text: extractUser(w.position) }] }];
      const est = await kimi('/v1/tokenizers/estimate-token-count', { method: 'POST', body: { model: MODEL, messages: w.messages } });
      w.est = tok(est.json?.data?.total_tokens);
      if (!est.ok || !w.est) throw new Stop(`token estimate unavailable for ${w.f.file} (HTTP ${est.status}); no paid request sent`);
      w.worst = worstCase(w.est);
    }
    const reserve = +work.reduce((n, w) => n + w.worst, 0).toFixed(6);
    if (reserve > perm.cap) throw new Stop(`worst-case reservation ${usd(reserve)} exceeds the cap ${usd(perm.cap)}; no paid request sent`);
    log(`PASS  up-front reservation ${usd(reserve)} for ${work.length} image(s) fits the cap ${usd(perm.cap)} (estimates ${work.map((w) => w.est).join(', ')})`);

    // ---- one paid request per image, in order; checkpoint persisted before the next; never retried
    for (const w of work) {
      const res = await limiter.run((at) => {
        inFlight = { image: w.f.file, worst: w.worst };
        writeSync(1, `${marker(MODE, perm.authorization)} image=${w.f.file} worst_case_usd=${w.worst.toFixed(4)}\n`);
        w.t0 = Date.now();
        return api('/v1/chat/completions', { method: 'POST', timeoutMs: TIMEOUT_MS, at, body: {
          model: MODEL, messages: w.messages, max_completion_tokens: MAX_OUT, reasoning_effort: 'low',
          response_format: { type: 'json_schema', json_schema: { name: 'rre_screenshot_extract', strict: true, schema: EXTRACT_SCHEMA } } } });
      });
      s.calls += 1;
      const u = res.json?.usage; const pIn = tok(u?.prompt_tokens); const pOut = tok(u?.completion_tokens);
      const base = { run_id: s.run_id, authorization: perm.authorization, mode: MODE, image: w.f.file, image_sha256: w.f.sha256, scenario: w.f.scenario,
        prompt_version: EXTRACT_PROMPT_VERSION, model: MODEL, estimate_tokens: w.est, seconds: +((Date.now() - w.t0) / 1000).toFixed(3), at: new Date().toISOString() };
      if (!res.ok || res.json?.model !== MODEL || pIn === null || pOut === null) {
        s.worst_case_charged_usd += w.worst; inFlight = null;
        const error = { http: res.status, kind: res.kind ?? (res.ok ? (res.json?.model !== MODEL ? 'MODEL_MISMATCH' : 'UNTRUSTED_USAGE') : 'HTTP') };
        s.images_failed.push({ image: w.f.file, error });
        writeCheckpoint({ ...base, status: 'ERROR', error, request_id: res.requestId, counted_usd: w.worst }, cpFile);
        throw new Stop(`request for ${w.f.file} failed: ${JSON.stringify(error)}; counted at its worst case ${usd(w.worst)}; no retry`);
      }
      const cost = pIn * PRICE_IN + pOut * PRICE_OUT;
      s.reported_usage_usd += cost; s.prompt_tokens += pIn; s.completion_tokens += pOut; s.successful += 1; inFlight = null;
      if (pIn > Math.max(Math.ceil(w.est * 1.25) + 256, Math.ceil(w.est * 1.10) + 512) || pOut > MAX_OUT) { s.stop = `usage above the reservation for ${w.f.file}`; }
      const rec = { ...base, status: 'OK', request_id: safeId(res.json?.id), finish_reason: res.json?.choices?.[0]?.finish_reason ?? null,
        prompt_tokens: pIn, completion_tokens: pOut, reasoning_tokens: tok(u?.completion_tokens_details?.reasoning_tokens), cost_usd: +cost.toFixed(6),
        raw_answer: String(res.json?.choices?.[0]?.message?.content ?? '').slice(0, 60_000) };
      writeCheckpoint(rec, cpFile); records.push(rec);
      s.images_completed.push(w.f.file);
      log(`call ${s.calls}: ${w.f.file}: estimate ${w.est} / input ${pIn}, output ${pOut}, ${rec.seconds} s, ${usd(cost)}, finish ${rec.finish_reason}`);
      if (s.stop) throw new Stop(`${s.stop}; stopped (overrun guard)`);
    }
    s.technical_result = 'PASS';
  } catch (e) {
    if (!(e instanceof Stop)) s.stop = 'unexpected error (see log)';
    else s.stop = e.message;
    log(`STOPPED: ${redact(s.stop)}`);
  }
  // offline scoring of whatever was preserved (never a PASS with missing images)
  const result = authorised ? scoreWith(authorised.policy, records, manifest, authorised.images) : scoreValidation(records, manifest);
  log('== VALIDATION SCORE (acceptance criteria: validation/real-android-v1/ACCEPTANCE.md)');
  log(`VALIDATION_RESULT ${JSON.stringify(result.summary)}`);
  for (const line of result.lines) log(line);
  finish();
  return s.technical_result === 'PASS' ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
