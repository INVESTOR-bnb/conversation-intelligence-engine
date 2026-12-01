// Offline rehearsal of the controlled Stage 3A deployment (supabase/scripts/stage3a-deploy.mjs), run by
// supabase/scripts/test-deploy-automation-3a.sh against a fresh copy of a PRE-Stage-3A database for every scenario.
// Fakes: the Management API (writes as the owner with the DEPLOY token; reads in read-only transactions as a
// read-only role with the READ token), the Supabase CLI and the functions gateway. The real deploy, verify,
// spending-off and classify SQL run in the real database. A failure is injected at every deployment boundary.
import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = process.env.REHEARSAL_PGHOST; const PORT = process.env.REHEARSAL_PGPORT; const PSQL = process.env.REHEARSAL_PSQL ?? 'psql';
test.skip(!HOST, 'run through supabase/scripts/test-deploy-automation-3a.sh');
const APP = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(APP, 'supabase/scripts/stage3a-deploy.mjs');
const FAKE_CLI = join(APP, 'tests/pipeline/fixtures/fake-supabase-cli.mjs');
const READ = `sbp_TESTONLYread${'r'.repeat(24)}`;
const DEPLOY = `sbp_TESTONLYdeploy${'d'.repeat(24)}`;
const REF = 'aqwdwswpmbnzmkvyuqil';
const FUNCTIONS = ['analyze-case', 'extract-screenshots', 'screenshot-view', 'rebuild-transcript'];
const BIZ_A = '10000000-0000-4000-8000-00000000000a';
const SANDBOX = '20000000-0000-4000-8000-0000000005a5'; const SANDBOX_NAME = 'RRE Stage 3A Sandbox';
const MEMBER = '00000000-0000-4000-8000-0000000005a5'; // invited, unassigned (seeded by test-deploy-automation-3a.sh)
const CLIENT_A = '00000000-0000-4000-8000-00000000000a'; // already a member of business A

let db = 'base'; let n = 0;
const RUN = `${process.pid}_${Date.now() % 1e6}`; // unique database names even after a worker restart
const psql = (sql: string, database = db) => execFileSync(PSQL, ['-h', HOST!, '-p', PORT!, '-U', 'postgres', '-d', database, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const val = (sql: string) => psql(sql).trim();

// ---------------------------------------------------------------- fake Management API
type Hook = (query: string, token: string) => { status: number; message: string } | void;
let hook: Hook | null = null;
const writes: string[] = []; // first line of every write sent with the deploy token
let mgmt: Server; let gw: Server; let MGMT = ''; let GW = '';
let cliState = '';
test.beforeAll(async () => {
  mgmt = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
      const send = (s: number, j: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (req.method === 'GET' && (req.url === `/v1/projects/${REF}/functions` || req.url === `/v1/projects/${REF}`)) { // read-only token diagnostic
        if (token !== DEPLOY) return send(401, { message: 'Unauthorized' });
        if (process.env.FAKE_MGMT_DENY_FUNCTIONS === '1' && req.url.endsWith('/functions')) return send(403, { message: 'Your account does not have the necessary privileges to access this endpoint.' });
        return send(200, req.url.endsWith('/functions') ? [] : { ref: REF, status: 'ACTIVE_HEALTHY' });
      }
      if (req.url !== `/v1/projects/${REF}/database/query` || req.method !== 'POST') return send(404, { message: 'not found' });
      if (token !== READ && token !== DEPLOY) return send(401, { message: 'Unauthorized' });
      const { query } = JSON.parse(body) as { query: string };
      const injected = hook?.(query, token);
      if (injected) return send(injected.status, { message: injected.message });
      const isRead = query.startsWith('/* rre:');
      try {
        if (isRead) {
          const inner = `select coalesce(json_agg(to_json(t)), '[]'::json) from (${query}) t`;
          const out = token === READ
            ? psql(`begin transaction read only; set local role rre_readonly_probe; ${inner}; rollback;`)
            : psql(inner);
          return send(200, JSON.parse(out.trim()));
        }
        if (token === DEPLOY) writes.push(query.split('\n').find((l) => l.trim() && !l.startsWith('--'))?.slice(0, 80) ?? '');
        psql(token === READ ? `begin transaction read only; set local role rre_readonly_probe; ${query} rollback;` : query);
        return send(200, []);
      } catch (e) {
        const msg = String((e as { stderr?: unknown }).stderr ?? '').split('\n').find((l) => l.includes('ERROR:'))?.replace(/^.*ERROR:\s+/, '') ?? 'error';
        return send(400, { message: msg });
      }
    });
  });
  gw = createServer((req, res) => {
    const fn = /^\/functions\/v1\/([a-z-]+)$/.exec(req.url ?? '')?.[1] ?? '';
    const st = JSON.parse(readFileSync(cliState, 'utf8') || '{"deployed":{}}');
    const status = process.env.FAKE_PROBE_OPEN === fn ? 200 : st.deployed[fn] ? 401 : 404;
    res.writeHead(status, { 'content-type': 'application/json' }); res.end('{}');
  });
  await new Promise<void>((r) => mgmt.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => gw.listen(0, '127.0.0.1', () => r()));
  MGMT = `http://127.0.0.1:${(mgmt.address() as { port: number }).port}`;
  GW = `http://127.0.0.1:${(gw.address() as { port: number }).port}`;
});
test.afterAll(async () => { await new Promise((r) => mgmt.close(r)); await new Promise((r) => gw.close(r)); });
test.beforeEach(() => {
  db = `s${RUN}_${++n}`;
  psql(`create database ${db} template base`, 'postgres');
  hook = null; writes.length = 0; delete process.env.FAKE_PROBE_OPEN;
});

