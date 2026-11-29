#!/usr/bin/env node
// Isolated Kimi vision harness: synthetic screenshots only, run by the protected GitHub workflow targets
// paid-vision-capability / paid-vision-benchmark (environment staging-paid). Never touches Supabase, the analysis
// pipeline or its spending ledger.
//
//   node kimi-harness.mjs capability   ONE image (S02 dark mode, Pidgin, emojis); hard cap USD 0.10
//   node kimi-harness.mjs benchmark    all 13 images; hard cap USD 0.90; only after a recorded capability PASS
//
// Spending controls, all enforced here BEFORE any paid request:
//   1. spend-ledger.json (in the repository, changed only by reviewed commits): capability runs once; the benchmark
//      runs once and only after a capability PASS; caps come from the ledger and may not exceed USD 0.10 / 0.90.
//   2. Every image is validated (PNG/JPEG structure, dimensions, size, SHA-256 against the ground truth) before
//      any network request.
//   3. The model id must be listed by GET /v1/models (free).
//   4. Per call: the official token-estimate endpoint gives the input tokens; worst case = input × USD 3/M +
//      max_completion_tokens × USD 15/M; the call is refused if spent + worst case would exceed the cap.
//   5. One request per image, no retries, no streaming, fixed max_completion_tokens, timeout per call.
//   6. Cost actually spent = the response's usage × the same prices; missing or inconsistent usage counts the
//      full worst case and stops the run.
// Output: a report (synthetic content only) and one LEDGER_RECORD line. The key is never printed.
import { readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkImage } from './imageCheck.mjs';
import { assemble } from './merge.mjs';
import { EXTRACT_PROMPT_VERSION, EXTRACT_SCHEMA, EXTRACT_SYSTEM, extractUser, validateExtraction } from './prompt.mjs';
import { score } from './score.mjs';
import { KIMI } from '../../supabase/scripts/paid-staging.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MODEL = 'kimi-k3';
export const HARD_CAPS = Object.freeze({ capability: 0.10, benchmark: 0.90 });
export const MAX_OUT = Object.freeze({ capability: 4000, benchmark: 3000 });
export const CAPABILITY_SCENARIO = 'S02-dark-pidgin';
const PRICE_IN = KIMI.in / 1e6; const PRICE_OUT = KIMI.out / 1e6;
const TIMEOUT_MS = { capability: 90_000, benchmark: 60_000 };

const out = [];
const secrets = [];
const log = (s = '') => { let t = String(s); for (const v of secrets) if (v) t = t.split(v).join('[REDACTED]'); console.log(t); out.push(t); };
class Stop extends Error {}
const usd = (n) => `USD ${n.toFixed(4)}`;

function baseUrl() {
  const o = process.env.KIMI_BASE_URL;
  if (o && process.env.RRE_HARNESS_TEST === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(o)) return o; // tests only
  return 'https://api.moonshot.ai';
}

