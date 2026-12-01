#!/usr/bin/env node
// Stage 3A — authenticated smoke tests AFTER the deployment, at ZERO provider cost (workflow target
// paid-stage3a-smoke). Signs in three SYNTHETIC accounts like the app does (password sign-in, publishable key only) and
// checks, through the same API the phone uses:
//   1. existing cases and analyses stay accessible to authorised users (and VER-C-COMPLEX is intact)
//   2. tenant isolation (business B sees nothing of the approved business A, and the reverse)
//   3. screenshot access restrictions (own business only; unauthenticated refused)
//   4. extraction refused while spending is off (checked first; nothing is created, no provider is called)
//   5. transcript review and confirmation restrictions
//   6. an unclassified business is refused before anything is created
// It never starts an analysis or an extraction of the approved business, never calls a provider, writes nothing but
// the audit rows of the reads it makes (screenshot view), and signs every session out. Prints PASS/FAIL/SKIP lines;
// exit 1 if any check fails. Prints no email, password, key or token.
//
// Environment: RRE_SUPABASE_URL, RRE_PUBLISHABLE_KEY, SMOKE_CLIENT_A_EMAIL / _PASSWORD (a member of the approved
// synthetic business), SMOKE_CLIENT_B_EMAIL / _PASSWORD (a member of a DIFFERENT business), SMOKE_FOUNDER_EMAIL /
// _PASSWORD. The approved business is read from supabase/deploy/stage3a-deploy.json.
import { readFileSync } from 'node:fs';
import { publishableKeyProblem, stagingUrlProblem } from './live-guards.mjs';

const TEST = process.env.RRE_SMOKE_TEST === '1'; // offline rehearsal against a local stand-in only
const results = [];
const out = (status, name, detail = '') => { results.push(status); console.log(`${status.padEnd(4)}  ${name}${detail ? ` — ${detail}` : ''}`); };
const check = (name, ok, detail) => out(ok ? 'PASS' : 'FAIL', name, detail);
class Stop extends Error {}