const FINGERPRINT = () => val(`select (${importFingerprint().split('__SANDBOX_ID__').join(SANDBOX)})::text`);
let fpSql = '';
function importFingerprint() {
  if (!fpSql) { const src = readFileSync(SCRIPT, 'utf8'); fpSql = /export const FINGERPRINT_SQL = `([\s\S]*?)`;/.exec(src)![1]; }
  return fpSql;
}
function config(over: Record<string, unknown> = {}) {
  const c = { ...JSON.parse(readFileSync(join(APP, 'supabase/deploy/stage3a-deploy.json'), 'utf8')), synthetic_business_id: SANDBOX, synthetic_business_name: SANDBOX_NAME, ...over };
  const f = join(mkdtempSync(join(tmpdir(), 'rre-3a-cfg-')), 'cfg.json'); writeFileSync(f, JSON.stringify(c)); return f;
}
let lastCfg = '';
const cfgDefault = () => (lastCfg = config());
function deploy(opts: { cmd?: string; cfg?: string; fail?: string; read?: string; dep?: string; progress?: string; dead?: boolean; confirm?: string; member?: string } = {}): Promise<{ code: number | null; out: string; cli: { deployed: Record<string, number>; calls: { args: string[]; token: string }[] } }> {
  const dir = mkdtempSync(join(tmpdir(), 'rre-3a-run-'));
  cliState = join(dir, 'cli.json'); writeFileSync(cliState, JSON.stringify({ deployed: {}, calls: [] }));
  const progress = opts.progress ?? join(dir, 'progress.json');
  const child = spawn(process.execPath, [SCRIPT, opts.cmd ?? 'run'], { env: { PATH: process.env.PATH ?? '', RRE_DEPLOY_TEST: '1', RRE_MGMT_BASE: MGMT, RRE_FUNCTIONS_BASE: GW,
    RRE_SUPABASE_CLI: FAKE_CLI, RRE_DEPLOY_PROGRESS: progress, RRE_DEPLOY_CONFIG: opts.cfg ?? (opts.cfg = cfgDefault()), FAKE_CLI_STATE: cliState, FAKE_CLI_TOKEN: DEPLOY,
    FAKE_CLI_FAIL: opts.fail ?? '', SUPABASE_ACCESS_TOKEN: opts.read ?? READ, SUPABASE_DEPLOY_TOKEN: opts.dep ?? DEPLOY,
    RRE_DEPLOY_SIMULATE_RUNNER_DEATH: opts.dead ? '1' : '', SANDBOX_MEMBER_USER_ID: opts.member ?? MEMBER, CONFIRM_SYNTHETIC_BUSINESS: opts.confirm ?? JSON.parse(readFileSync(opts.cfg ?? cfgDefault(), 'utf8')).synthetic_business_name ?? '' } });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  return new Promise((r) => child.on('exit', (code) => r({ code, out, cli: JSON.parse(readFileSync(cliState, 'utf8')) })));
}
const installed = () => val(`select to_regclass('public.case_transcripts') is not null`) === 't';
const analysisOn = () => val(`select enabled from private.ai_spend_config where id`) === 't';
const extractionOn = () => installed() && val(`select enabled from private.extraction_spend_config where id = 1`) === 't';
function stoppedAt(r: { code: number | null; out: string }, step: string) {
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain(`STAGE3A_DEPLOY_STOPPED at ${step}`);
  expect(r.out).toContain(`RECOVERY (${step}):`);
  expect(r.out).not.toContain('STAGE3A_BACKEND_VERIFIED');
  expect(r.out).not.toContain(READ); expect(r.out).not.toContain(DEPLOY);
}

