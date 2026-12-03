#!/usr/bin/env node
// Durable paid (Kimi) configuration of the Supabase STAGING project, for direct founder-dashboard
// analyses. Run by the "Supabase staging — paid analysis" GitHub Actions workflow (protected
// environment staging-paid); never by a schedule, never automatically.
//
//   node supabase/scripts/paid-staging.mjs readiness                  read-only check (no provider call)
//   node supabase/scripts/paid-staging.mjs activate                   Kimi settings + spending ON (USD 3 allowance)
//   node supabase/scripts/paid-staging.mjs deactivate                 spending OFF (the Kimi key is kept)
//   node supabase/scripts/paid-staging.mjs deactivate-and-remove-key  spending OFF and the paid settings deleted
//   node supabase/scripts/paid-staging.mjs diagnose                   read-only: the latest synthetic analysis's stored metadata
//                                                                     (status, contract error, tokens, cost, ledger, limits); no content
//   node supabase/scripts/paid-staging.mjs snapshot                   read-only, BEFORE a code-only function deploy: the function,
//                                                                     settings (digest), spending state and a data fingerprint, to
//                                                                     the file named by RRE_SNAPSHOT_FILE
//   node supabase/scripts/paid-staging.mjs analysis-quiet-check before|after
//                                                                     read-only: the Kimi key is shared by analyses and the vision
//                                                                     harness (Tier 0: 3 requests/minute); before = refuse if an
//                                                                     analysis is in progress; after = report any analysis started
//                                                                     during the benchmark (results possibly rate-limit affected)
//   node supabase/scripts/paid-staging.mjs function-verify            read-only, AFTER it: the new code is deployed (wording marker),
//                                                                     and prompts, model, timeouts, JWT check, settings, spending and
//                                                                     every case, analysis, approval and ledger row are unchanged
//
// Environment: SUPABASE_ACCESS_TOKEN (all), KIMI_API_KEY (activate; readiness compares its digest).
//              SUPABASE_FUNCTIONS_TOKEN (optional; snapshot and function-verify only): the temporary project-scoped deploy
//              token, used ONLY for GET reads of the function's metadata and code and of the settings list (the standing
//              token is read-only for the database and has no Edge Functions read). Database checks keep SUPABASE_ACCESS_TOKEN.
// Neither is ever printed: every line of output passes through redact().
//
// What it NEVER does: call the Kimi (Moonshot) API, start an analysis, send anything to a
// prospect, raise a limit, or touch any project but staging. The only function request it makes
// carries NO credential (to prove the platform JWT check refuses it before the function runs).
//
// Every database change is ONE atomic statement (a DO block) keyed on the configuration table's
// exact singleton key (id = true; the schema is inspected first), asserting the number of rows
// each update changed; any failed assertion raises and the whole change rolls back.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { deployedProblems, kimiDeployedProblems } from './function-source-guard.mjs';
import { accessToken, providerKeyProblem, trimEdges } from './live-guards.mjs';
import { scenarioText, SCENARIOS } from './synthetic-scenarios.mjs';

export const REF = 'aqwdwswpmbnzmkvyuqil';
const MGMT = 'https://api.supabase.com';
const FUNCTION_URL = `https://${REF}.supabase.co/functions/v1/analyze-case`;
// Stage 3C: the analysis worker (platform JWT check OFF; a fresh single-use database token is its gate)
const WORKER_URL = `https://${REF}.supabase.co/functions/v1/analysis-worker`;
const WORKER = 'analysis-worker';
export const FRONTEND_URL = 'https://revenue-recovery-v0.pages.dev';
const FN = 'analyze-case';
const FAKE_MODEL = 'FAKE-PROVIDER-NOT-AI';
export const KIMI = Object.freeze({ model: 'kimi-k3', in: 3, out: 15, cap: 8000 });
export const PER_ANALYSIS_CAP_USD = 1;
export const ALLOWANCE_USD = 3;
/** The prompt version of THIS checkout (prompts.ts), so the checks follow a reviewed prompt change instead of pinning one. */
export const PROMPT_VERSION = (() => {
  const src = readFileSync(new URL('../functions/_shared/analysis-pipeline/prompts.ts', import.meta.url), 'utf8');
  const v = /export const PROMPT_VERSION = '([^']{1,50})';/.exec(src)?.[1];
  if (!v) throw new Error('prompts.ts: PROMPT_VERSION not found');
  return v;
})();
/**
 * The only prompt changes a code-only function deploy may make, reviewed here (deployed version -> this checkout's
 * version). Stage 3D: the evaluation-candidate prompts rre-7c-eval-analyst-v11+reviewer-v10 (commercial delivery + 3D-2; the v10/v9 label was never deployed), and its
 * rollback. (Stage 3B's v8.1 <-> v9 pair is retired: v9 is what staging runs.)
 */