async function api(path, { method = 'GET', body, timeoutMs = 20_000 } = {}) {
  let res;
  try {
    res = await fetch(`${baseUrl()}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${process.env.KIMI_API_KEY}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    return { ok: false, status: 0, error: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'CONNECTION' };
  }
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, json, requestId: res.headers.get('x-request-id') };
}

const tok = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
function unwrap(content) {
  const t = String(content ?? '').replace(/^﻿/, '').trim();
  const m = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(t);
  return m ? m[1] : t;
}

export function loadLedger(file) {
  const l = JSON.parse(readFileSync(file, 'utf8'));
  if (!l || !Array.isArray(l.runs) || typeof l.approved_usd !== 'object') throw new Stop('spend ledger is malformed');
  return l;
}

/** Whether this mode may run, and its cap (never above the hard cap). */
export function ledgerPermission(ledger, mode) {
  const cap = Math.min(Number(ledger.approved_usd?.[mode] ?? 0), HARD_CAPS[mode]);
  if (!(cap > 0)) return { ok: false, reason: `no approved budget for ${mode}` };
  const runs = ledger.runs.filter((r) => r.mode === mode);
  if (runs.length) return { ok: false, reason: `${mode} has already run (${runs[0].date}); a new run needs a new approved budget` };
  if (mode === 'benchmark' && !ledger.runs.some((r) => r.mode === 'capability' && r.result === 'PASS')) return { ok: false, reason: 'the benchmark needs a recorded capability PASS first' };
  return { ok: true, cap };
}

async function main() {
  const mode = process.argv[2];
  if (!['capability', 'benchmark'].includes(mode ?? '')) { console.error('usage: kimi-harness.mjs capability|benchmark'); return 2; }
  const key = process.env.KIMI_API_KEY ?? '';
  if (!key) { console.error('refused: KIMI_API_KEY is not set'); return 2; }
  secrets.push(key);
  const ledgerFile = process.env.RRE_HARNESS_TEST === '1' && process.env.RRE_LEDGER_FILE ? process.env.RRE_LEDGER_FILE : join(HERE, 'spend-ledger.json');
  const summary = { mode, model: MODEL, prompt_version: EXTRACT_PROMPT_VERSION, commit: process.env.GITHUB_SHA ?? null, calls: 0,
    prompt_tokens: 0, completion_tokens: 0, estimated_input_tokens: 0, actual_usd: 0, result: 'FAIL', stop: null };
  let spent = 0;
  try {
    log(`== Kimi vision harness: ${mode} (synthetic screenshots only; no Supabase, no analysis)`);
    const perm = ledgerPermission(loadLedger(ledgerFile), mode);
    if (!perm.ok) throw new Stop(perm.reason);
    const cap = perm.cap;
    log(`budget cap ${usd(cap)}; prices ${KIMI.in}/${KIMI.out} USD per M tokens; max_completion_tokens ${MAX_OUT[mode]}`);

    // 1. images and ground truth, validated before any request
    const ids = mode === 'capability' ? [CAPABILITY_SCENARIO] : readdirScenarios();
    const truths = ids.map((id) => JSON.parse(readFileSync(join(HERE, 'scenarios', `${id}.json`), 'utf8')));
    const work = [];
    for (const t of truths) for (const im of t.images) {
      const bytes = readFileSync(join(HERE, im.file));
      const c = checkImage(bytes, im.sha256);
      if (!c.ok) throw new Stop(`image ${im.file} refused before any request: ${c.reason}`);
      work.push({ truth: t, image: im, bytes, check: c });
    }
    log(`PASS  ${work.length} image(s) validated server-side (structure, dimensions, size, SHA-256)`);

    // 2. the model id is listed (free)
    const models = await api('/v1/models');
    const listed = models.ok && Array.isArray(models.json?.data) && models.json.data.some((m) => m?.id === MODEL);
    if (!listed) throw new Stop(`model ${MODEL} is not listed by /v1/models (HTTP ${models.status})`);
    log(`PASS  model ${MODEL} is listed by /v1/models`);

    // 3. one request per image, each within the cap
    const results = new Map();
    for (const w of work) {
      const dataUri = `data:${w.check.mime};base64,${Buffer.from(w.bytes).toString('base64')}`;
      const messages = [{ role: 'system', content: EXTRACT_SYSTEM },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: dataUri } }, { type: 'text', text: extractUser(w.image.position) }] }];
      const est = await api('/v1/tokenizers/estimate-token-count', { method: 'POST', body: { model: MODEL, messages } });
      const estTokens = tok(est.json?.data?.total_tokens);
      if (!est.ok || estTokens === null || estTokens === 0) throw new Stop(`token estimate unavailable for ${w.image.file} (HTTP ${est.status}); no paid request sent`);
      const worst = estTokens * PRICE_IN + MAX_OUT[mode] * PRICE_OUT;
      if (spent + worst > cap) throw new Stop(`next request could cost up to ${usd(worst)}; spent ${usd(spent)} of ${usd(cap)}: stopped before sending`);
      summary.estimated_input_tokens += estTokens;
      const t0 = Date.now();
      const res = await api('/v1/chat/completions', { method: 'POST', timeoutMs: TIMEOUT_MS[mode], body: {
        model: MODEL, messages, max_completion_tokens: MAX_OUT[mode], reasoning_effort: 'low',
        response_format: { type: 'json_schema', json_schema: { name: 'rre_screenshot_extract', strict: true, schema: EXTRACT_SCHEMA } } } });
      const seconds = (Date.now() - t0) / 1000;
      summary.calls += 1;
      const u = res.json?.usage; const pIn = tok(u?.prompt_tokens); const pOut = tok(u?.completion_tokens);
      if (!res.ok || res.json?.model !== MODEL || pIn === null || pOut === null) {
        spent += worst; summary.actual_usd = spent;
        throw new Stop(`request for ${w.image.file} failed or returned untrusted usage (HTTP ${res.status}${res.error ? ` ${res.error}` : ''}); counted at the worst case ${usd(worst)}`);
      }
      const cost = pIn * PRICE_IN + pOut * PRICE_OUT;
      spent += cost; summary.prompt_tokens += pIn; summary.completion_tokens += pOut; summary.actual_usd = spent;
      let parsed = null; let problems = [];
      try { parsed = JSON.parse(unwrap(res.json?.choices?.[0]?.message?.content)); problems = validateExtraction(parsed); } catch { problems = ['answer is not JSON']; }
      const reasoning = tok(u?.completion_tokens_details?.reasoning_tokens);
      log(`call ${summary.calls}: ${w.image.file}: estimate ${estTokens} / actual input ${pIn} tokens, output ${pOut}${reasoning !== null ? ` (reasoning ${reasoning})` : ''}, ${seconds.toFixed(1)} s, ${usd(cost)}, finish ${res.json?.choices?.[0]?.finish_reason ?? '?'}, ${problems.length ? `INVALID: ${problems.slice(0, 3).join('; ')}` : 'schema valid'}`);
      results.set(`${w.truth.id}#${w.image.position}`, { extraction: problems.length ? null : parsed, problems, seconds, estTokens, pIn, pOut, cost });
    }

    // 4. assemble and score each scenario
    let critical = 0; let invalid = 0;
    for (const t of truths) {
      const imgs = t.images.map((im) => ({ position: im.position, sha256: im.sha256, owner_role: t.screenshot_owner_role, extraction: results.get(`${t.id}#${im.position}`)?.extraction ?? null }));
      if (imgs.some((i) => !i.extraction)) { invalid++; log(`${t.id}: not scored (an image answer was invalid)`); continue; }
      const transcript = assemble(imgs);
      const r = score(t, transcript);
      critical += r.critical.length;
      log(`${t.id}: ${r.pass ? 'PASS' : 'FAIL'}  ${JSON.stringify(r.metrics)}${r.critical.length ? `  CRITICAL ${JSON.stringify(r.critical)}` : ''}`);
      if (mode === 'capability') log(`transcript: ${JSON.stringify(transcript)}`);
    }
    summary.critical_failures = critical; summary.unscored_scenarios = invalid;
    summary.result = invalid === 0 ? 'PASS' : 'FAIL';
    if (mode === 'capability') summary.capability = { model_listed: true, image_input_accepted: true, token_estimate_supports_images: true,
      structured_output_valid: invalid === 0, estimate_vs_actual_input: `${summary.estimated_input_tokens}/${summary.prompt_tokens}` };
  } catch (e) {
    summary.stop = e instanceof Stop ? e.message : 'unexpected error';
    log(`STOPPED: ${summary.stop}`);
  }
  summary.date = new Date().toISOString().slice(0, 10);
  summary.actual_usd = +spent.toFixed(6);
  log(`RESULT: ${summary.result} — ${summary.calls} paid request(s), ${usd(spent)} computed from reported usage`);
  log(`LEDGER_RECORD ${JSON.stringify(summary)}`);
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) { try { appendFileSync(file, `\n\`\`\`\n${out.join('\n')}\n\`\`\`\n`); } catch { /* optional */ } }
  return summary.result === 'PASS' ? 0 : 1;
}

function readdirScenarios() {
  return JSON.parse(readFileSync(join(HERE, 'benchmark-set.json'), 'utf8')).scenarios;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