// ---------------------------------------------------------------- the full sequence
test('success: gates → spending off → migration → verification → four functions in order → empty sandbox provisioned → only the sandbox SYNTHETIC → existing data unchanged → backend verified', async () => {
  expect(val(`select count(*) from public.businesses where id = '${SANDBOX}'`)).toBe('0'); // created by the run
  const before = FINGERPRINT();
  expect(analysisOn()).toBe(true); // like staging at run 75
  const r = await deploy();
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain('STAGE3A_BACKEND_VERIFIED');
  expect(installed()).toBe(true);
  expect(val(`with v as (${readFileSync(join(APP, 'supabase/deploy/stage3a_verify.sql'), 'utf8').replace(/;\s*$/, '')}) select status from v where check_name = 'OVERALL'`)).toBe('PASS');
  expect(analysisOn()).toBe(false); expect(extractionOn()).toBe(false);
  expect(Object.keys(r.cli.deployed)).toEqual(FUNCTIONS); // sequential, in this order
  expect(r.cli.calls.every((c) => c.token === 'deploy')).toBe(true); // the CLI only ever saw the deployment token
  expect(val(`select string_agg(name || '=' || data_class, ', ' order by name) from public.businesses`)).toBe(
    val(`select string_agg(name || '=' || case when id = '${SANDBOX}' then 'SYNTHETIC' else 'UNCLASSIFIED' end, ', ' order by name) from public.businesses`));
  expect(val(`select name || '|' || (select count(*) from public.cases where business_id = b.id) || '|' || (select string_agg(user_id::text, ',') from public.business_members where business_id = b.id) from public.businesses b where id = '${SANDBOX}'`))
    .toBe(`${SANDBOX_NAME}|0|${MEMBER}`); // one business, one member, zero cases
  expect(val(`select count(*) from public.businesses where data_class = 'SYNTHETIC'`)).toBe('1');
  expect(FINGERPRINT()).toBe(before); // existing cases, messages, analyses, spending records, screenshots, VER-C-COMPLEX
  expect(JSON.parse(before).ver_c_complex).toHaveLength(1);
  expect(writes.map((w) => w.slice(0, 20))).toEqual(['do $off$', 'begin;', 'do $off$', 'do $provision$', 'do $classify$']); // the only writes
  // the emergency stop works on the deployed database
  psql(readFileSync(join(APP, 'supabase/admin/emergency_stop.sql'), 'utf8'));
  expect(val(`select count(*) from public.audit_log where action = 'EMERGENCY_STOP'`)).toBe('1');
  // a second run is refused at the gates and changes nothing
  writes.length = 0;
  const again = await deploy();
  stoppedAt(again, 'gates');
  expect(again.out).toContain('Stage 3A is already installed');
  expect(writes).toEqual([]);
});