export const PROMPT_TRANSITIONS = Object.freeze({
  'rre-7a-bdi-analyst-v9+reviewer-v8': 'rre-7c-eval-analyst-v11+reviewer-v10',
  'rre-7c-eval-analyst-v11+reviewer-v10': 'rre-7a-bdi-analyst-v9+reviewer-v8',
});
/** What the deployed bundle must contain besides the reviewed safeguards: the fixed model and the contract-id fix (9f5bf4c). */
export const DEPLOYED_MARKERS = ["KIMI_MODEL = 'kimi-k3'", PROMPT_VERSION, 'provider.answer_unparsable'];
/** What the live frontend must contain: the founder's paid action, its confirmation, and the spending gate. */
export const FRONTEND_MARKERS = ['Run paid analysis', 'The total permitted cost is capped at $1.', 'founder_ai_spend_summary'];
const PAID_SETTINGS = ['ANALYSIS_PROVIDER', 'ALLOW_PAID_PROVIDER', 'KIMI_API_KEY'];
/** Settings that must be ABSENT while Kimi is the provider (another provider, the fake, model overrides). */
const FORBIDDEN_WITH_KIMI = /^(ALLOW_FAKE_PROVIDER|ANTHROPIC_[A-Z0-9_]*|ANALYST_MODEL|REVIEWER_MODEL)$/;
const ANALYSABLE = ['SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (s) => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- output: never a credential
const secrets = [];
const redact = (s) => { let t = String(s); for (const v of secrets) if (v) t = t.split(v).join('[REDACTED]'); return t; };
const summary = [];
const out = (...a) => { const l = redact(a.join(' ')); console.log(l); summary.push(l); };
class Stop extends Error {}
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  out(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}
const must = (name, ok, detail) => { if (!check(name, ok, detail)) throw new Stop(name); };

// ---------------------------------------------------------------- Management API
let TOKEN = '';    // SUPABASE_ACCESS_TOKEN: database checks, and settings writes (activate/deactivate)
let FN_TOKEN = ''; // SUPABASE_FUNCTIONS_TOKEN (snapshot/function-verify only): function and settings READS, never a write
/** The temporary token is used only for GET of the function (metadata, code) and of the settings list. */
export const functionsRead = (method, path) => method === 'GET' && /^\/(functions\/[a-z0-9-]+(\/body)?|secrets)$/.test(path);
async function mgmt(path, { method = 'GET', body, raw = false } = {}) {
  const useFn = Boolean(FN_TOKEN) && functionsRead(method, path);
  const token = useFn ? FN_TOKEN : TOKEN;
  const credential = useFn ? 'SUPABASE_FUNCTIONS_TOKEN (temporary deploy token)' : 'SUPABASE_ACCESS_TOKEN';
  let res;
  try {
    res = await fetch(`${MGMT}/v1/projects/${REF}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new Stop(`Management API unreachable (${e?.name ?? 'error'})`);
  }
  const where = `${method} ${path.split('?')[0]}`;
  if (res.status === 401) throw new Stop(`the access token was rejected (401) for ${where} (credential: ${credential}): expired, revoked or wrong`);
  if (res.status === 403) throw new Stop(`the access token lacks a permission for ${where} (credential: ${credential})`);
  if (!res.ok) {
    let msg = '';
    try { const j = await res.json(); msg = typeof j?.message === 'string' ? j.message : ''; } catch { /* no body */ }
    // Only our own raised messages (RRE_…) are shown in full; anything else by status only.
    const own = /RRE_[A-Z]+: [^\n]{0,300}/.exec(msg)?.[0];
    throw new Stop(`Management API answered HTTP ${res.status} for ${where}${own ? `: ${own}` : ''}`);
  }
  if (raw) return new Uint8Array(await res.arrayBuffer());
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
/** A read query: exactly one row with one json column `r`. */
async function read(tag, query) {
  const rows = await mgmt('/database/query', { method: 'POST', body: { query: `/* rre:${tag} */ select (${query}) as r` } });
  if (!Array.isArray(rows) || rows.length !== 1 || !('r' in rows[0])) throw new Stop(`unexpected answer to ${tag}`);
  return typeof rows[0].r === 'string' ? JSON.parse(rows[0].r) : rows[0].r;
}
/** A change: one DO block (atomic; any raise rolls the whole block back). */
async function change(tag, doBlock) {
  if (!/^do \$rre\$[\s\S]*\$rre\$;$/.test(doBlock)) throw new Stop(`internal: ${tag} is not a single DO block`);
  await mgmt('/database/query', { method: 'POST', body: { query: `/* rre:${tag} */ ${doBlock}` } });
}

// ---------------------------------------------------------------- schema and state
export const SCHEMA_SQL = `json_build_object(
  'id_type', (select data_type from information_schema.columns where table_schema = 'private' and table_name = 'ai_spend_config' and column_name = 'id'),
  'pk', (select coalesce(json_agg(a.attname order by a.attname), '[]'::json) from pg_index i
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
          where i.indrelid = 'private.ai_spend_config'::regclass and i.indisprimary),
  'id_check', exists (select 1 from pg_constraint where conrelid = 'private.ai_spend_config'::regclass and contype = 'c'
                        and pg_get_constraintdef(oid) = 'CHECK (id)'),
  'rows', (select count(*) from private.ai_spend_config),
  'key_rows', (select count(*) from private.ai_spend_config where id = true))`;

/** The singleton key is exactly `id = true`: a boolean primary key constrained to true, one row. */
export function schemaProblem(s) {
  if (!s || s.id_type !== 'boolean') return 'private.ai_spend_config.id is not a boolean column';
  if (JSON.stringify(s.pk) !== '["id"]') return 'private.ai_spend_config primary key is not exactly (id)';
  if (s.id_check !== true) return 'private.ai_spend_config has no CHECK (id) constraint';
  if (Number(s.rows) !== 1 || Number(s.key_rows) !== 1) return `private.ai_spend_config must hold exactly one row with id = true (rows ${s.rows}, id = true ${s.key_rows})`;
  return null;
}

// 'committed' is the body of the private committed-spend function, inlined: a read-only access token may read tables but
// not execute private functions (staging run 70). tests/pipeline/readOnlyToken.spec.ts pins that both always agree.
export const STATE_SQL = `json_build_object(
  'enabled', (select enabled from private.ai_spend_config where id = true),
  'budget', (select budget_usd from private.ai_spend_config where id = true),
  'stop', (select stop_at_usd from private.ai_spend_config where id = true),
  'max', (select max_reservation_usd from private.ai_spend_config where id = true),
  'limits', (select json_build_object('founder_24h', founder_attempts_24h, 'case_24h', case_attempts_24h, 'case_total', case_attempts_total)
               from private.ai_spend_config where id = true),
  'committed', (select coalesce(sum(case when l.status in ('SETTLED', 'RECONCILED') then l.actual_usd
                                         else greatest(l.reserved_usd, coalesce(l.actual_usd, 0)) end), 0)
                from private.ai_spend_ledger l),
  'unsettled', (select count(*) from private.ai_spend_ledger where status in ('RESERVED', 'HELD')),
  'models', (select coalesce(json_agg(json_build_object('model', model, 'in', input_usd_per_mtok, 'out', output_usd_per_mtok,
               'cap', max_output_tokens, 'active', active) order by model), '[]'::json) from private.ai_model_prices))`;

const kimiRow = (s) => s.models.find((m) => m.model === KIMI.model);
const reviewedKimi = (r) => !!r && Number(r.in) === KIMI.in && Number(r.out) === KIMI.out && Number(r.cap) === KIMI.cap;

// ---------------------------------------------------------------- the database changes
export const ACTIVATE_SQL = `do $rre$
declare
  v_cfg private.ai_spend_config;
  v_price private.ai_model_prices;
  v_committed numeric;
  v_stop numeric;
  v_budget numeric;
  v_n integer;
begin
  if (select count(*) from private.ai_spend_config) <> 1 then
    raise exception 'RRE_ACTIVATE: expected exactly one spending configuration row';
  end if;
  select * into v_cfg from private.ai_spend_config where id = true for update;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: no spending configuration row with id = true'; end if;
  if v_cfg.max_reservation_usd <> ${PER_ANALYSIS_CAP_USD} then
    raise exception 'RRE_ACTIVATE: the per-analysis cap is not USD ${PER_ANALYSIS_CAP_USD} (found %)', v_cfg.max_reservation_usd;
  end if;
  select * into v_price from private.ai_model_prices where model = '${KIMI.model}' for update;
  if not found or v_price.input_usd_per_mtok <> ${KIMI.in} or v_price.output_usd_per_mtok <> ${KIMI.out} or v_price.max_output_tokens <> ${KIMI.cap} then
    raise exception 'RRE_ACTIVATE: the ${KIMI.model} price row is not the reviewed USD ${KIMI.in} / ${KIMI.out} per million tokens with an output cap of ${KIMI.cap}';
  end if;
  if exists (select 1 from private.ai_model_prices where active and model not in ('${KIMI.model}', '${FAKE_MODEL}')) then
    raise exception 'RRE_ACTIVATE: another paid model is active';
  end if;
  if exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then
    raise exception 'RRE_ACTIVATE: a spending reservation is RESERVED or HELD; reconcile it first';
  end if;
  -- The allowance is lowered to USD ${ALLOWANCE_USD}, never raised.
  v_stop := least(v_cfg.stop_at_usd, ${ALLOWANCE_USD});
  v_budget := least(v_cfg.budget_usd, ${ALLOWANCE_USD});
  v_committed := private.ai_committed_usd();
  if v_committed + v_cfg.max_reservation_usd > v_stop then
    raise exception 'RRE_ACTIVATE: committed spending (USD %) leaves no room for a USD ${PER_ANALYSIS_CAP_USD} analysis under the USD % allowance', v_committed, v_stop;
  end if;
  update private.ai_model_prices set active = true where model = '${KIMI.model}';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: activating the ${KIMI.model} price changed % rows', v_n; end if;
  update private.ai_spend_config set budget_usd = v_budget, stop_at_usd = v_stop, enabled = true, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: the configuration update changed % rows', v_n; end if;
end $rre$;`;

export const DEACTIVATE_SQL = `do $rre$
declare
  v_n integer;
begin
  update private.ai_spend_config set enabled = false, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: the configuration update changed % rows', v_n; end if;
  update private.ai_model_prices set active = false where model = '${KIMI.model}';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: deactivating the ${KIMI.model} price changed % rows', v_n; end if;
end $rre$;`;

// ---------------------------------------------------------------- the deployed function
function decodeBody(bytes) {
  const b = Buffer.from(bytes);
  for (const t of [
    () => (b.subarray(0, 4).toString('latin1') === 'EZBR' ? brotliDecompressSync(b.subarray(4)) : null),
    () => (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : null),
    () => b,
  ]) {
    try { const r = t(); if (r) { const text = r.toString('latin1'); if (text.includes(FAKE_MODEL)) return text; } } catch { /* next */ }
  }
  return null;
}
async function checkFunction() {
  const fn = await mgmt(`/functions/${FN}`);
  must(`${FN} is ACTIVE with the platform JWT check ON`, fn?.status === 'ACTIVE' && fn?.verify_jwt === true,
    `status ${fn?.status}, verify_jwt ${fn?.verify_jwt}`);
  const src = decodeBody(await mgmt(`/functions/${FN}/body`, { raw: true }));
  // the deployed prompts are this commit's or a version this commit may replace (PROMPT_TRANSITIONS, reviewed)
  const reviewedPrompt = [PROMPT_VERSION, ...Object.keys(PROMPT_TRANSITIONS).filter((v) => PROMPT_TRANSITIONS[v] === PROMPT_VERSION)]
    .some((v) => (src ?? '').includes(`'${v}'`));
  const problems = [...deployedProblems(src ?? ''), ...kimiDeployedProblems(src ?? ''),
    ...DEPLOYED_MARKERS.filter((m) => m !== PROMPT_VERSION && !(src ?? '').includes(m)).map((m) => `missing: ${m}`),
    ...(reviewedPrompt ? [] : [`missing: ${PROMPT_VERSION} (or a reviewed previous prompt version)`])];
  must('the deployed code is the reviewed Kimi-capable version (model fixed to kimi-k3; contract-id fix present)', problems.length === 0,
    problems[0] ?? `version ${fn?.version ?? '?'}`);
  return { version: fn?.version ?? null, updatedAt: fn?.updated_at ?? null };
}

// ---------------------------------------------------------------- function settings (secrets)
async function settings() {
  const list = await mgmt('/secrets');
  if (!Array.isArray(list)) throw new Stop('unexpected answer when listing the function settings');
  return new Map(list.map((s) => [String(s?.name ?? ''), typeof s?.value === 'string' ? s.value : '']));
}
/** Proves the settings select Kimi, without reading any value: names, and SHA-256 digests where the API gives them. */
function checkSettings(s, kimiKey) {
  must('Kimi settings present: ANALYSIS_PROVIDER, ALLOW_PAID_PROVIDER, KIMI_API_KEY (values not shown)', PAID_SETTINGS.every((n) => s.has(n)));
  const forbidden = [...s.keys()].filter((n) => FORBIDDEN_WITH_KIMI.test(n));
  must('no fake-provider, Anthropic or model-override setting is present', forbidden.length === 0, forbidden.length ? forbidden.join(', ') : '');
  const hex = (v) => /^[0-9a-f]{64}$/.test(v);
  if ([...PAID_SETTINGS].every((n) => hex(s.get(n)))) {
    must('ANALYSIS_PROVIDER is "kimi" (digest)', s.get('ANALYSIS_PROVIDER') === sha('kimi'));
    must('ALLOW_PAID_PROVIDER is "staging-only" (digest)', s.get('ALLOW_PAID_PROVIDER') === sha('staging-only'));
    if (kimiKey) must('KIMI_API_KEY equals the protected GitHub secret (digest; value not shown)', s.get('KIMI_API_KEY') === sha(kimiKey));
  } else {
    // Without digests: with no fake or Anthropic setting, any ANALYSIS_PROVIDER other than kimi refuses every call.
    check('provider digests unavailable from the API; with no fake or Anthropic setting, only Kimi can run (anything else refuses every call)', true);
  }
}
async function writeKimiSettings(kimiKey) {
  await mgmt('/secrets', { method: 'POST', body: [
    { name: 'ANALYSIS_PROVIDER', value: 'kimi' }, { name: 'ALLOW_PAID_PROVIDER', value: 'staging-only' }, { name: 'KIMI_API_KEY', value: kimiKey },
  ] });
  const stale = [...(await settings()).keys()].filter((n) => FORBIDDEN_WITH_KIMI.test(n));
  if (stale.length) await mgmt('/secrets', { method: 'DELETE', body: stale });
}

// ---------------------------------------------------------------- the synthetic acceptance case
const CASE_PREFIX = 'DASH-PAID-';
const BUSINESS_SQL = `(select json_build_object('business_id', b.id, 'business_name', b.name, 'member', m.user_id)
   from public.businesses b join public.business_members m on m.business_id = b.id
  where b.name like 'Synthetic %'
  order by (b.name = 'Synthetic Autos A') desc, b.created_at, m.user_id limit 1)`;
const caseSql = (prefix) => `(select json_build_object('id', c.id, 'reference', c.reference, 'state', c.workflow_state, 'business', b.name,
     'analyses', (select count(*) from public.analyses a where a.case_id = c.id))
   from public.cases c join public.businesses b on b.id = c.business_id
  where c.reference like '${prefix}%' and c.workflow_state in (${ANALYSABLE.map((s) => `'${s}'`).join(', ')})
    and not exists (select 1 from public.analyses a where a.case_id = c.id)
  order by c.created_at desc limit 1)`;

async function prepareCase() {
  const existing = await read('case', caseSql(CASE_PREFIX));
  if (existing) return existing;
  const biz = await read('business', BUSINESS_SQL);
  if (!biz || !UUID.test(String(biz.member)) || !UUID.test(String(biz.business_id))) {
    throw new Stop('no synthetic test business (name starting "Synthetic ") with a member exists on staging');
  }
  const scenario = /academy/i.test(biz.business_name) ? 'academy-price' : 'car-price';
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const ref = `${CASE_PREFIX}${stamp}`;
  const text = scenarioText(scenario, stamp, biz.business_name);
  if (!text || text.includes('$rre_text$')) throw new Stop('internal: the synthetic conversation cannot be quoted');
  const key = crypto.randomUUID();
  // Serialised and re-checked inside the statement: two concurrent runs never both create a case.
  await change('casecreate', `do $rre$
declare v_case uuid;
begin
  perform pg_advisory_xact_lock(hashtext('rre-dash-paid-case'));
  if exists (select 1 from public.cases c where c.reference like '${CASE_PREFIX}%'
               and c.workflow_state in (${ANALYSABLE.map((x) => `'${x}'`).join(', ')})
               and not exists (select 1 from public.analyses a where a.case_id = c.id)) then
    return;
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', '${biz.member}', 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  v_case := public.client_create_case('${key}'::uuid, '${ref}', '${SCENARIOS[scenario].title.replace(/'/g, '')}', 'Other', 'TEXT', $rre_text$${text}$rre_text$);
  perform public.client_submit_case(v_case);
  execute 'reset role';
end $rre$;`);
  const made = await read('case', caseSql(CASE_PREFIX));
  if (!made) throw new Stop('the synthetic case was not found after creating it');
  return made;
}

/** As the founder and as the case's business, through the same functions and RLS the dashboard uses. Read-only. */
const accessSql = (caseId) => `do $rre$
declare
  v_founder uuid;
  v_member uuid;
  v_j jsonb;
  v_n integer;
begin
  if (select count(*) from public.founders) <> 1 then raise exception 'RRE_READY: expected exactly one founder'; end if;
  select user_id into v_founder from public.founders;
  select m.user_id into v_member from public.business_members m join public.cases c on c.business_id = m.business_id
   where c.id = '${caseId}' order by m.user_id limit 1;
  if v_member is null then raise exception 'RRE_READY: the case''s business has no member'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_founder, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  if (public.founder_ai_spend_summary() ->> 'enabled') is distinct from 'true' then
    raise exception 'RRE_READY: the founder''s spending summary does not say enabled (the Run paid analysis button would be hidden)';
  end if;
  if not exists (select 1 from public.cases where id = '${caseId}' and workflow_state in (${ANALYSABLE.map((s) => `'${s}'`).join(', ')})) then
    raise exception 'RRE_READY: the founder cannot see the case in an analysable state';
  end if;
  execute 'reset role';

  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from public.analyses;
  if v_n <> 0 then raise exception 'RRE_READY: a business account can read % analyses', v_n; end if;
  v_j := public.client_get_case('${caseId}');
  if v_j ?| array['output', 'observations', 'hypotheses', 'adversarial_review', 'recommendation', 'ai_proposed_message', 'model', 'analysis_id'] then
    raise exception 'RRE_READY: the business case view carries an internal field';
  end if;
  begin
    perform public.founder_ai_spend_summary();
    raise exception 'RRE_READY: a business account can read the spending summary';
  exception when others then if sqlerrm like 'RRE_READY:%' then raise; end if;
  end;
  begin
    perform public.founder_start_analysis('${caseId}');
    raise exception 'RRE_READY: a business account can start an analysis';
  exception when others then if sqlerrm like 'RRE_READY:%' then raise; end if;
  end;
  execute 'reset role';
end $rre$;`;

// ---------------------------------------------------------------- public endpoints (no credential sent)
async function checkPlatformJwt() {
  let status = 0;
  let own = false;
  try {
    const res = await fetch(FUNCTION_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"case_id": "00000000-0000-4000-8000-000000000000"}',
      redirect: 'error', signal: AbortSignal.timeout(30_000) });
    status = res.status;
    try { const j = await res.json(); own = JSON.stringify(Object.keys(j ?? {})) === '["outcome","code","analysis_id"]'; } catch { /* platform text */ }
  } catch { status = -1; }
  must('a request with no credential is refused by the platform before the function runs (no analysis, no provider call)', status === 401 && !own, `HTTP ${status}`);
}
/** Stage 3C: the worker is deployed from this commit, token-gated, and refuses a request without a token. */
export const WORKER_MARKERS = ['x-rre-worker-token', 'internal_worker_redeem', 'internal_job_claim', 'internal_job_dispatch',
  'invocationBudgetMs: 140_000', 'analystCallCapMs: 105_000', 'reviewerCallCapMs: 75_000'];
async function checkWorker() {
  let fn = null;
  try { fn = await mgmt(`/functions/${WORKER}`); } catch (e) { if (!(e instanceof Stop)) throw e; must('the analysis-worker function is deployed', false, e.message); }
  must('analysis-worker is ACTIVE with the platform JWT check OFF (database kicks carry a single-use token instead)',
    fn?.status === 'ACTIVE' && fn?.verify_jwt === false, `status ${fn?.status}, verify_jwt ${fn?.verify_jwt}`);
  const src = decodeBody(await mgmt(`/functions/${WORKER}/body`, { raw: true })) ?? '';
  const missing = [...WORKER_MARKERS, `'${PROMPT_VERSION}'`].filter((m) => !src.includes(m));
  must('analysis-worker code is this commit\'s staged worker (token gate, fenced claims, stage timing 140/105/75 s, prompts)', missing.length === 0,
    missing.length ? `missing: ${missing.join(' | ')}` : `version ${fn?.version}`);
  let status = 0;
  let body = '';
  try {
    const res = await fetch(WORKER_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000) });
    status = res.status;
    body = await res.text();
  } catch { status = -1; }
  must('a request to the worker without a token is refused (no claim, no provider call)', status === 401 && body.includes('UNAUTHORIZED'), `HTTP ${status}`);
}
async function checkFrontend() {
  let html = '';
  try { html = await (await fetch(`${FRONTEND_URL}/`, { signal: AbortSignal.timeout(30_000) })).text(); } catch { /* below */ }
  const scripts = [...html.matchAll(/<script[^>]+src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  let js = '';
  for (const s of scripts) {
    try { js += await (await fetch(`${FRONTEND_URL}${s}`, { signal: AbortSignal.timeout(30_000) })).text(); } catch { /* below */ }
  }
  const missing = FRONTEND_MARKERS.filter((m) => !js.includes(m));
  must(`the live frontend (${FRONTEND_URL}) has the founder's "Run paid analysis" action, its $1 confirmation and the spending gate`,
    scripts.length > 0 && missing.length === 0, missing.length ? `missing: ${missing.join(' | ')}` : `${scripts.length} script(s)`);
}

// ---------------------------------------------------------------- code-only function deploy (paid-function-deploy)
/** Must be in the deployed bundle after the deploy, unchanged: prompt version, model and the paid timeouts. */
export const FUNCTION_DEPLOY_MARKERS = [
  PROMPT_VERSION, "KIMI_MODEL = 'kimi-k3'",
  'PAID_ANALYST_TIMEOUT_MS = 80000', 'PAID_REVIEWER_TIMEOUT_MS = 45000', 'PAID_REVIEWER_RESERVE_MS = 35000',
  "env('ANALYZE_DEADLINE_MS') ?? '130000'", 'Math.min(130000, Math.max(30000,',
];

/**
 * Every literal text fragment of a TypeScript source (single-, double-quoted strings and template literals split at
 * their ${...} parts), skipping comments; fragments shorter than `min` non-blank characters are dropped. Used to prove
 * the COMPLETE analyst and reviewer prompt text (prompts.ts) is byte-for-byte in the deployed code before and after.
 */
export function literalFragments(src, min = 8) {
  const out = [];
  let i = 0;
  const push = (t) => { if (t.replace(/\s/g, '').length >= min) out.push(t); };
  const quoted = () => {
    const q = src[i++];
    let buf = '';
    while (i < src.length && src[i] !== q) { if (src[i] === '\\') buf += src[i++]; buf += src[i++]; }
    i++;
    push(buf);
  };
  const template = () => { // at the opening backtick
    let buf = '';
    i++;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { buf += src[i] + src[i + 1]; i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        push(buf); buf = '';
        i += 2;
        let depth = 1;
        while (i < src.length && depth > 0) {
          if (src[i] === '`') { template(); continue; }
          if (src[i] === "'" || src[i] === '"') { quoted(); continue; }
          if (src[i] === '{') depth++;
          else if (src[i] === '}') depth--;
          i++;
        }
        continue;
      }
      buf += src[i++];
    }
    i++;
    push(buf);
  };
  while (i < src.length) {
    if (src.startsWith('//', i)) { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i); if (e < 0) break; i = e + 2; continue; }
    if (src[i] === '`') { template(); continue; }
    if (src[i] === "'" || src[i] === '"') { quoted(); continue; }
    i++;
  }
  return out;
}
/** The deployed body is decoded as latin1 (byte for byte), so UTF-8 text is compared in that form too. */
const inBody = (src, text) => src.includes(Buffer.from(text, 'utf8').toString('latin1'));
async function promptFragments() {
  const fs = await import('node:fs');
  // import specifiers are module paths, not prompt text (a bundler may rewrite them)
  return literalFragments(fs.readFileSync(new URL('../functions/_shared/analysis-pipeline/prompts.ts', import.meta.url), 'utf8'))
    .filter((f) => !/^\.\.?\//.test(f));
}
/** The run deadline comes from ANALYZE_DEADLINE_MS (default and maximum 130000 ms): unset, or exactly 130000. */
function deadlineSetting(s) {
  if (!s.has('ANALYZE_DEADLINE_MS')) return 'not set (130 s default)';
  const v = s.get('ANALYZE_DEADLINE_MS');
  if (/^[0-9a-f]{64}$/.test(v)) return v === sha('130000') ? 'set to 130000 (digest)' : null;
  return null;
}
/** The rejected-recommendation wording of THIS checkout (so the same check proves a deploy and a rollback): the string
 *  literals of REJECTED_RECOMMENDATION.next_action.text in pipeline.ts. */
export function rejectedWording(pipelineSource) {
  const block = /REJECTED_RECOMMENDATION = \{[\s\S]*?\} as const;/.exec(pipelineSource)?.[0] ?? '';
  const text = /text: ([\s\S]*?),\n\s*\},/.exec(block)?.[1] ?? '';
  return [...text.matchAll(/'([^']{20,})'/g)].map((m) => m[1]);
}
const OLD_WORDING = 'No contact. The independent adversarial review rejected the original recommendation';
const NEW_WORDING = 'This is not a decision about the prospect';
/**
 * Full-row fingerprint of EVERY base table in the public and private schemas (cases, messages, screenshots, analyses,
 * approvals, recommendations, restrictions, outcomes, notes, audit log, businesses, members, spending configuration,
 * prices, ledger, ...): per table, the row count and an md5 over the md5 of each complete row (all columns, as text),
 * order-independent. Digests only: no content leaves the database. Not covered: Supabase's own schemas (auth, storage).
 */
export const FINGERPRINT_SQL = `(select json_object_agg(f.name, f.digest order by f.name) from (
    select t.table_schema || '.' || t.table_name as name,
      (xpath('/row/d/text()', query_to_xml(format(
        'select count(*) || '':'' || md5(coalesce(string_agg(md5(r::text), '','' order by md5(r::text)), '''')) as d from %I.%I r',
        t.table_schema, t.table_name), false, true, '')))[1]::text as digest
    from information_schema.tables t
    where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE') f)`;
/** Analyses in flight: a PENDING analysis, a case being analysed, or an unsettled reservation. */
// In flight = something that is (or may still be) running. A HELD reservation is NOT: it is set only when its analysis has
// ended with unknown usage, and it stays HELD until billing reconciliation (Stage 3C: it must not block a deploy).
export const IN_FLIGHT_SQL = `json_build_object(
  'pending_analyses', (select count(*) from public.analyses where status = 'PENDING'),
  'analyzing_cases', (select count(*) from public.cases where workflow_state = 'ANALYZING'),
  'unsettled', (select count(*) from private.ai_spend_ledger where status = 'RESERVED'),
  'staged_jobs', (select case when to_regclass('private.analysis_jobs') is null then 0 else (xpath('/row/n/text()', query_to_xml(
    'select count(*) as n from private.analysis_jobs where state in (''QUEUED'', ''RUNNING'')', false, true, '')))[1]::text::int end),
  'held_awaiting_reconciliation', (select count(*) from private.ai_spend_ledger where status = 'HELD'))`;
const tableSummary = (d) => `${Object.keys(d ?? {}).length} tables, ${Object.values(d ?? {}).reduce((n, v) => n + Number(String(v).split(':')[0]), 0)} rows`;
const settingsDigest = (m) => sha(JSON.stringify([...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
async function fetchSource() {
  const fn = await mgmt(`/functions/${FN}`);
  return { fn, src: decodeBody(await mgmt(`/functions/${FN}/body`, { raw: true })) ?? '' };
}

async function snapshot(kimiKey) {
  out('== Snapshot before a code-only function deploy (read-only; nothing changed)');
  const file = process.env.RRE_SNAPSHOT_FILE;
  if (!file) throw new Stop('RRE_SNAPSHOT_FILE is not set');
  const before = await checkFunction();
  const { src } = await fetchSource();
  const frags = await promptFragments();
  const absent = frags.filter((f) => !inBody(src, f));
  const deployedVersion = Object.keys(PROMPT_TRANSITIONS).find((v) => src.includes(`'${v}'`)) ?? null;
  if (deployedVersion && deployedVersion !== PROMPT_VERSION) {
    // a reviewed prompt change (PROMPT_TRANSITIONS): the deployed prompts are the previous approved version
    must(`a reviewed prompt change: deployed ${deployedVersion} -> this commit ${PROMPT_VERSION}`, PROMPT_TRANSITIONS[deployedVersion] === PROMPT_VERSION && !src.includes(`'${PROMPT_VERSION}'`));
  } else {
    must(`the complete analyst and reviewer prompt text of this commit (prompts.ts, ${frags.length} literal fragments) is exactly what is deployed now`,
      frags.length >= 10 && absent.length === 0, absent.length ? `${absent.length} fragment(s) differ, first: ${JSON.stringify(absent[0].slice(0, 60))}` : '');
  }
  const missing = FUNCTION_DEPLOY_MARKERS.filter((m) => m !== PROMPT_VERSION && !src.includes(m));
  must('deployed now: model kimi-k3, timeouts 80/45/35 s, run deadline 130 s', missing.length === 0, missing.length ? `missing: ${missing.join(' | ')}` : '');
  const s = await settings();
  checkSettings(s, kimiKey);
  const dl = deadlineSetting(s);
  must('ANALYZE_DEADLINE_MS is unset or 130000 (run deadline 130 s)', dl !== null, dl ?? 'set to another value');
  const flight = await read('inflight', IN_FLIGHT_SQL);
  must('no analysis in progress (no PENDING analysis, no ANALYZING case, no RESERVED reservation, no queued or running stage): a deploy cannot cut one off',
    Number(flight.pending_analyses) === 0 && Number(flight.analyzing_cases) === 0 && Number(flight.unsettled) === 0 && Number(flight.staged_jobs) === 0, JSON.stringify(flight));
  if (Number(flight.held_awaiting_reconciliation) > 0) out(`      ${flight.held_awaiting_reconciliation} HELD reservation(s) awaiting billing reconciliation (kept as they are; not in progress)`);
  const state = await readState();
  const data = await read('fingerprint', FINGERPRINT_SQL);
  out(`      function version ${before.version}; deadline ${dl}; ${fmtState(state)}`);
  out(`      data fingerprint: ${tableSummary(data)} (public and private schemas, full rows)`);
  (await import('node:fs')).writeFileSync(file, JSON.stringify({ version: before.version, settings: settingsDigest(s), state, data }));
}

async function functionVerify(kimiKey) {
  out('== Verify the code-only function deploy (read-only; no provider call, no analysis)');
  const file = process.env.RRE_SNAPSHOT_FILE;
  let snap;
  try { snap = JSON.parse((await import('node:fs')).readFileSync(file ?? '', 'utf8')); } catch { throw new Stop('no snapshot from before the deploy'); }
  const after = await checkFunction();
  must('a new function version was deployed', Number(after.version) > Number(snap.version), `version ${snap.version} -> ${after.version}`);
  const { fn, src } = await fetchSource();
  must('the function is ACTIVE with the platform JWT check ON', fn?.status === 'ACTIVE' && fn?.verify_jwt === true);
  const missing = FUNCTION_DEPLOY_MARKERS.filter((m) => !src.includes(m));
  must(`deployed code where it matters: prompt version ${PROMPT_VERSION} (this commit), model kimi-k3, timeouts 80/45/35 s, run deadline 130 s`,
    missing.length === 0, missing.length ? `missing: ${missing.join(' | ')}` : '');
  const frags = await promptFragments();
  const absent = frags.filter((f) => !inBody(src, f));
  must(`the complete analyst and reviewer prompt text is this commit's (all ${frags.length} literal fragments of prompts.ts)`,
    frags.length >= 10 && absent.length === 0, absent.length ? `${absent.length} fragment(s) differ` : '');
  const fs = await import('node:fs');
  const local = fs.readFileSync(new URL('../functions/_shared/analysis-pipeline/pipeline.ts', import.meta.url), 'utf8');
  const wording = rejectedWording(local);
  const isNew = wording.join('').includes(NEW_WORDING);
  must(`the deployed rejected-recommendation wording is this commit's (${isNew ? '"Draft withheld … not a decision about the prospect"' : 'previous "No contact."'})`,
    wording.length > 0 && wording.every((w) => inBody(src, w)) && src.includes(OLD_WORDING) === !isNew);
  const s = await settings();
  checkSettings(s, kimiKey);
  must('function settings unchanged (names and digests, values not shown), so the run deadline stays 130 s', settingsDigest(s) === snap.settings && deadlineSetting(s) !== null);
  const state = await readState();
  must('spending unchanged: enabled, cap, allowance, budget, committed, limits, model prices', JSON.stringify(state) === JSON.stringify(snap.state), fmtState(state));
  const data = await read('fingerprint', FINGERPRINT_SQL);
  const changed = Object.keys({ ...snap.data, ...data }).filter((k) => snap.data?.[k] !== data?.[k]);
  must('every row of every table in the public and private schemas is unchanged (full-row digests)', changed.length === 0,
    changed.length ? `changed: ${changed.join(', ')}` : tableSummary(data));
  await checkPlatformJwt();
  must('analyze-case queues Kimi analyses for the independent stages (Stage 3C: internal_job_enqueue)', src.includes('internal_job_enqueue'));
  await checkWorker();
}

// ---------------------------------------------------------------- no analysis during a vision benchmark
export const ANALYSES_SINCE_SQL = (since) => `json_build_object(
  'analyses', (select count(*) from public.analyses where created_at > '${since}'::timestamptz),
  'reservations', (select count(*) from private.ai_spend_ledger where created_at > '${since}'::timestamptz))`;
async function analysisQuietCheck(phase) {
  const file = process.env.RRE_QUIET_FILE;
  if (!file) throw new Stop('RRE_QUIET_FILE is not set');
  const fs = await import('node:fs');
  if (phase === 'before') {
    out('== Before the vision benchmark: no psychological analysis may run at the same time (shared Kimi key, 3 requests/minute)');
    const flight = await read('inflight', IN_FLIGHT_SQL);
    must('no analysis in progress (no PENDING analysis, no ANALYZING case, no RESERVED reservation, no queued or running stage)',
      Number(flight.pending_analyses) === 0 && Number(flight.analyzing_cases) === 0 && Number(flight.unsettled) === 0 && Number(flight.staged_jobs) === 0, JSON.stringify(flight));
    const now = (await read('now', `json_build_object('t', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))`))?.t;
    if (typeof now !== 'string' || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(now)) throw new Stop('could not read the database time');
    fs.writeFileSync(file, now);
    out(`      start ${now}. Do not run a paid analysis from the founder screen until this run has finished.`);
    return;
  }
  out('== After the vision benchmark: analyses started during it (read-only)');
  let since = '';
  try { since = fs.readFileSync(file, 'utf8').trim(); } catch { /* below */ }
  if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(since)) throw new Stop('no start time recorded (the before-check did not run)');
  const n = await read('since', ANALYSES_SINCE_SQL(since));
  must('no psychological analysis started during the benchmark (otherwise its Kimi requests shared the rate limit)',
    Number(n.analyses) === 0 && Number(n.reservations) === 0, `${n.analyses} analyses, ${n.reservations} reservations since ${since}`);
}

// ---------------------------------------------------------------- the commands
async function readState() {
  const schema = await read('schema', SCHEMA_SQL);
  const problem = schemaProblem(schema);
  must('spending configuration schema: singleton key is exactly id = true (boolean primary key, CHECK (id), one row)', !problem, problem ?? '');
  const s = await read('state', STATE_SQL);
  if (!s || typeof s.enabled !== 'boolean' || !Array.isArray(s.models)) throw new Stop('could not read the spending state');
  return s;
}
const fmtState = (s) => `enabled ${s.enabled}; per-analysis cap USD ${Number(s.max)}; allowance (stop) USD ${Number(s.stop)} of budget USD ${Number(s.budget)}; `
  + `committed USD ${Number(s.committed)}; limits ${s.limits?.founder_24h}/founder/24h, ${s.limits?.case_24h}/case/24h, ${s.limits?.case_total}/case total`;

// Stage 3A read-only preflight (before stage3a_deploy.sql): works with a READ-ONLY access token — table reads only, no
// private function, no write. Each line is a fact the founder and the architect check before approving the deployment.
export const STAGE3A_PREFLIGHT_SQL = `json_build_object(
  'stage3a_installed', to_regclass('public.case_transcripts') is not null,
  'stage2_present', to_regclass('private.ai_spend_ledger') is not null and to_regclass('public.analyses') is not null,
  'businesses', (select coalesce(json_agg(json_build_object('id', b.id, 'name', b.name,
                   'cases', (select count(*) from public.cases c where c.business_id = b.id)) order by b.name), '[]'::json) from public.businesses b),
  'screenshot_cases', (select coalesce(json_agg(json_build_object('reference', c.reference, 'state', c.workflow_state) order by c.reference), '[]'::json)
                         from public.cases c where c.conversation_source = 'SCREENSHOTS'),
  'pending_analyses', (select count(*) from public.analyses where status = 'PENDING'))`;
export const STAGE3A_PREFLIGHT_READS = [IN_FLIGHT_SQL, STATE_SQL, STAGE3A_PREFLIGHT_SQL];

// the approved synthetic test business (supabase/deploy/stage3a-deploy.json): every case, WITHOUT conversation text,
// so the founder can confirm they are all synthetic before the deployment
export const BUSINESS_INVENTORY_SQL = (id) => `(select coalesce(json_agg(json_build_object('reference', c.reference, 'source', c.conversation_source,
    'state', c.workflow_state, 'created', to_char(c.created_at, 'YYYY-MM-DD'),
    'messages', (select count(*) from public.case_messages m where m.case_id = c.id),
    'screenshots', (select count(*) from public.case_screenshots s where s.case_id = c.id),
    'analyses', (select count(*) from public.analyses a where a.case_id = c.id)) order by c.created_at), '[]'::json)
  from public.cases c where c.business_id = '${id}'::uuid)`;

async function stage3aPreflight() {
  out('== Stage 3A preflight (read-only: table reads only; nothing is changed; works with a read-only access token)');
  const p = await read('stage3a-preflight', STAGE3A_PREFLIGHT_SQL);
  must('Stage 3A is NOT yet installed (case_transcripts absent)', p.stage3a_installed === false, p.stage3a_installed ? 'already installed: do not run stage3a_deploy.sql again' : '');
  must('the Stage 2 baseline is present (spending ledger, analyses)', p.stage2_present === true);
  const flight = await read('inflight', IN_FLIGHT_SQL);
  must('no analysis in progress (no PENDING analysis, no ANALYZING case, no RESERVED reservation, no queued or running stage)',
    Number(flight.pending_analyses) === 0 && Number(flight.analyzing_cases) === 0 && Number(flight.unsettled) === 0 && Number(flight.staged_jobs) === 0, JSON.stringify(flight));
  const st = await read('state', STATE_SQL);
  out(`      analysis spending: ${fmtState(st)}`);
  out(`      businesses (all become UNCLASSIFIED at deployment; classify the synthetic ones SYNTHETIC before any analysis):`);
  for (const b of p.businesses ?? []) out(`        ${b.id} | ${b.name} | ${b.cases} case(s)`);
  out(`      screenshot cases (VER-C-COMPLEX is expected and left untouched): ${(p.screenshot_cases ?? []).map((c) => `${c.reference}=${c.state}`).join(', ') || 'none'}`);
  const fs = await import('node:fs');
  const cfg = JSON.parse(fs.readFileSync(new URL('../deploy/stage3a-deploy.json', import.meta.url), 'utf8'));
  // the isolated synthetic test business (created by the deployment's "provision" step) and its one member account
  const sb = await read('sandbox', SANDBOX_BUSINESS_SQL(cfg.synthetic_business_id, cfg.synthetic_business_name));
  out(`      sandbox "${cfg.synthetic_business_name}" ${cfg.synthetic_business_id}: ${sb.exists ? `exists, ${sb.cases} case(s), ${sb.members} member(s), class ${sb.data_class ?? 'n/a'}` : 'absent (the deployment creates it)'}`);
  must(`the sandbox "${cfg.synthetic_business_name}" is absent or exactly that business with ZERO cases, and no other business uses its name`,
    sb.other_with_name === 0 && (!sb.exists || (sb.name_ok && Number(sb.cases) === 0)));
  const member = String(process.env.SANDBOX_MEMBER_USER_ID ?? '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(member)) {
    out('INFO  sandbox member account: not given (workflow input sandbox_member_user_id); the deployment requires it');
    return;
  }
  let m = null;
  try { m = await read('sandbox-member', SANDBOX_MEMBER_SQL(member)); } catch (e) {
    out(`INFO  sandbox member account: not readable with the read-only token (${e?.message ?? 'error'}); the deployment re-checks it before any change`);
    return;
  }
  const problem = sandboxMemberProblem(m, cfg.synthetic_business_id);
  must('the sandbox member account is invited, confirmed, has a password, has signed in, is not the founder and belongs to no other business', !problem, problem ?? '');
}

// shared with stage3a-deploy.mjs (gates and the provision check)
export const SANDBOX_BUSINESS_SQL = (id, name) => `(select json_build_object(
  'exists', exists (select 1 from public.businesses where id = '${id}'::uuid),
  'name_ok', exists (select 1 from public.businesses where id = '${id}'::uuid and name = '${name}'),
  'other_with_name', (select count(*) from public.businesses where name = '${name}' and id <> '${id}'::uuid),
  'cases', (select count(*) from public.cases where business_id = '${id}'::uuid),
  'members', (select count(*) from public.business_members where business_id = '${id}'::uuid),
  'data_class', (select to_jsonb(b) ->> 'data_class' from public.businesses b where id = '${id}'::uuid)))`;
export const SANDBOX_MEMBER_SQL = (uid) => `(select json_build_object(
  'exists', exists (select 1 from auth.users where id = '${uid}'::uuid),
  'ready', exists (select 1 from auth.users where id = '${uid}'::uuid and email_confirmed_at is not null and last_sign_in_at is not null and coalesce(encrypted_password, '') <> ''),
  'founder', exists (select 1 from public.founders where user_id = '${uid}'::uuid),
  'business', (select business_id from public.business_members where user_id = '${uid}'::uuid)))`;
export function sandboxMemberProblem(m, sandboxId) {
  if (!m?.exists) return 'the account does not exist (invite it first)';
  if (!m.ready) return 'the invitation is not finished (confirm the email, set a password, sign in once)';
  if (m.founder) return 'it is the founder account';
  if (m.business && m.business !== sandboxId) return 'it already belongs to another business';
  return null;
}

async function readiness(kimiKey) {
  out('== Readiness (read-only; no provider call, no analysis)');
  const fn = await checkFunction();
  checkSettings(await settings(), kimiKey);
  const s = await readState();
  out(`      ${fmtState(s)}`);
  must('spending is enabled', s.enabled === true);
  must(`the per-analysis cap is USD ${PER_ANALYSIS_CAP_USD}`, Number(s.max) === PER_ANALYSIS_CAP_USD);
  must(`the allowance is at most USD ${ALLOWANCE_USD} and leaves room for one USD ${PER_ANALYSIS_CAP_USD} analysis`,
    Number(s.stop) <= ALLOWANCE_USD && Number(s.committed) + PER_ANALYSIS_CAP_USD <= Number(s.stop), `committed USD ${Number(s.committed)}`);
  must(`${KIMI.model} is active at the reviewed USD ${KIMI.in} / ${KIMI.out} per million tokens, cap ${KIMI.cap}`, reviewedKimi(kimiRow(s)) && kimiRow(s).active === true);
  must('no other paid model is active', !s.models.some((m) => m.active && m.model !== KIMI.model && m.model !== FAKE_MODEL));
  must('no reservation is RESERVED or HELD', Number(s.unsettled) === 0);
  const c = await read('case', caseSql(CASE_PREFIX));
  must('an eligible synthetic case exists (analysable state, no analysis yet)', !!c && UUID.test(String(c.id)), c ? `${c.reference} (${c.business}), ${c.state}` : 'none');
  await change('access', accessSql(c.id));
  check('as the founder: spending summary says enabled, the case is visible and analysable (the button shows)', true);
  check('as the business: no analysis readable, no internal field, no spending summary, cannot start an analysis', true);
  await checkPlatformJwt();
  await checkFrontend();
  return { fn, state: s, case: c };
}

async function activate(kimiKey) {
  out('== Activation (Kimi settings, then spending on; never a provider call)');
  const before = await readState();
  out(`      before: ${fmtState(before)}`);
  must(`the ${KIMI.model} price row is the reviewed USD ${KIMI.in} / ${KIMI.out}, cap ${KIMI.cap}`, reviewedKimi(kimiRow(before)), 'nothing changed');
  must('no reservation is RESERVED or HELD', Number(before.unsettled) === 0, 'nothing changed');
  must(`committed spending leaves room for one USD ${PER_ANALYSIS_CAP_USD} analysis under USD ${ALLOWANCE_USD}`,
    Number(before.committed) + PER_ANALYSIS_CAP_USD <= Math.min(Number(before.stop), ALLOWANCE_USD), `committed USD ${Number(before.committed)}; nothing changed`);
  await checkFunction();
  await writeKimiSettings(kimiKey);
  checkSettings(await settings(), kimiKey);
  await change('activate', ACTIVATE_SQL);
  const after = await readState();
  out(`      after:  ${fmtState(after)}`);
  must('spending enabled, cap USD 1, allowance at most USD 3, kimi-k3 active, limits unchanged',
    after.enabled === true && Number(after.max) === PER_ANALYSIS_CAP_USD && Number(after.stop) <= ALLOWANCE_USD && Number(after.budget) <= ALLOWANCE_USD
    && kimiRow(after)?.active === true && JSON.stringify(after.limits) === JSON.stringify(before.limits));
  const c = await prepareCase();
  out(`      synthetic case: ${c.reference} (${c.business}), ${c.state}`);
  return readiness(kimiKey);
}

async function deactivate(removeKey) {
  out(`== Deactivation (spending off${removeKey ? '; paid settings deleted' : '; the Kimi key is kept'})`);
  await readState();
  await change('deactivate', DEACTIVATE_SQL);
  const s = await readState();
  out(`      after: ${fmtState(s)}`);
  must('spending is disabled and kimi-k3 is inactive', s.enabled === false && kimiRow(s)?.active === false);
  const names = await settings();
  if (removeKey) {
    const paid = [...names.keys()].filter((n) => PAID_SETTINGS.includes(n) || FORBIDDEN_WITH_KIMI.test(n));
    if (paid.length) await mgmt('/secrets', { method: 'DELETE', body: paid });
    const left = [...(await settings()).keys()].filter((n) => PAID_SETTINGS.includes(n) || FORBIDDEN_WITH_KIMI.test(n));
    must('the paid provider settings are deleted (the function now refuses every call until a provider is configured)', left.length === 0, left.join(', '));
  } else {
    check('the Kimi key is kept (an ordinary shutdown never deletes it)', names.has('KIMI_API_KEY'), names.has('KIMI_API_KEY') ? '' : 'it was not present');
  }
}

/**
 * Read-only diagnosis of the latest analysis of the newest synthetic (DASH-PAID-) case: stored metadata only.
 * Never prints conversation text, the analysis output or any model answer (a rejected output is not stored).
 */
export const DIAGNOSE_SQL = `(select json_build_object(
    'reference', c.reference, 'case_state', c.workflow_state,
    'analysis_version', a.version, 'status', a.status, 'model', a.model, 'prompt_version', a.prompt_version,
    'input_tokens', a.input_tokens, 'output_tokens', a.output_tokens, 'estimated_cost_usd', a.estimated_cost_usd,
    'output_stored', a.output is not null, 'error', left(a.error, 600),
    'ledger', (select json_build_object('status', l.status, 'reserved_usd', l.reserved_usd, 'actual_usd', l.actual_usd, 'settled_by', l.settled_by,
        'analyst_dispatched', l.analyst_dispatched_at is not null, 'reviewer_dispatched', l.reviewer_dispatched_at is not null,
        'analyst_tokens', json_build_array(l.analyst_input_tokens, l.analyst_output_tokens),
        'reviewer_tokens', json_build_array(l.reviewer_input_tokens, l.reviewer_output_tokens), 'overrun', l.overrun)
      from private.ai_spend_ledger l where l.analysis_id = a.id),
    'case_attempts_24h', (select count(*) from private.ai_spend_ledger l where l.case_id = c.id and l.created_at > now() - interval '24 hours'),
    'case_attempts_total', (select count(*) from private.ai_spend_ledger l where l.case_id = c.id))
  from public.cases c join public.analyses a on a.case_id = c.id
  where c.reference like '${CASE_PREFIX}%'
  order by c.created_at desc, a.version desc limit 1)`;

/** Timing and usage of the last paid analyses (all cases): durations from the ledger's own timestamps. No content. */
export const HISTORY_SQL = `(select coalesce(json_agg(h order by h.created_at desc), '[]'::json) from (
    select a.created_at, c.reference, a.version, a.status, a.prompt_version, left(a.error, 80) as error,
      l.status as ledger, l.reserved_usd, l.actual_usd,
      l.analyst_input_tokens as a_in, l.analyst_output_tokens as a_out, l.reviewer_input_tokens as r_in, l.reviewer_output_tokens as r_out,
      round(extract(epoch from (coalesce(l.reviewer_dispatched_at, a.completed_at) - l.analyst_dispatched_at))::numeric, 1) as analyst_s,
      round(extract(epoch from (a.completed_at - l.reviewer_dispatched_at))::numeric, 1) as reviewer_s,
      round(extract(epoch from (a.completed_at - a.created_at))::numeric, 1) as total_s
    from private.ai_spend_ledger l join public.analyses a on a.id = l.analysis_id join public.cases c on c.id = a.case_id
    where l.analyst_dispatched_at is not null
    order by a.created_at desc limit 10) h)`;

async function diagnose() {
  out('== Diagnosis (read-only; no provider call, no analysis, no change; no conversation or model content)');
  const hist = await read('history', HISTORY_SQL);
  out('      last paid analyses (newest first): when | case | v | status | prompt | ledger | reserved/actual USD | analyst in/out tokens | reviewer in/out | analyst s | reviewer s | total s | error');
  for (const h of hist ?? []) {
    out(`      ${h.created_at} | ${h.reference} | v${h.version} | ${h.status} | ${h.prompt_version} | ${h.ledger} | ${h.reserved_usd}/${h.actual_usd ?? '-'} | `
      + `${h.a_in ?? '-'}/${h.a_out ?? '-'} | ${h.r_in ?? '-'}/${h.r_out ?? '-'} | ${h.analyst_s ?? '-'} | ${h.reviewer_s ?? '-'} | ${h.total_s ?? '-'} | ${h.error ?? ''}`);
  }
  const d = await read('diagnose', DIAGNOSE_SQL);
  if (!d) throw new Stop('no analysis of a synthetic case was found');
  out(`      case ${d.reference}: state ${d.case_state}; analysis v${d.analysis_version} ${d.status}; model ${d.model}; prompt ${d.prompt_version}`);
  out(`      tokens in ${d.input_tokens} / out ${d.output_tokens}; estimated cost USD ${d.estimated_cost_usd}; output stored: ${d.output_stored}`);
  out(`      error: ${d.error ?? '(none)'}`);
  const l = d.ledger;
  out(l ? `      ledger: ${l.status} (${l.settled_by ?? '-'}); reserved USD ${l.reserved_usd}; actual USD ${l.actual_usd}; overrun ${l.overrun}; `
    + `analyst dispatched ${l.analyst_dispatched} tokens ${JSON.stringify(l.analyst_tokens)}; reviewer dispatched ${l.reviewer_dispatched} tokens ${JSON.stringify(l.reviewer_tokens)}`
    : '      ledger: no reservation recorded');
  out(`      case attempts: ${d.case_attempts_24h} in 24h, ${d.case_attempts_total} in total`);
  out(`      ${fmtState(await readState())}`);
}

async function main() {
  const cmd = process.argv[2];
  if (!['readiness', 'activate', 'deactivate', 'deactivate-and-remove-key', 'diagnose', 'snapshot', 'function-verify', 'analysis-quiet-check', 'stage3a-preflight'].includes(cmd ?? '')) {
    console.error('usage: paid-staging.mjs readiness|activate|deactivate|deactivate-and-remove-key|diagnose|snapshot|function-verify|analysis-quiet-check before|after|stage3a-preflight');
    return 2;
  }
  const pat = accessToken(process.env.SUPABASE_ACCESS_TOKEN);
  if (pat.problem) { console.error(`refused: SUPABASE_ACCESS_TOKEN: ${pat.problem}`); return 2; }
  TOKEN = pat.token;
  secrets.push(TOKEN, process.env.SUPABASE_ACCESS_TOKEN);
  if ((process.env.SUPABASE_FUNCTIONS_TOKEN ?? '') !== '') {
    secrets.push(process.env.SUPABASE_FUNCTIONS_TOKEN, trimEdges(process.env.SUPABASE_FUNCTIONS_TOKEN));
    if (cmd !== 'snapshot' && cmd !== 'function-verify') { console.error(`refused: SUPABASE_FUNCTIONS_TOKEN is only for snapshot and function-verify, not ${cmd}`); return 2; }
    const fpat = accessToken(process.env.SUPABASE_FUNCTIONS_TOKEN);
    if (fpat.problem) { console.error(`refused: SUPABASE_FUNCTIONS_TOKEN: ${fpat.problem}`); return 2; }
    FN_TOKEN = fpat.token;
    secrets.push(FN_TOKEN);
  }
  const kimiKey = trimEdges(process.env.KIMI_API_KEY ?? '');
  if (kimiKey) secrets.push(kimiKey, process.env.KIMI_API_KEY);
  if (cmd === 'activate') {
    const problem = providerKeyProblem('kimi', kimiKey);
    if (problem) { console.error(`refused: KIMI_API_KEY is ${problem}`); return 2; }
  }
  try {
    if (cmd === 'readiness') await readiness(kimiKey || null);
    else if (cmd === 'activate') await activate(kimiKey);
    else if (cmd === 'diagnose') await diagnose();
    else if (cmd === 'stage3a-preflight') await stage3aPreflight();
    else if (cmd === 'snapshot') await snapshot(kimiKey || null);
    else if (cmd === 'function-verify') await functionVerify(kimiKey || null);
    else if (cmd === 'analysis-quiet-check') {
      const phase = process.argv[3];
      if (!['before', 'after'].includes(phase ?? '')) throw new Stop('analysis-quiet-check needs before or after');
      await analysisQuietCheck(phase);
    }
    else await deactivate(cmd === 'deactivate-and-remove-key');
    out(`RESULT: ${cmd.toUpperCase()} PASSED (${results.filter((r) => r.ok).length} checks)`);
    return 0;
  } catch (e) {
    out(`RESULT: ${cmd.toUpperCase()} FAILED — ${e instanceof Stop ? e.message : 'unexpected error'}`);
    return 1;
  } finally {
    const file = process.env.GITHUB_STEP_SUMMARY;
    if (file) { try { (await import('node:fs')).appendFileSync(file, `\n\`\`\`\n${summary.join('\n')}\n\`\`\`\n`); } catch { /* summary is optional */ } }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