export async function smoke(env = process.env) {
  const URL_ = String(env.RRE_SUPABASE_URL ?? '').replace(/\/$/, '');
  const KEY = String(env.RRE_PUBLISHABLE_KEY ?? '');
  if (!TEST) {
    const u = stagingUrlProblem(URL_); if (u) throw new Stop(`refused: ${u}`);
    const k = publishableKeyProblem(KEY); if (k) throw new Stop(`refused: ${k}`);
  }
  const cfg = JSON.parse(readFileSync(new URL('../deploy/stage3a-deploy.json', import.meta.url), 'utf8'));
  const APPROVED = TEST && env.SMOKE_APPROVED_BUSINESS_ID ? env.SMOKE_APPROVED_BUSINESS_ID : cfg.synthetic_business_id;
  const acct = (p) => ({ email: env[`SMOKE_${p}_EMAIL`] ?? '', password: env[`SMOKE_${p}_PASSWORD`] ?? '' });
  for (const p of ['CLIENT_A', 'CLIENT_B', 'FOUNDER']) if (!acct(p).email || !acct(p).password) throw new Stop(`missing SMOKE_${p}_EMAIL / _PASSWORD`);
  const sessions = [];
  const signIn = async (p) => {
    const r = await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: KEY, 'content-type': 'application/json' }, body: JSON.stringify(acct(p)) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || typeof j.access_token !== 'string') throw new Stop(`${p} could not sign in (HTTP ${r.status})`);
    sessions.push(j.access_token);
    return j.access_token;
  };
  const h = (t) => ({ apikey: KEY, 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) });
  const rpc = async (t, fn, args = {}) => {
    const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: 'POST', headers: h(t), body: JSON.stringify(args) });
    const text = await r.text(); let body = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { ok: r.ok, status: r.status, body, code: /^([A-Z_]+):/.exec(String(body?.message ?? ''))?.[1] ?? (r.ok ? null : `HTTP_${r.status}`) };
  };
  const table = async (t, path) => { const r = await fetch(`${URL_}/rest/v1/${path}`, { headers: h(t) }); return { ok: r.ok, rows: r.ok ? await r.json() : [] }; };
  const fn = async (t, name, body) => { const r = await fetch(`${URL_}/functions/v1/${name}`, { method: 'POST', headers: h(t), body: JSON.stringify(body) }); return r.status; };
  try {
    const A = await signIn('CLIENT_A'); const Bc = await signIn('CLIENT_B'); const F = await signIn('FOUNDER');
    const who = await Promise.all([A, Bc, F].map((t) => rpc(t, 'whoami')));
    check('signed in: two business accounts and the founder', who[0].body?.role === 'CLIENT' && who[1].body?.role === 'CLIENT' && who[2].body?.role === 'FOUNDER');

    // ---- 1. existing data stays accessible to authorised users
    const cases = (await table(F, 'cases?select=id,reference,business_id,conversation_source,workflow_state&order=id.asc')).rows;
    check('the founder still sees every case', cases.length > 0, `${cases.length} case(s)`);
    const mine = cases.filter((c) => c.business_id === APPROVED);
    const other = cases.filter((c) => c.business_id !== APPROVED);
    const shotA = mine.find((c) => c.reference === 'VER-C-COMPLEX') ?? mine.find((c) => c.conversation_source === 'SCREENSHOTS');
    const caseA = shotA ?? mine[0]; const caseB = other[0];
    if (!caseA || !caseB) throw new Stop('need at least one case of the approved business and one of another business');
    const ver = cases.find((c) => c.reference === 'VER-C-COMPLEX');
    if (ver) check('VER-C-COMPLEX is present and unchanged in state', ver.workflow_state === 'SUBMITTED', ver.workflow_state); else out('SKIP', 'VER-C-COMPLEX not on this project');
    const listA = await rpc(A, 'client_list_cases');
    check('the approved business still lists its own cases', listA.ok && Array.isArray(listA.body) && listA.body.some((c) => c.id === caseA.id), `${listA.body?.length ?? 0} case(s)`);
    const analyses = await table(F, `analyses?select=id,status&case_id=eq.${caseA.id}`);
    check('the founder can still read analyses', analyses.ok, `${analyses.rows.length} for the checked case`);
    const before = (await table(F, 'analyses?select=id')).rows.length;

    // ---- 2. tenant isolation
    check('business B cannot open a case of the approved business', (await rpc(Bc, 'client_get_case', { p_case_id: caseA.id })).code === 'NOT_FOUND');
    check('business B reads none of its rows', (await table(Bc, `cases?select=id&id=eq.${caseA.id}`)).rows.length === 0);
    check('the approved business cannot open a case of business B', (await rpc(A, 'client_get_case', { p_case_id: caseB.id })).code === 'NOT_FOUND');

    // ---- 3. screenshot access
    if (shotA) {
      check('the founder may view the screenshots (5-minute links)', (await fn(F, 'screenshot-view', { case_id: shotA.id })) === 200);
      const own = await fn(A, 'screenshot-view', { case_id: shotA.id });
      // a business sees its screenshots only for transcript review, i.e. once a reading exists (409 before that)
      check('its own business may view them only for transcript review', own === 409 || own === 200, own === 409 ? 'refused: no reading yet (review only)' : 'allowed: a reading exists');
      check('business B may not view them', (await fn(Bc, 'screenshot-view', { case_id: shotA.id })) === 404);
      check('an unauthenticated request is refused', [401, 403].includes(await fn(null, 'screenshot-view', { case_id: shotA.id })));
    } else out('SKIP', 'screenshot access: the approved business has no screenshot case');

    // ---- 4. extraction refused while spending is off (precondition checked FIRST; nothing is created)
    const spend = await rpc(F, 'founder_extraction_spend_summary');
    const off = spend.ok && spend.body?.enabled === false;
    check('extraction spending is OFF', off, JSON.stringify({ enabled: spend.body?.enabled, allowance: spend.body?.monthly_allowance_usd }));
    if (off && shotA) {
      check('the founder cannot start an extraction while it is off', (await rpc(F, 'founder_request_extraction', { p_case_id: shotA.id, p_idempotency_key: crypto.randomUUID() })).code === 'EXTRACTION_DISABLED');
    } else out('SKIP', 'extraction refusal not attempted (spending not confirmed off, or no screenshot case)');
    check('a business account cannot run the extraction function', [401, 403].includes(await fn(A, 'extract-screenshots', { job_id: crypto.randomUUID() })));

    // ---- 5. transcript review and confirmation restrictions
    if (shotA) {
      check('business B cannot read the transcript state', (await rpc(Bc, 'client_transcript_state', { p_case_id: shotA.id })).code === 'NOT_FOUND');
      check('the founder cannot confirm on the business\'s behalf', (await rpc(F, 'client_confirm_transcript', { p_case_id: shotA.id, p_version: 1, p_sha256: '0'.repeat(64) })).code === 'FORBIDDEN');
      const conf = await rpc(A, 'client_confirm_transcript', { p_case_id: shotA.id, p_version: 1, p_sha256: '0'.repeat(64) });
      check('the business cannot confirm a transcript that does not exist (or another version)', !conf.ok && ['STALE_VERSION', 'INVALID_STATE', 'NOT_FOUND'].includes(conf.code), conf.code);
      check('business B cannot reorder or rebuild it', [403, 404].includes(await fn(Bc, 'rebuild-transcript', { case_id: shotA.id, order: [1], based_on_version: 1 })));
    }

    // ---- 6. an unclassified business is refused before anything is created (never the approved business)
    const unclassified = other.find((c) => c.workflow_state === 'SUBMITTED');
    if (unclassified) {
      const s = await rpc(F, 'founder_start_analysis', { p_case_id: unclassified.id });
      check('an UNCLASSIFIED business is refused (PROCESSOR_NOT_APPROVED)', s.code === 'PROCESSOR_NOT_APPROVED', s.code);
    } else out('SKIP', 'no submitted case of another business to test the refusal');
    check('no analysis was created by these checks', (await table(F, 'analyses?select=id')).rows.length === before);
  } catch (e) {
    out('FAIL', e instanceof Stop ? e.message : 'unexpected error');
  } finally {
    for (const t of sessions) await fetch(`${URL_}/auth/v1/logout?scope=local`, { method: 'POST', headers: h(t) }).catch(() => {});
  }
  const failed = results.filter((r) => r === 'FAIL').length;
  console.log(`RESULT: STAGE3A-SMOKE ${failed ? 'FAILED' : 'PASSED'} (${results.filter((r) => r === 'PASS').length} pass, ${failed} fail, ${results.filter((r) => r === 'SKIP').length} skipped)`);
  return failed ? 1 : 0;
}
if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await smoke().catch((e) => { console.log(`FAIL  ${e instanceof Stop ? e.message : 'unexpected error'}`); return 1; });