// ---------------------------------------------------------------- gates (nothing may change)
test('gates: wrong file hash, a missing approved business, equal tokens, a wrong sandbox or member account — stopped before any change', async () => {
  const ready = `update auth.users set email_confirmed_at = now(), last_sign_in_at = now(), encrypted_password = 'x' where id = '${CLIENT_A}'`;
  psql(ready); // a finished invitation, so the "another business" rule is what refuses it
  for (const [label, opts, msg] of [
    ['hash', { cfg: config({ deploy_sql_sha256: '0'.repeat(64) }) }, 'differs from the reviewed file'],
    ['no business', { cfg: config({ synthetic_business_id: null }) }, 'no approved synthetic test business'],
    ['same token', { dep: READ }, 'SEPARATE token'],
    ['existing business with data as the sandbox', { cfg: config({ synthetic_business_id: BIZ_A }) }, 'must be absent or exactly that business with zero cases'],
    ['provision file changed', { cfg: config({ provision_sql_sha256: '0'.repeat(64) }) }, 'stage3a_provision.sql differs'],
    ['no member account given', { member: '' }, 'sandbox member account is not given'],
    ['member account does not exist', { member: '00000000-0000-4000-8000-0000000000ee' }, 'the account does not exist'],
    ['member already in another business', { member: CLIENT_A }, 'already belongs to another business'],
    ['function list', { cfg: config({ functions: ['analyze-case'] }) }, 'function list must be exactly'],
    ['no founder confirmation', { confirm: '' }, 'has not confirmed the approved synthetic business'],
  ] as const) {
    writes.length = 0;
    const r = await deploy(opts as Parameters<typeof deploy>[0]);
    stoppedAt(r, 'gates');
    expect(r.out, label).toContain(msg);
    expect(writes, label).toEqual([]);
    expect(analysisOn(), label).toBe(true); // untouched
    expect(installed(), label).toBe(false);
  }
});

test('gates: a deployment token without the functions permission is refused before any change, with the CLI\'s actual error (redacted)', async () => {
  const r = await deploy({ fail: 'list' });
  stoppedAt(r, 'gates');
  expect(r.out).toContain("cannot list the project's functions (supabase functions list: unexpected list functions status 403:");
  expect(r.out).toContain('does not have the necessary privileges');
  expect(r.out).not.toContain('Try rerunning the command with --debug'); // the generic hint no longer hides the error
  expect(r.out).toContain('[REDACTED]');
  expect(writes).toEqual([]);
});

test('read-only token diagnostic: database probe, Management API functions and project requests, CLI list — nothing written, no token printed', async () => {
  const fp = FINGERPRINT();
  let r = await deploy({ cmd: 'diagnose-token' });
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain('database query (select 1): ok');
  expect(r.out).toContain(`GET /v1/projects/${REF}/functions (what "functions list" needs): HTTP 200`);
  expect(r.out).toContain(`GET /v1/projects/${REF} (project metadata`);
  expect(r.out).toContain('supabase functions list: ok (0 function(s))');
  expect(r.out).toContain(`CLI requests made: GET: https://api.supabase.com/v1/projects/${REF}/functions`);
  expect(r.out).toContain('RESULT: TOKEN-DIAGNOSTIC DONE (nothing was changed)');
  expect(writes).toEqual([]); expect(r.cli.deployed).toEqual({});
  // the CLI and the API agree when the token lacks the functions permission
  process.env.FAKE_MGMT_DENY_FUNCTIONS = '1';
  r = await deploy({ cmd: 'diagnose-token', fail: 'list' });
  delete process.env.FAKE_MGMT_DENY_FUNCTIONS;
  expect(r.out).toContain('(what "functions list" needs): HTTP 403 — Your account does not have the necessary privileges');
  expect(r.out).toContain('supabase functions list: unexpected list functions status 403');
  for (const x of [r.out]) { expect(x).not.toContain(READ); expect(x).not.toContain(DEPLOY); }
  expect(writes).toEqual([]);
  expect(FINGERPRINT()).toBe(fp); expect(analysisOn()).toBe(true); expect(installed()).toBe(false);
});

