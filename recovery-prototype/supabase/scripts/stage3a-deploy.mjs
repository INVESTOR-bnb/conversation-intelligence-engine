#!/usr/bin/env node
// Stage 3A — controlled deployment to the Supabase STAGING project (workflow target paid-stage3a-deploy).
// NEVER runs by itself: GitHub environment staging-paid (founder approval), the exact approved commit (paid-gate), and
// a TEMPORARY project-scoped deployment token (SUPABASE_DEPLOY_TOKEN) that exists only for the deployment window.
// The existing READ-ONLY token (SUPABASE_ACCESS_TOKEN) does every check; the deployment token does only the writes
// (spending off, the migration, the sandbox provisioning, the classification) and the function deployments.
//
//   node supabase/scripts/stage3a-deploy.mjs run          the whole sequence; stops at the first failed gate
//   node supabase/scripts/stage3a-deploy.mjs resume       after a stop AFTER the migration: requires Stage 3A already
//                                                         installed AND verified; never re-runs the migration; then
//                                                         functions, classification and the final checks
//   node supabase/scripts/stage3a-deploy.mjs on-failure   (workflow, if a step failed or timed out) keep spending
//                                                         off, print the recovery procedure for the step reached
//
// Safety model: every step is a gate. Spending is switched OFF before the migration and NOTHING in the sequence ever
// switches it on again (no deployment SQL sets enabled = true; pinned by tests), so a partial deployment is safe even
// if no failure handling runs at all — a terminated GitHub runner cannot be relied on to run its failure step. When
// the runner is alive, at the first failure it stops, re-confirms spending off (idempotent), prints the exact recovery
// procedure for that step and exits non-zero — so the frontend job (which needs this job's success) never runs. It
// never rolls back automatically and never deletes anything. No provider is called. Independent of GitHub and of both
// tokens: the "RRE emergency stop" snippet in the Supabase SQL Editor (supabase/admin/emergency_stop.sql).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IN_FLIGHT_SQL, SANDBOX_BUSINESS_SQL, SANDBOX_MEMBER_SQL, STATE_SQL, STAGE3A_PREFLIGHT_SQL, sandboxMemberProblem } from './paid-staging.mjs';

