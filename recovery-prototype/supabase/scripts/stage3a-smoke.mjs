#!/usr/bin/env node
// Stage 3A — authenticated smoke tests AFTER the deployment, at ZERO provider cost (workflow target
// paid-stage3a-smoke). Signs in two (optionally three) SYNTHETIC accounts like the app does (password sign-in, publishable key only) and
// checks, through the same API the phone uses:
//   1. existing cases and analyses stay accessible to authorised users (and VER-C-COMPLEX is intact)
//   2. tenant isolation (the approved business sees nothing of any other business; optional business B, the reverse)
//   3. screenshot access restrictions (own business only; unauthenticated refused)
//   4. extraction refused while spending is off (checked first; nothing is created, no provider is called)
//   5. transcript review and confirmation restrictions
//   6. an unclassified business is refused before anything is created
// It never starts an analysis or an extraction of the approved business, never calls a provider, writes nothing but
// the audit rows of the reads it makes (screenshot view), and signs every session out. Prints PASS/FAIL/SKIP lines;
// exit 1 if any check fails. Prints no email, password, key or token.
//
// Environment: RRE_SUPABASE_URL, RRE_PUBLISHABLE_KEY, SMOKE_CLIENT_A_EMAIL / _PASSWORD (the member of the approved
// synthetic sandbox business), SMOKE_FOUNDER_EMAIL / _PASSWORD, and optionally SMOKE_CLIENT_B_EMAIL / _PASSWORD (a
// member of a DIFFERENT business). The approved sandbox may be empty (it is right after the deployment). The approved business is read from supabase/deploy/stage3a-deploy.json.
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
  for (const p of ['CLIENT_A', 'FOUNDER']) if (!acct(p).email || !acct(p).password) throw new Stop(`missing SMOKE_${p}_EMAIL / _PASSWORD`);
  const hasB = Boolean(acct('CLIENT_B').email && acct('CLIENT_B').password); // optional: a member of another business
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
    const A = await signIn('CLIENT_A'); const F = await signIn('FOUNDER'); const Bc = hasB ? await signIn('CLIENT_B') : null;
    const whoA = await rpc(A, 'whoami'); const whoF = await rpc(F, 'whoami');
    check('signed in: the approved business account and the founder', whoA.body?.role === 'CLIENT' && whoF.body?.role === 'FOUNDER');
    check('the business account belongs to the approved business', whoA.body?.business_id === APPROVED);
    if (Bc) check('the second business account belongs to ANOTHER business', (await rpc(Bc, 'whoami')).body?.business_id !== APPROVED);
    else out('SKIP', 'second business account not given (optional: isolation is checked from the approved business against every other business)');

    // ---- 1. existing data stays accessible to authorised users
    const cases = (await table(F, 'cases?select=id,reference,business_id,conversation_source,workflow_state&order=id.asc')).rows;
    check('the founder still sees every case', cases.length > 0, `${cases.length} case(s)`);
    const mine = cases.filter((c) => c.business_id === APPROVED);
    const other = cases.filter((c) => c.business_id !== APPROVED);
    const own = mine.find((c) => c.conversation_source === 'SCREENSHOTS') ?? null; // the approved business's own screenshot case, if any
    const foreign = other.find((c) => c.reference === 'VER-C-COMPLEX') ?? other.find((c) => c.conversation_source === 'SCREENSHOTS' && c.workflow_state === 'SUBMITTED') ?? null; // another business's screenshot case
    const caseB = other[0];
    if (!caseB) throw new Stop('need at least one case of another business');
    const ver = cases.find((c) => c.reference === 'VER-C-COMPLEX');
    if (ver) check('VER-C-COMPLEX is present and unchanged in state', ver.workflow_state === 'SUBMITTED', ver.workflow_state); else out('SKIP', 'VER-C-COMPLEX not on this project');
    const listA = await rpc(A, 'client_list_cases');
    check('the approved business lists only its own cases', listA.ok && Array.isArray(listA.body) && listA.body.length === mine.length && !listA.body.some((c) => other.some((o) => o.id === c.id)), `${listA.body?.length ?? 0} case(s)`);
    const analyses = await table(F, `analyses?select=id,status&case_id=eq.${caseB.id}`);
    check('the founder can still read analyses', analyses.ok, `${analyses.rows.length} for the checked case`);
    const before = (await table(F, 'analyses?select=id')).rows.length;

    // ---- 2. tenant isolation
    check('the approved business cannot open a case of another business', (await rpc(A, 'client_get_case', { p_case_id: caseB.id })).code === 'NOT_FOUND');
    check('the approved business reads no row of another business', (await table(A, `cases?select=id&id=eq.${caseB.id}`)).rows.length === 0);
    if (Bc && mine[0]) {
      check('business B cannot open a case of the approved business', (await rpc(Bc, 'client_get_case', { p_case_id: mine[0].id })).code === 'NOT_FOUND');
      check('business B reads none of its rows', (await table(Bc, `cases?select=id&id=eq.${mine[0].id}`)).rows.length === 0);
    }

    // ---- 3. screenshot access
    if (foreign) {
      check('the founder may view the screenshots (5-minute links)', (await fn(F, 'screenshot-view', { case_id: foreign.id })) === 200);
      check('the approved business may not view another business\'s screenshots', (await fn(A, 'screenshot-view', { case_id: foreign.id })) === 404);
      check('an unauthenticated request is refused', [401, 403].includes(await fn(null, 'screenshot-view', { case_id: foreign.id })));
    } else out('SKIP', 'screenshot access: no screenshot case of another business');
    if (own) {
      const st = await fn(A, 'screenshot-view', { case_id: own.id });
      // a business sees its screenshots only for transcript review, i.e. once a reading exists (409 before that)
      check('its own business may view them only for transcript review', st === 409 || st === 200, st === 409 ? 'refused: no reading yet (review only)' : 'allowed: a reading exists');
      if (Bc) check('business B may not view them', (await fn(Bc, 'screenshot-view', { case_id: own.id })) === 404);
    }

    // ---- 4. extraction refused while spending is off (precondition checked FIRST; nothing is created)
    const spend = await rpc(F, 'founder_extraction_spend_summary');
    const off = spend.ok && spend.body?.enabled === false;
    check('extraction spending is OFF', off, JSON.stringify({ enabled: spend.body?.enabled, allowance: spend.body?.monthly_allowance_usd }));
    const target = own ?? foreign;
    if (off && target) {
      const r = await rpc(F, 'founder_request_extraction', { p_case_id: target.id, p_idempotency_key: crypto.randomUUID() });
      check('the founder cannot start an extraction while it is off', ['EXTRACTION_DISABLED', 'PROCESSOR_NOT_APPROVED'].includes(r.code), r.code);
    } else out('SKIP', 'extraction refusal not attempted (spending not confirmed off, or no screenshot case)');
    check('a business account cannot run the extraction function', [401, 403].includes(await fn(A, 'extract-screenshots', { job_id: crypto.randomUUID() })));

    // ---- 5. transcript review and confirmation restrictions
    if (foreign) {
      check('the approved business cannot read another business\'s transcript state', (await rpc(A, 'client_transcript_state', { p_case_id: foreign.id })).code === 'NOT_FOUND');
      // Stage 3A-1: confirmation is the founder's; a version that was never reviewed is still refused
      const fc = await rpc(F, 'client_confirm_transcript', { p_case_id: foreign.id, p_version: 1, p_sha256: '0'.repeat(64) });
      check('the founder cannot confirm a transcript version that was not reviewed', !fc.ok && ['STALE_VERSION', 'INVALID_STATE', 'FORBIDDEN'].includes(fc.code), fc.code);
      check('the approved business cannot confirm another business\'s transcript', !(await rpc(A, 'client_confirm_transcript', { p_case_id: foreign.id, p_version: 1, p_sha256: '0'.repeat(64) })).ok);
      check('the approved business cannot reorder or rebuild it', [403, 404].includes(await fn(A, 'rebuild-transcript', { case_id: foreign.id, order: [1], based_on_version: 1 })));
    }
    if (own) {
      const conf = await rpc(A, 'client_confirm_transcript', { p_case_id: own.id, p_version: 1, p_sha256: '0'.repeat(64) });
      check('the business cannot confirm a transcript (founder only)', !conf.ok && ['FORBIDDEN', 'STALE_VERSION', 'INVALID_STATE', 'NOT_FOUND'].includes(conf.code), conf.code);
      if (Bc) check('business B cannot reorder or rebuild it', [403, 404].includes(await fn(Bc, 'rebuild-transcript', { case_id: own.id, order: [1], based_on_version: 1 })));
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