test('quiet-start: a running analysis or an unsettled reservation stops the deployment before any change', async () => {
  psql(`insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
        values ('${BIZ_A}', 'BUSY-1', 'Synthetic', 'Referral', 'TEXT', gen_random_uuid(), 'ANALYZING', 1)`);
  const r = await deploy();
  stoppedAt(r, 'quiet-start');
  expect(writes).toEqual([]);
  expect(analysisOn()).toBe(true);
});

// ---------------------------------------------------------------- boundaries after the first change
test('spending-off fails: stopped; the retry also fails, so the recovery says to run the emergency stop snippet now', async () => {
  hook = (q) => (q.includes('do $off$') ? { status: 500, message: 'internal' } : undefined);
  const r = await deploy();
  stoppedAt(r, 'spending-off');
  expect(r.out).toContain('WARN  could not re-confirm spending OFF');
  expect(r.out).toContain('RRE emergency stop');
  expect(installed()).toBe(false);
});

test('migration fails mid-way (a conflicting object): the single transaction applies NOTHING; spending stays off', async () => {
  psql(`create function public.client_transcript_state(p uuid) returns jsonb language sql as 'select null::jsonb'`);
  const before = FINGERPRINT();
  const r = await deploy();
  stoppedAt(r, 'migrate');
  expect(installed()).toBe(false); // atomic
  expect(val(`select to_regclass('private.extraction_spend_config') is null`)).toBe('t');
  expect(analysisOn()).toBe(false);
  expect(r.out).toContain('SAFE  spending re-confirmed OFF');
  expect(FINGERPRINT()).toBe(before);
  expect(r.cli.deployed).toEqual({});
});

test('verification fails after the migration: no function is deployed, nothing is rolled back, spending stays off', async () => {
  hook = (q) => { if (q.includes('rre:verify')) psql('update private.provider_capacity set rpm = 5'); };
  const before = FINGERPRINT();
  const r = await deploy();
  stoppedAt(r, 'verify');
  expect(r.out).toContain('verification:');
  expect(installed()).toBe(true); // not rolled back
  expect(analysisOn()).toBe(false); expect(extractionOn()).toBe(false);
  expect(r.cli.deployed).toEqual({});
  expect(FINGERPRINT()).toBe(before);
});

for (const [i, f] of FUNCTIONS.entries()) {
  test(`function ${i + 1} (${f}) fails to deploy: earlier functions stay deployed, later ones are not deployed, no classification, spending off`, async () => {
    const r = await deploy({ fail: `deploy:${f}` });
    stoppedAt(r, `fn:${f}`);
    expect(Object.keys(r.cli.deployed)).toEqual(FUNCTIONS.slice(0, i));
    expect(r.out).toContain(`Functions deployed before the stop: ${FUNCTIONS.slice(0, i).join(', ') || 'none'}`);
    expect(installed()).toBe(true);
    expect(analysisOn()).toBe(false); expect(extractionOn()).toBe(false);
    expect(val(`select count(*) from public.businesses where data_class = 'SYNTHETIC'`)).toBe('0');
  });
}