export const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEST = process.env.RRE_DEPLOY_TEST === '1'; // offline rehearsal only: local fakes for the APIs and the CLI
export const REF = 'aqwdwswpmbnzmkvyuqil';
const MGMT = TEST ? process.env.RRE_MGMT_BASE : 'https://api.supabase.com';
const FN_BASE = TEST ? process.env.RRE_FUNCTIONS_BASE : `https://${REF}.supabase.co`;
const CLI = TEST ? [process.execPath, process.env.RRE_SUPABASE_CLI] : ['npx', '--yes', 'supabase@2.117.0'];
const PROGRESS = process.env.RRE_DEPLOY_PROGRESS || join(process.env.RUNNER_TEMP || tmpdir(), 'rre-stage3a-progress.json');
const TOKEN_RE = /^sbp_[A-Za-z0-9_]{20,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MARKER = 'STAGE3A_BACKEND_VERIFIED';

export const FUNCTIONS = ['analyze-case', 'extract-screenshots', 'screenshot-view', 'rebuild-transcript'];
export const STEPS = ['gates', 'quiet-start', 'spending-off', 'quiet-before-migration', 'fingerprint-before', 'migrate', 'verify',
  ...FUNCTIONS.map((f) => `fn:${f}`), 'provision', 'classify', 'fingerprint-after', 'final-state'];

const KEEP = 'Spending stays OFF (analysis and, once installed, extraction). The frontend was NOT released. Nothing was rolled back or deleted.';
/** The exact recovery procedure for a stop at each step (also docs/pilot/STAGE-3A-DEPLOYMENT-AUTOMATION.md). */
export const RECOVERY = {
  gates: `Nothing was changed on staging. Fix the reported gate (commit, configuration hashes, tokens, approved business, Stage 3A already installed) and start a NEW run after approval.`,
  'quiet-start': `Nothing was changed on staging. An analysis or a spending reservation is in progress: wait for it to finish (or reconcile it), check with paid-diagnose, then start a new run.`,
  'spending-off': `The spending switch could not be confirmed OFF. Run the "RRE emergency stop" snippet (supabase/admin/emergency_stop.sql) in the Supabase SQL Editor now and check both rows read false. Nothing else was changed. Then start a new run.`,
  'quiet-before-migration': `Spending is OFF; the database is otherwise unchanged. An analysis was still running: wait, check with paid-diagnose, start a new run (it re-applies spending off harmlessly).`,
  'fingerprint-before': `Spending is OFF; the database is otherwise unchanged. The read-only token could not take the data fingerprint: run paid-diagnose, then start a new run.`,
  migrate: `The migration is ONE transaction: it either applied completely or not at all. Run paid-stage3a-preflight: if it says Stage 3A is NOT installed, nothing was applied (fix the reported cause, new run). If it says installed, run paid-diagnose and stage3a_verify.sql, then complete it with target paid-stage3a-deploy-resume after approval (it never re-runs the migration). ${KEEP}`,
  verify: `Stage 3A is installed but verification did not pass. Do NOT deploy functions or the frontend. Keep spending OFF. Report the failing check to the architect; the documented undo (supabase/deploy/stage3a_rollback.sql) is a separate, approved decision. ${KEEP}`,
  ...Object.fromEntries(FUNCTIONS.map((f, i) => [`fn:${f}`, `The database is Stage 3A and verified. Functions deployed before the stop: ${FUNCTIONS.slice(0, i).join(', ') || 'none'}; ${f} failed its deployment or verification; later functions were not deployed. With spending OFF no paid request can start. Complete the deployment with target paid-stage3a-deploy-resume after approval (no migration; every function is deployed again, idempotently), or redeploy the previous analyze-case (deploy-analyze-case-2a6d.sh) if the architect decides to undo. ${KEEP}`])),
  provision: `Database, functions: deployed and verified. The isolated sandbox business or its member link could not be created (nothing else is touched; the step is one transaction and idempotent). No business is SYNTHETIC, so every business is refused for analysis and extraction (fail closed). Fix the reported cause (sandbox_member_user_id, invitation not finished), then target paid-stage3a-deploy-resume after approval. ${KEEP}`,
  classify: `Database, functions: deployed and verified. The approved business could not be classified SYNTHETIC, so every business stays UNCLASSIFIED and is refused for analysis and extraction (fail closed). Check the approved business id and name in supabase/deploy/stage3a-deploy.json against paid-stage3a-preflight, then target paid-stage3a-deploy-resume after approval. ${KEEP}`,
  'fingerprint-after': `Everything is deployed, but the data fingerprint of existing cases, messages, analyses, spending records or VER-C-COMPLEX changed during the run. STOP: report it to the architect before anything else. ${KEEP}`,
  'final-state': `Everything is deployed, but the final state check failed (spending not off, or Stage 3A not reported). Run the emergency stop snippet, then paid-diagnose, and report. ${KEEP}`,
};

export const FINGERPRINT_SQL = `json_build_object(
  'cases', (select json_build_object('n', count(*), 'h', md5(coalesce(string_agg(id::text || '|' || reference || '|' || workflow_state::text || '|' || evidence_version::text || '|' || business_id::text, ',' order by id), ''))) from public.cases),
  'case_messages', (select json_build_object('n', count(*), 'h', md5(coalesce(string_agg(id::text || '|' || md5(body), ',' order by id), ''))) from public.case_messages),
  'analyses', (select json_build_object('n', count(*), 'h', md5(coalesce(string_agg(id::text || '|' || status::text || '|' || version::text, ',' order by id), ''))) from public.analyses),
  'spend_ledger', (select json_build_object('n', count(*), 'h', md5(coalesce(string_agg(analysis_id::text || '|' || status || '|' || coalesce(actual_usd::text, '-') || '|' || reserved_usd::text, ',' order by analysis_id), ''))) from private.ai_spend_ledger),
  'case_screenshots', (select json_build_object('n', count(*), 'h', md5(coalesce(string_agg(id::text || '|' || position::text || '|' || storage_path, ',' order by id), ''))) from public.case_screenshots),
  'businesses', (select json_build_object('n', count(*), 'h', md5(coalesce(string_agg(id::text || '|' || name, ',' order by id), ''))) from public.businesses where id::text <> '__SANDBOX_ID__'),
  'ver_c_complex', (select coalesce(json_agg(json_build_object('id', c.id, 'state', c.workflow_state, 'ev', c.evidence_version,
       'messages', (select md5(coalesce(string_agg(md5(m.body), ',' order by m.id), '')) from public.case_messages m where m.case_id = c.id))), '[]'::json)
     from public.cases c where c.reference = 'VER-C-COMPLEX'))`;
const DATA_CLASSES_SQL = `(select coalesce(json_agg(json_build_object('id', id, 'class', data_class) order by id), '[]'::json) from public.businesses)`;
// two queries: before the migration the table does not exist, and naming it would fail the whole query at parse time
const EXTRACTION_INSTALLED_SQL = `to_regclass('private.extraction_spend_config') is not null`;
const EXTRACTION_ENABLED_SQL = `(select enabled from private.extraction_spend_config where id = 1)`;
async function extractionState(token) {
  const installed = (await read(token, 'extraction-installed', EXTRACTION_INSTALLED_SQL)) === true;
  return { installed, enabled: installed ? await read(token, 'extraction-enabled', EXTRACTION_ENABLED_SQL) : null };
}

class Stop extends Error {}
const secrets = [];
const redact = (s) => {
  let t = String(s); for (const v of secrets) if (v) t = t.split(v).join('[REDACTED]');
  // defence in depth: any token-, key- or header-shaped value, even one not in the list above
  return t.replace(/\bsbp_[A-Za-z0-9_]{8,}/g, 'sbp_[REDACTED]').replace(/\bsb_(secret|publishable)_[A-Za-z0-9_-]{8,}/g, 'sb_$1_[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-[REDACTED]').replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_.-]+/g, '[JWT REDACTED]')
    .replace(/(authorization|apikey)(["']?\s*[:=]\s*["']?)(bearer\s+)?[^\s"',}]+/gi, '$1$2[REDACTED]');
};
/** The CLI's actual error (redacted): its last meaningful lines, without the generic "rerun with --debug" hint. */
export const cliError = (stderr) => redact(stderr).split('\n').map((l) => l.trim())
  .filter((l) => l && !/^Try rerunning the command with --debug/.test(l) && !/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d HTTP [A-Z]+:/.test(l)).slice(-3).join(' | ').slice(0, 600) || 'no error output';
const out = (s) => console.log(redact(s));
const sha = (p) => createHash('sha256').update(readFileSync(join(APP, p))).digest('hex');
const progress = (p) => { try { writeFileSync(PROGRESS, JSON.stringify(p)); } catch { /* best effort */ } };
const readProgress = () => { try { return JSON.parse(readFileSync(PROGRESS, 'utf8')); } catch { return null; } };
const summary = (line) => { const f = process.env.GITHUB_STEP_SUMMARY; if (f) { try { appendFileSync(f, `${redact(line)}\n`); } catch { /* optional */ } } };

async function mgmt(token, query, what) {
  let res;
  try {
    res = await fetch(`${MGMT}/v1/projects/${REF}/database/query`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(180_000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
  } catch (e) { throw new Stop(`${what}: Management API unreachable (${e?.name ?? 'error'})`); }
  if (res.status === 401) throw new Stop(`${what}: the token was rejected (401)`);
  if (res.status === 403) throw new Stop(`${what}: the token lacks a permission (403)`);
  const text = await res.text();
  if (!res.ok) {
    let msg = ''; try { msg = String(JSON.parse(text)?.message ?? ''); } catch { /* not json */ }
    const own = /RRE_[A-Z_]+:? [^\n]{0,300}/.exec(msg)?.[0] ?? /(DEPLOYMENT|ROLLBACK) (ABORTED|REFUSED)[^\n]{0,300}/.exec(msg)?.[0];
    throw new Stop(`${what}: Management API answered HTTP ${res.status}${own ? `: ${own}` : ''}`);
  }
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}
async function read(token, tag, q) {
  const rows = await mgmt(token, `/* rre:${tag} */ select (${q}) as r`, tag);
  if (!Array.isArray(rows) || rows.length !== 1 || !('r' in rows[0])) throw new Stop(`${tag}: unexpected answer`);
  return typeof rows[0].r === 'string' ? JSON.parse(rows[0].r) : rows[0].r;
}
function cli(token, args, workdir) {
  // `supabase init` rejects --project-ref (CLI 2.117.0: "Unrecognized flag: --project-ref in command supabase init", run #85)
  const ref = args[0] === 'init' ? [] : ['--project-ref', REF];
  const r = spawnSync(CLI[0], [...CLI.slice(1), ...args, ...ref, '--workdir', workdir],
    { env: { ...process.env, SUPABASE_ACCESS_TOKEN: token, SUPABASE_DEPLOY_TOKEN: '' }, encoding: 'utf8', timeout: 600_000 });
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: redact(r.stderr ?? '').slice(-2000) };
}
const pass = (s) => { out(`PASS  ${s}`); summary(`PASS  ${s}`); };

export function loadConfig() {
  // rehearsal only: a configuration naming a synthetic test business of the local database
  const file = TEST && process.env.RRE_DEPLOY_CONFIG ? process.env.RRE_DEPLOY_CONFIG : join(APP, 'supabase/deploy/stage3a-deploy.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}
/** Offline-checkable gates (configuration, files, tokens, commit). */
export function staticGates(cfg, env) {
  const p = [];
  if (cfg.project_ref !== REF) p.push(`the configuration names project ${cfg.project_ref}, not staging ${REF}`);
  if (sha(cfg.deploy_sql) !== cfg.deploy_sql_sha256) p.push('stage3a_deploy.sql differs from the reviewed file (sha256)');
  if (sha(cfg.verify_sql) !== cfg.verify_sql_sha256) p.push('stage3a_verify.sql differs from the reviewed file (sha256)');
  if (!readFileSync(join(APP, cfg.deploy_sql), 'utf8').trimEnd().endsWith('-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run.')) p.push('the deployment file is incomplete (end marker missing)');
  if (JSON.stringify(cfg.functions) !== JSON.stringify(FUNCTIONS)) p.push(`the function list must be exactly ${FUNCTIONS.join(', ')}`);
  for (const f of FUNCTIONS) if (!existsSync(join(APP, 'supabase/functions', f, 'index.ts'))) p.push(`function ${f} is missing`);
  if (!UUID_RE.test(String(cfg.synthetic_business_id ?? ''))) p.push('no approved synthetic test business in supabase/deploy/stage3a-deploy.json (synthetic_business_id)');
  if (!cfg.synthetic_business_name || /['\\]/.test(cfg.synthetic_business_name) || cfg.synthetic_business_name.length > 200) p.push('the approved business name is missing or contains a quote');
  if (sha(cfg.provision_sql) !== cfg.provision_sql_sha256) p.push('stage3a_provision.sql differs from the reviewed file (sha256)');
  if (!UUID_RE.test(String(env.SANDBOX_MEMBER_USER_ID ?? ''))) p.push('the sandbox member account is not given (workflow input sandbox_member_user_id: the User ID of the invited synthetic account)');
  if ((env.CONFIRM_SYNTHETIC_BUSINESS ?? '') !== cfg.synthetic_business_name) p.push('the founder has not confirmed the approved synthetic business (workflow input confirm_synthetic_business must be its exact name)');
  const read = env.SUPABASE_ACCESS_TOKEN ?? ''; const dep = env.SUPABASE_DEPLOY_TOKEN ?? '';
  if (!TOKEN_RE.test(read)) p.push('the read-only token (SUPABASE_ACCESS_TOKEN) is missing or not a Supabase access token');
  if (!TOKEN_RE.test(dep)) p.push('the deployment token (SUPABASE_DEPLOY_TOKEN) is missing or not a Supabase access token');
  if (read && read === dep) p.push('the deployment token must be a SEPARATE token from the read-only token');
  if (!TEST) {
    if (!env.GITHUB_SHA || env.EXPECTED_SHA !== env.GITHUB_SHA) p.push('the run is not the exact approved commit (expected_sha)');
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: APP, encoding: 'utf8' }).stdout?.trim();
    if (head !== env.GITHUB_SHA) p.push('the checkout is not the approved commit');
    if (spawnSync('git', ['status', '--porcelain'], { cwd: APP, encoding: 'utf8' }).stdout?.trim()) p.push('the checkout has changes');
  }
  return p;
}

async function quiet(token, label) {
  const f = await read(token, `inflight-${label}`, IN_FLIGHT_SQL);
  if (Number(f.pending_analyses) !== 0 || Number(f.analyzing_cases) !== 0 || Number(f.unsettled) !== 0) throw new Stop(`analysis activity ${JSON.stringify(f)}`);
  pass(`no analysis in progress and no unsettled reservation (${label})`);
}
async function spendingOff(deployToken, readToken) {
  await mgmt(deployToken, readFileSync(join(APP, 'supabase/deploy/stage3a_spending_off.sql'), 'utf8'), 'spending-off');
  const st = await read(readToken, 'state', STATE_SQL);
  const ex = await extractionState(readToken);
  if (st.enabled !== false || (ex.installed && ex.enabled !== false)) throw new Stop(`spending is not off (analysis ${st.enabled}, extraction ${ex.installed ? ex.enabled : 'not installed'})`);
  return { analysis: st.enabled, extraction: ex.installed ? ex.enabled : null };
}

export async function run(env = process.env, mode = 'deploy') {
  const cfg = loadConfig();
  const readToken = env.SUPABASE_ACCESS_TOKEN ?? ''; const deployToken = env.SUPABASE_DEPLOY_TOKEN ?? '';
  secrets.push(readToken, deployToken);
  const p = { started: new Date().toISOString(), completed: [], step: null, verified: false };
  progress(p);
  const step = async (name, fn) => { p.step = name; progress(p); out(`== ${name}`); await fn(); p.completed.push(name); progress(p); };
  let work = null;
  try {
    out(`== Stage 3A controlled deployment to ${REF} (staging) — ${STEPS.length} gated steps; stops at the first failure`);
    await step('gates', async () => {
      const problems = staticGates(cfg, env);
      if (problems.length) throw new Stop(problems.join('; '));
      pass('approved commit, reviewed files (sha256), function list, approved business and two separate tokens');
      const pre = await read(readToken, 'preflight', STAGE3A_PREFLIGHT_SQL);
      if (mode === 'deploy' && pre.stage3a_installed !== false) throw new Stop('Stage 3A is already installed: this deployment runs once (after a stop past the migration use paid-stage3a-deploy-resume)');
      if (mode === 'resume' && pre.stage3a_installed !== true) throw new Stop('resume needs Stage 3A already installed; it is not — use paid-stage3a-deploy');
      if (pre.stage2_present !== true) throw new Stop('the Stage 2 baseline is missing');
      const sb = await read(readToken, 'sandbox', SANDBOX_BUSINESS_SQL(cfg.synthetic_business_id, cfg.synthetic_business_name));
      if (sb.other_with_name !== 0 || (sb.exists && (!sb.name_ok || Number(sb.cases) !== 0))) throw new Stop(`the sandbox "${cfg.synthetic_business_name}" must be absent or exactly that business with zero cases`);
      pass(`read-only checks: Stage 3A ${mode === 'resume' ? 'installed' : 'not installed'}, Stage 2 present, sandbox "${cfg.synthetic_business_name}" ${sb.exists ? 'present with zero cases' : 'absent (created by "provision")'}`);
      const probe = await mgmt(deployToken, '/* rre:deploy-token-probe */ select 1 as ok', 'deploy-token-probe');
      if (!Array.isArray(probe) || probe[0]?.ok !== 1) throw new Stop('the deployment token cannot query the project');
      // the member account lives in auth.users: read with the deployment token (a read; nothing is changed)
      const memberProblem = sandboxMemberProblem(await read(deployToken, 'sandbox-member', SANDBOX_MEMBER_SQL(env.SANDBOX_MEMBER_USER_ID)), cfg.synthetic_business_id);
      if (memberProblem) throw new Stop(`sandbox member account: ${memberProblem}`);
      pass('sandbox member account: invited, confirmed, signed in once, not the founder, in no other business');
      work = mkdtempSync(join(tmpdir(), 'rre-3a-fn-'));
      const init = cli(deployToken, ['init'], work);
      const list = init.ok ? cli(deployToken, ['functions', 'list', '-o', 'json'], work) : init;
      if (!list.ok) throw new Stop(`the deployment token cannot list the project's functions (${init.ok ? 'supabase functions list' : 'supabase init'}: ${cliError(list.stderr)})`);
      pass('the deployment token reaches this project for database queries and functions (read-only probes, nothing changed)');
    });
    await step('quiet-start', () => quiet(readToken, 'start'));
    await step('spending-off', async () => { await spendingOff(deployToken, readToken); pass('analysis spending OFF (confirmed with the read-only token)'); });
    await step('quiet-before-migration', () => quiet(readToken, 'before the migration'));
    let before = null;
    const fingerprint = FINGERPRINT_SQL.split('__SANDBOX_ID__').join(cfg.synthetic_business_id);
    await step('fingerprint-before', async () => {
      before = await read(readToken, 'fingerprint', fingerprint);
      pass(`data fingerprint taken: ${before.cases.n} cases, ${before.case_messages.n} messages, ${before.analyses.n} analyses, ${before.spend_ledger.n} spending records, VER-C-COMPLEX ${before.ver_c_complex.length ? 'present' : 'absent'}`);
    });
    await step('migrate', async () => {
      if (mode === 'resume') { pass('resume: the migration is NOT re-run (Stage 3A already installed; verified next)'); return; }
      await mgmt(deployToken, readFileSync(join(APP, cfg.deploy_sql), 'utf8'), 'migration');
      pass('stage3a_deploy.sql applied (one transaction; its own preflight and postcheck passed)');
    });
    await step('verify', async () => {
      const q = readFileSync(join(APP, cfg.verify_sql), 'utf8').replace(/;\s*$/, '');
      const rows = await read(readToken, 'verify', `select coalesce(json_agg(v order by v.ord), '[]'::json) from (${q}) v`);
      const overall = rows.find((r) => r.check_name === 'OVERALL');
      const failed = rows.filter((r) => r.status !== 'PASS' && r.check_name !== 'OVERALL').map((r) => `${r.ord}:${r.status}`);
      if (overall?.status !== 'PASS' || failed.length) throw new Stop(`verification: ${overall?.detail ?? 'no result'}${failed.length ? ` (${failed.join(', ')})` : ''}`);
      const off = await spendingOff(deployToken, readToken); // extraction now exists: confirm it is off as well
      pass(`stage3a_verify.sql: ${overall.detail}; analysis ${off.analysis ? 'ON' : 'OFF'}, extraction ${off.extraction ? 'ON' : 'OFF'}`);
    });
    // functions: one throwaway project directory, JWT check ON for every function, deployed and verified one by one
    mkdirSync(join(work, 'supabase', 'functions'), { recursive: true });
    cpSync(join(APP, 'supabase/functions/_shared'), join(work, 'supabase/functions/_shared'), { recursive: true });
    for (const f of FUNCTIONS) {
      cpSync(join(APP, 'supabase/functions', f), join(work, 'supabase/functions', f), { recursive: true });
      appendFileSync(join(work, 'supabase', 'config.toml'), `\n[functions.${f}]\nverify_jwt = true\n`);
    }
    for (const f of FUNCTIONS) {
      await step(`fn:${f}`, async () => {
        await quiet(readToken, `before ${f}`);
        const d = cli(deployToken, ['functions', 'deploy', f, '--use-api'], work);
        if (!d.ok) throw new Stop(`deploying ${f} failed (${cliError(d.stderr)})`);
        const l = cli(deployToken, ['functions', 'list', '-o', 'json'], work);
        let entry = null; try { entry = (JSON.parse(l.stdout) ?? []).find((x) => x?.slug === f || x?.name === f); } catch { /* below */ }
        if (!l.ok || !entry || String(entry.status).toUpperCase() !== 'ACTIVE' || entry.verify_jwt !== true) throw new Stop(`${f} is not listed ACTIVE with the JWT check on`);
        const probe = await fetch(`${FN_BASE}/functions/v1/${f}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30_000) }).catch(() => null);
        if (!probe || probe.status !== 401) throw new Stop(`${f}: an unauthenticated request was not refused with 401 (got ${probe?.status ?? 'no answer'})`);
        pass(`${f} deployed: ACTIVE, version ${entry.version ?? '?'}, JWT check on, unauthenticated request refused (no provider call)`);
      });
    }
    await step('provision', async () => {
      const sql = readFileSync(join(APP, cfg.provision_sql), 'utf8').split('__BUSINESS_ID__').join(cfg.synthetic_business_id)
        .split('__BUSINESS_NAME__').join(cfg.synthetic_business_name).split('__MEMBER_USER_ID__').join(env.SANDBOX_MEMBER_USER_ID);
      await mgmt(deployToken, sql, 'provision');
      const sb = await read(readToken, 'sandbox', SANDBOX_BUSINESS_SQL(cfg.synthetic_business_id, cfg.synthetic_business_name));
      const m = await read(deployToken, 'sandbox-member', SANDBOX_MEMBER_SQL(env.SANDBOX_MEMBER_USER_ID));
      if (!sb.exists || !sb.name_ok || Number(sb.cases) !== 0 || Number(sb.members) !== 1 || m.business !== cfg.synthetic_business_id) throw new Stop('the sandbox is not exactly "one business, one member, zero cases"');
      pass(`sandbox "${cfg.synthetic_business_name}": one business, one member, zero cases (idempotent; nothing else touched)`);
    });
    await step('classify', async () => {
      const sql = readFileSync(join(APP, 'supabase/deploy/stage3a_classify.sql'), 'utf8')
        .split('__BUSINESS_ID__').join(cfg.synthetic_business_id).split('__BUSINESS_NAME__').join(cfg.synthetic_business_name);
      await mgmt(deployToken, sql, 'classify');
      const classes = await read(readToken, 'data-classes', DATA_CLASSES_SQL);
      const wrong = classes.filter((b) => (b.id === cfg.synthetic_business_id ? b.class !== 'SYNTHETIC' : b.class !== 'UNCLASSIFIED'));
      if (wrong.length) throw new Stop(`classification is not exactly "approved business SYNTHETIC, all others UNCLASSIFIED" (${wrong.length} differ)`);
      pass(`only "${cfg.synthetic_business_name}" is SYNTHETIC; the other ${classes.length - 1} business(es) stay UNCLASSIFIED (refused)`);
    });
    await step('fingerprint-after', async () => {
      const after = await read(readToken, 'fingerprint', fingerprint);
      const changed = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      if (changed.length) throw new Stop(`existing data changed during the deployment: ${changed.join(', ')}`);
      pass('existing cases, messages, analyses, spending records, screenshots, businesses and VER-C-COMPLEX are unchanged');
    });
    await step('final-state', async () => {
      const st = await read(readToken, 'state', STATE_SQL);
      const ex = await extractionState(readToken);
      const pre = await read(readToken, 'preflight', STAGE3A_PREFLIGHT_SQL);
      if (st.enabled !== false || ex.installed !== true || ex.enabled !== false || pre.stage3a_installed !== true) throw new Stop('final state is not "Stage 3A installed, analysis and extraction spending OFF"');
      pass('final state: Stage 3A installed and verified; analysis spending OFF; extraction OFF (USD 0); frontend may now be released');
    });
    p.verified = true; p.step = null; progress(p);
    out(MARKER); summary(MARKER);
    out('NEXT: delete the GitHub secret SUPABASE_DEPLOY_TOKEN and revoke the deployment token in Supabase (the run cannot do that for you).');
    return 0;
  } catch (e) {
    const at = p.step ?? 'gates';
    out(`STAGE3A_DEPLOY_STOPPED at ${at}: ${e instanceof Stop ? e.message : 'unexpected error'}`);
    summary(`STAGE3A_DEPLOY_STOPPED at ${at}`);
    await afterFailure(at, env);
    return 1;
  } finally {
    if (work) try { rmSync(work, { recursive: true, force: true }); } catch { /* temp dir */ }
  }
}

/** Keep spending off (idempotent; only if the migration window was entered) and print the recovery for the step. */
export async function afterFailure(at, env = process.env) {
  const readToken = env.SUPABASE_ACCESS_TOKEN ?? ''; const deployToken = env.SUPABASE_DEPLOY_TOKEN ?? '';
  secrets.push(readToken, deployToken);
  // rehearsal only: a terminated runner runs NO failure handling at all — spending must already be off by construction
  if (TEST && env.RRE_DEPLOY_SIMULATE_RUNNER_DEATH === '1') { out('SIMULATED RUNNER DEATH: no failure handling ran'); return; }
  const changed = STEPS.indexOf(at) >= STEPS.indexOf('spending-off');
  if (changed && TOKEN_RE.test(deployToken) && TOKEN_RE.test(readToken)) {
    try { const s = await spendingOff(deployToken, readToken); out(`SAFE  spending re-confirmed OFF (analysis ${s.analysis ? 'ON' : 'OFF'}, extraction ${s.extraction === null ? 'not installed' : s.extraction ? 'ON' : 'OFF'})`); }
    catch (e) { out(`WARN  could not re-confirm spending OFF (${e instanceof Stop ? e.message : 'error'}): run the "RRE emergency stop" snippet in the Supabase SQL Editor NOW`); }
  }
  out(`RECOVERY (${at}): ${RECOVERY[at] ?? RECOVERY.gates}`);
  summary(`RECOVERY (${at}): ${RECOVERY[at] ?? RECOVERY.gates}`);
}

/**
 * READ-ONLY token diagnostic (workflow target paid-stage3a-token-diagnose): the same deployment-token calls the gates
 * make, side by side with the equivalent Management API requests, so a CLI failure can be told apart from a token
 * permission. GET requests and `select 1` only; nothing is changed, nothing is deployed, no provider is called.
 */
export async function diagnoseToken(env = process.env) {
  const readToken = env.SUPABASE_ACCESS_TOKEN ?? ''; const deployToken = env.SUPABASE_DEPLOY_TOKEN ?? '';
  secrets.push(readToken, deployToken);
  out(`== Deployment token diagnostic for ${REF} (read-only: GET requests and select 1 only)`);
  out(`INFO  token shapes: read-only ${TOKEN_RE.test(readToken) ? 'ok' : 'NOT a Supabase access token'}, deployment ${TOKEN_RE.test(deployToken) ? 'ok' : 'NOT a Supabase access token'}, ${readToken && readToken === deployToken ? 'SAME token (wrong)' : 'different'}`);
  const api = async (path) => {
    try {
      const r = await fetch(`${MGMT}${path}`, { redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${deployToken}` } });
      const text = await r.text(); let msg = ''; try { const j = JSON.parse(text); msg = Array.isArray(j) ? `${j.length} item(s)` : String(j?.message ?? j?.error ?? 'ok'); } catch { msg = text.slice(0, 200); }
      return `HTTP ${r.status} — ${redact(msg).slice(0, 300)}`;
    } catch (e) { return `unreachable (${e?.name ?? 'error'})`; }
  };
  let probe = 'failed';
  try { const rows = await mgmt(deployToken, '/* rre:deploy-token-probe */ select 1 as ok', 'deploy-token-probe'); probe = rows?.[0]?.ok === 1 ? 'ok' : 'unexpected answer'; } catch (e) { probe = e instanceof Stop ? e.message : 'error'; }
  out(`INFO  [deploy token] database query (select 1): ${probe}`);
  out(`INFO  [deploy token] Management API GET /v1/projects/${REF}/functions (what "functions list" needs): ${await api(`/v1/projects/${REF}/functions`)}`);
  out(`INFO  [deploy token] Management API GET /v1/projects/${REF} (project metadata; the CLI also requests it, a refusal there does not fail the list): ${await api(`/v1/projects/${REF}`)}`);
  const work = mkdtempSync(join(tmpdir(), 'rre-3a-diag-'));
  try {
    const init = cli(deployToken, ['init'], work);
    out(`INFO  [deploy token] supabase init (local files only): ${init.ok ? 'ok' : cliError(init.stderr)}`);
    const list = init.ok ? cli(deployToken, ['functions', 'list', '-o', 'json', '--debug'], work) : null;
    if (list) {
      const calls = redact(list.stderr).split('\n').filter((l) => /HTTP (GET|POST|PATCH|PUT|DELETE):/.test(l)).map((l) => l.replace(/^.*HTTP /, '')).join(', ');
      out(`INFO  [deploy token] supabase functions list: ${list.ok ? `ok (${(() => { try { return JSON.parse(list.stdout).length; } catch { return '?'; } })()} function(s))` : cliError(list.stderr)}`);
      out(`INFO  [deploy token] CLI requests made: ${calls || 'none logged'}`);
    }
  } finally { try { rmSync(work, { recursive: true, force: true }); } catch { /* temp dir */ } }
  out('RESULT: TOKEN-DIAGNOSTIC DONE (nothing was changed)');
  return 0;
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'diagnose-token') return diagnoseToken();
  if (cmd === 'run') return run();
  if (cmd === 'resume') return run(process.env, 'resume');
  if (cmd === 'on-failure') {
    const p = readProgress();
    if (p?.verified) { out('the deployment had verified the backend; nothing to recover'); return 0; }
    await afterFailure(p?.step ?? 'gates');
    return 1;
  }
  console.error('usage: stage3a-deploy.mjs run | resume | on-failure | diagnose-token');
  return 2;
}
if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