test('a function that deploys but is not ACTIVE, has the JWT check off, or answers an unauthenticated request: stopped at that function', async () => {
  for (const [fail, f, msg] of [['inactive:screenshot-view', 'screenshot-view', 'not listed ACTIVE'], ['nojwt:extract-screenshots', 'extract-screenshots', 'JWT check on']] as const) {
    const r = await deploy({ fail });
    stoppedAt(r, `fn:${f}`);
    expect(r.out).toContain(msg);
    db = `s${RUN}_${++n}`; psql(`create database ${db} template base`, 'postgres');
  }
  process.env.FAKE_PROBE_OPEN = 'rebuild-transcript';
  const open = await deploy();
  stoppedAt(open, 'fn:rebuild-transcript');
  expect(open.out).toContain('was not refused with 401');
});

test('classification fails (the approved business is not found as approved): every business stays UNCLASSIFIED (fail closed), spending off', async () => {
  hook = (q) => { if (q.includes('do $classify$')) psql(`update public.businesses set name = name || ' (renamed)' where id = '${SANDBOX}'`); };
  const r = await deploy();
  stoppedAt(r, 'classify');
  expect(val(`select count(*) from public.businesses where data_class <> 'UNCLASSIFIED'`)).toBe('0');
  expect(Object.keys(r.cli.deployed)).toEqual(FUNCTIONS);
  expect(analysisOn()).toBe(false); expect(extractionOn()).toBe(false);
});

test('provision fails (the member account loses its business slot mid-run): one transaction, nothing created, no business SYNTHETIC, spending off; resume completes it', async () => {
  hook = (q) => { if (q.includes('do $provision$')) psql(`insert into public.business_members (business_id, user_id) values ('${BIZ_A}', '${MEMBER}')`); };
  const r = await deploy();
  stoppedAt(r, 'provision');
  expect(r.out).toContain('RRE_PROVISION: the sandbox member account already belongs to another business');
  expect(val(`select count(*) from public.businesses where id = '${SANDBOX}'`)).toBe('0'); // atomic: the business was not kept
  expect(val(`select count(*) from public.businesses where data_class <> 'UNCLASSIFIED'`)).toBe('0');
  expect(analysisOn()).toBe(false); expect(extractionOn()).toBe(false);
  // the founder fixes the account (removes the wrong link); resume provisions, classifies and verifies
  psql(`delete from public.business_members where user_id = '${MEMBER}'`); hook = null;
  const resumed = await deploy({ cmd: 'resume' });
  expect(resumed.code, resumed.out).toBe(0);
  expect(val(`select string_agg(id::text, ',') from public.businesses where data_class = 'SYNTHETIC'`)).toBe(SANDBOX);
});

test('provisioning is idempotent: repeated runs never create a second business, member or audit row, and it refuses unsafe states', async () => {
  const run = (member = MEMBER, name = SANDBOX_NAME) => psql(readFileSync(join(APP, 'supabase/deploy/stage3a_provision.sql'), 'utf8')
    .split('__BUSINESS_ID__').join(SANDBOX).split('__BUSINESS_NAME__').join(name).split('__MEMBER_USER_ID__').join(member));
  const fp = FINGERPRINT();
  const others = val(`select md5(string_agg(b.id || b.name || coalesce((select string_agg(user_id::text, ',' order by user_id) from public.business_members m where m.business_id = b.id), ''), ',' order by b.id)) from public.businesses b`);
  run(); run(); run();
  expect(val(`select count(*) from public.businesses where name = '${SANDBOX_NAME}'`)).toBe('1');
  expect(val(`select count(*) from public.business_members where user_id = '${MEMBER}'`)).toBe('1');
  expect(val(`select count(*) from public.audit_log where action = 'BUSINESS_CREATED' and business_id = '${SANDBOX}'`)).toBe('1');
  expect(val(`select count(*) from public.audit_log where action = 'MEMBER_ADDED' and business_id = '${SANDBOX}'`)).toBe('1');
  expect(val(`select count(*) from public.cases where business_id = '${SANDBOX}'`)).toBe('0');
  expect(FINGERPRINT()).toBe(fp); // existing businesses, cases, messages, analyses, spending, screenshots unchanged
  expect(val(`select md5(string_agg(b.id || b.name || coalesce((select string_agg(user_id::text, ',' order by user_id) from public.business_members m where m.business_id = b.id), ''), ',' order by b.id)) from public.businesses b where b.id <> '${SANDBOX}'`)).toBe(others);
  const refuse = (f: () => unknown, msg: string) => { let err = ''; try { f(); } catch (e) { err = String((e as { stderr?: unknown }).stderr ?? e); } expect(err, msg).toContain(msg); };
  psql(`update auth.users set email_confirmed_at = now(), last_sign_in_at = now(), encrypted_password = 'x' where id = '${CLIENT_A}'`);
  refuse(() => run(CLIENT_A), 'already belongs to another business');
  psql(`update auth.users set email_confirmed_at = now(), last_sign_in_at = now(), encrypted_password = 'x' where id = '00000000-0000-4000-8000-00000000000f'`);
  refuse(() => run('00000000-0000-4000-8000-00000000000f'), 'the founder cannot be the sandbox member');
  psql(`insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000e1', 'pending@synthetic.test')`);
  refuse(() => run('00000000-0000-4000-8000-0000000000e1'), 'has not finished its invitation');
  refuse(() => run(MEMBER, 'Synthetic Autos A'), 'the sandbox id exists under another name');
  psql(`insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
        values ('${SANDBOX}', 'X-1', 'Synthetic', 'Referral', 'TEXT', gen_random_uuid(), 'DRAFT', 1)`);
  refuse(() => run(), 'the sandbox already has cases');
  // classification also refuses any business that has cases (an existing business with data is never made SYNTHETIC)
  refuse(() => psql(readFileSync(join(APP, 'supabase/deploy/stage3a_deploy.sql'), 'utf8') + readFileSync(join(APP, 'supabase/deploy/stage3a_classify.sql'), 'utf8')
    .split('__BUSINESS_ID__').join(BIZ_A).split('__BUSINESS_NAME__').join(val(`select name from public.businesses where id = '${BIZ_A}'`))), 'only the empty sandbox may be classified');
});

test('a business that already uses the sandbox name under another id stops the deployment at the gates', async () => {
  psql(`insert into public.businesses (id, name) values (gen_random_uuid(), '${SANDBOX_NAME}')`);
  const r = await deploy();
  stoppedAt(r, 'gates');
  expect(r.out).toContain('must be absent or exactly that business with zero cases');
  expect(writes).toEqual([]);
});

test('existing data changing during the run is detected after everything else: stopped, reported, frontend not released', async () => {
  hook = (q) => { if (q.includes('do $classify$')) psql(`update public.case_messages set body = body || ' (changed)' where case_id = (select id from public.cases where reference = 'VER-C-COMPLEX')`); };
  const r = await deploy();
  stoppedAt(r, 'fingerprint-after');
  expect(r.out).toContain('existing data changed during the deployment: cases, case_messages, ver_c_complex');
});

test('the runner dies mid-way (timeout): the workflow failure step keeps spending off and prints the recovery for the step reached', async () => {
  psql(readFileSync(join(APP, 'supabase/deploy/stage3a_deploy.sql'), 'utf8')); // the migration had been applied …
  psql('update private.ai_spend_config set enabled = true where id; update private.extraction_spend_config set enabled = true where id = 1'); // … and someone switched spending on
  const dir = mkdtempSync(join(tmpdir(), 'rre-3a-dead-'));
  const progress = join(dir, 'progress.json');
  writeFileSync(progress, JSON.stringify({ completed: ['gates', 'quiet-start', 'spending-off'], step: 'fn:screenshot-view', verified: false }));
  const r = await deploy({ cmd: 'on-failure', progress });
  expect(r.code).toBe(1);
  expect(r.out).toContain('SAFE  spending re-confirmed OFF (analysis OFF, extraction OFF)');
  expect(r.out).toContain('RECOVERY (fn:screenshot-view):');
  expect(analysisOn()).toBe(false); expect(extractionOn()).toBe(false);
});

test('resume after a function failure completes the deployment without re-running the migration; resume refuses when Stage 3A is not installed', async () => {
  const before = FINGERPRINT();
  const first = await deploy({ fail: 'deploy:screenshot-view' });
  stoppedAt(first, 'fn:screenshot-view');
  expect(first.out).toContain('paid-stage3a-deploy-resume');
  writes.length = 0;
  const resumed = await deploy({ cmd: 'resume' });
  expect(resumed.code, resumed.out).toBe(0);
  expect(resumed.out).toContain('resume: the migration is NOT re-run');
  expect(resumed.out).toContain('STAGE3A_BACKEND_VERIFIED');
  expect(writes.some((w) => w.startsWith('begin;'))).toBe(false); // no migration sent
  expect(Object.keys(resumed.cli.deployed)).toEqual(FUNCTIONS);
  expect(val(`select count(*) from public.businesses where data_class = 'SYNTHETIC'`)).toBe('1');
  expect(analysisOn()).toBe(false); expect(extractionOn()).toBe(false);
  expect(FINGERPRINT()).toBe(before);
  // a fresh database: resume is refused at the gates, nothing changed
  db = `s${RUN}_${++n}`; psql(`create database ${db} template base`, 'postgres'); writes.length = 0;
  const wrong = await deploy({ cmd: 'resume' });
  stoppedAt(wrong, 'gates');
  expect(wrong.out).toContain('resume needs Stage 3A already installed');
  expect(writes).toEqual([]);
});

test('resume refuses to deploy functions when the installed Stage 3A does not verify', async () => {
  psql(readFileSync(join(APP, 'supabase/deploy/stage3a_deploy.sql'), 'utf8'));
  psql('update private.provider_capacity set rpm = 7');
  const r = await deploy({ cmd: 'resume' });
  stoppedAt(r, 'verify');
  expect(r.cli.deployed).toEqual({});
});

test('runner death: with NO failure handling at all, spending is already off at every boundary after the switch-off', async () => {
  const cases: [string, Parameters<typeof deploy>[0], () => void][] = [
    ['migrate', {}, () => psql(`create function public.client_transcript_state(p uuid) returns jsonb language sql as 'select null::jsonb'`)],
    ['verify', {}, () => { hook = (q) => { if (q.includes('rre:verify')) psql('update private.provider_capacity set rpm = 5'); }; }],
    ...FUNCTIONS.map((f) => [`fn:${f}`, { fail: `deploy:${f}` }, () => {}] as [string, Parameters<typeof deploy>[0], () => void]),
    ['provision', {}, () => { hook = (q) => (q.includes('do $provision$') ? { status: 500, message: 'internal' } : undefined); }],
    ['classify', {}, () => { hook = (q) => { if (q.includes('do $classify$')) psql(`update public.businesses set name = name || ' (x)' where id = '${SANDBOX}'`); }; }],
  ];
  for (const [step, opts, prepare] of cases) {
    db = `s${RUN}_${++n}`; psql(`create database ${db} template base`, 'postgres'); hook = null;
    expect(analysisOn(), step).toBe(true); // ON before the run, as on staging (run 75)
    prepare();
    const r = await deploy({ ...opts, dead: true });
    expect(r.out, step).toContain(`STAGE3A_DEPLOY_STOPPED at ${step}`);
    expect(r.out, step).toContain('SIMULATED RUNNER DEATH: no failure handling ran');
    expect(r.out, step).not.toContain('SAFE  spending re-confirmed');
    expect(analysisOn(), step).toBe(false); // off because the sequence switched it off and never on again
    expect(extractionOn(), step).toBe(false);
  }
});
