// The durable paid-staging tool (supabase/scripts/paid-staging.mjs), run for real against the
// LOCAL test database through a fake Supabase Management API (its SQL runs in that database, as
// the real endpoint runs it in staging), a fake platform in front of the function, and a fake
// copy of the staging site. The preload routes only those hosts: the Kimi API is unreachable, so
// any provider call would fail the test. Synthetic data only.

import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
// @ts-expect-error plain ES module without type declarations
import { ACTIVATE_SQL, DEACTIVATE_SQL, schemaProblem } from '../../supabase/scripts/paid-staging.mjs';
import { makeRoomForCase, one, sql } from './psqlDb';

const SCRIPT = fileURLToPath(new URL('../../supabase/scripts/paid-staging.mjs', import.meta.url));
const PRELOAD = pathToFileURL(fileURLToPath(new URL('./fixtures/route-to-local.mjs', import.meta.url))).href;
const FUNCTIONS_DIR = fileURLToPath(new URL('../../supabase/functions', import.meta.url));
const REF = 'aqwdwswpmbnzmkvyuqil';
const PAT = `sbp_${randomBytes(20).toString('hex')}`;
const KIMI_KEY = `sk-TESTONLY${randomBytes(16).toString('hex')}`;
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

function functionSources(dir = FUNCTIONS_DIR): string {
  return readdirSync(dir).sort().map((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? functionSources(p) : `// ${p}\n${readFileSync(p, 'utf8')}`;
  }).join('\n');
}
function oldSources(): string {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: FUNCTIONS_DIR, encoding: 'utf8', maxBuffer: 20_000_000 });
  return git('ls-tree', '-r', '--name-only', '9ee3767', '--', '.').split('\n').filter(Boolean).map((f) => `// ${f}\n${git('show', `9ee3767:./${f}`)}`).join('\n');
}
const ezbr = (text: string) => Buffer.concat([Buffer.from('EZBR'), brotliCompressSync(Buffer.from(text))]);
const CURRENT_BODY = ezbr(functionSources());

const FRONTEND_JS = 'const a="Run paid analysis";const b="This will run one paid AI analysis and one independent AI review. The total permitted cost is capped at $1.";rpc("founder_ai_spend_summary");';
const knobs = {
  secrets: new Map<string, string>(),
  fn: { status: 'ACTIVE', verify_jwt: true, version: 42, updated_at: 1 } as Record<string, unknown>,
  body: CURRENT_BODY,
  frontendJs: FRONTEND_JS,
  /** Management API calls answered 403 (a token without that permission): SQL tags or "METHOD /route". */
  deny: new Set<string>(),
  /** The standing token has no Edge Functions read (as in staging, run #103). */
  standingFunctionBlind: false,
  /** Stage 3C: the analysis worker's metadata (null: not deployed) and deployed body. */
  worker: { status: 'ACTIVE', verify_jwt: false, version: 3 } as Record<string, unknown> | null,
  workerBody: CURRENT_BODY,
};
const mgmtLog: string[] = [];
const tokenLog: string[] = [];
const FN_PAT = `sbp_${randomBytes(20).toString('hex')}`;
const fnRequests: { auth: boolean }[] = [];
function reset() {
  knobs.secrets = new Map([['ANALYSIS_PROVIDER', 'fake'], ['ALLOW_FAKE_PROVIDER', 'staging-only']]);
  knobs.fn = { status: 'ACTIVE', verify_jwt: true, version: 42, updated_at: 1 };
  knobs.body = CURRENT_BODY;
  knobs.frontendJs = FRONTEND_JS;
  knobs.deny = new Set();
  knobs.standingFunctionBlind = false;
  knobs.worker = { status: 'ACTIVE', verify_jwt: false, version: 3 };
  knobs.workerBody = CURRENT_BODY;
  mgmtLog.length = 0;
  tokenLog.length = 0;
  fnRequests.length = 0;
}

const readBody = (req: IncomingMessage) => new Promise<string>((r) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => r(b)); });
const send = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };

/** The Management API: SQL runs in the local test database as its owner (like the real endpoint). */
const mgmt = createServer((req, res) => { void (async () => {
  const u = new URL(req.url ?? '/', 'http://x');
  if (!u.pathname.startsWith(`/v1/projects/${REF}`)) return send(res, 404, { message: 'project not found' });
  const route = u.pathname.replace(`/v1/projects/${REF}`, '');
  const fnRead = req.method === 'GET' && /^\/(functions\/(analyze-case|analysis-worker)(\/body)?|secrets)$/.test(route);
  if (req.headers.authorization === `Bearer ${FN_PAT}`) {
    tokenLog.push(`FN ${req.method} ${route}`);
    // the temporary deploy token: Edge Functions + secrets read, NO database permission
    if (!fnRead) return send(res, 403, { message: 'Forbidden', missing_permissions: ['database_read'] });
  } else if (req.headers.authorization === `Bearer ${PAT}`) {
    tokenLog.push(`PAT ${req.method} ${route}`);
    // the standing token as it is in staging (run #103): database read only, no Edge Functions read
    if (knobs.standingFunctionBlind && route.startsWith('/functions')) return send(res, 403, { message: 'Forbidden', missing_permissions: ['project_admin_read'] });
  } else return send(res, 401, { message: 'Unauthorized' });
  const raw = await readBody(req);
  if (route === '/database/query' && req.method === 'POST') {
    const query = (JSON.parse(raw) as { query: string }).query;
    const tag = /^\/\* rre:([a-z]+) \*\//.exec(query)?.[1] ?? 'untagged';
    mgmtLog.push(tag);
    if (knobs.deny.has(tag)) return send(res, 403, { message: 'Forbidden', missing_permissions: ['database_write'] });
    const body = query.replace(/^\/\*[^*]*\*\/\s*/, '');
    try {
      if (/^do \$rre\$/.test(body)) { sql(body); return send(res, 201, []); }
      const rows = sql(`select coalesce(json_agg(t), '[]') from (${body}) t`);
      return send(res, 201, JSON.parse(rows.join('\n') || '[]'));
    } catch (e) { return send(res, 400, { message: (e as Error).message }); }
  }
  mgmtLog.push(`${req.method} ${route}`);
  if (knobs.deny.has(`${req.method} ${route}`)) return send(res, 403, { message: 'Forbidden', missing_permissions: ['secrets_write'] });
  if (route === '/functions/analyze-case' && req.method === 'GET') return send(res, 200, knobs.fn);
  if (route === '/functions/analysis-worker' && req.method === 'GET') return knobs.worker ? send(res, 200, knobs.worker) : send(res, 404, { message: 'Function not found' });
  if (route === '/functions/analysis-worker/body' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(knobs.workerBody); return; }
  if (route === '/functions/analyze-case/body' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(knobs.body); return; }
  if (route === '/secrets' && req.method === 'GET') return send(res, 200, [...knobs.secrets].map(([name, value]) => ({ name, value: sha(value) })));
  if (route === '/secrets' && req.method === 'POST') { for (const s of JSON.parse(raw) as { name: string; value: string }[]) knobs.secrets.set(s.name, s.value); return send(res, 201, undefined); }
  if (route === '/secrets' && req.method === 'DELETE') { for (const n of JSON.parse(raw) as string[]) knobs.secrets.delete(n); return send(res, 200, {}); }
  return send(res, 404, { message: 'not found' });
})(); });

/** The platform in front of the function: verify_jwt ON, so a request without a JWT never reaches it. */
const fnServer = createServer((req, res) => {
  fnRequests.push({ auth: Boolean(req.headers.authorization) || Boolean(req.headers['x-rre-worker-token']) });
  // Stage 3C: the worker has the platform JWT check OFF; its own token gate refuses a request without a token
  if ((req.url ?? '').startsWith('/functions/v1/analysis-worker')) return send(res, 401, { state: 'UNAUTHORIZED' });
  send(res, 401, { code: 401, message: 'Missing authorization header' });
});
/** The staging site. */
const pages = createServer((req, res) => {
  if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><script type="module" crossorigin src="/assets/index-abc.js"></script>'); return; }
  if (req.url === '/assets/index-abc.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(knobs.frontendJs); return; }
  res.writeHead(404); res.end();
});

const listen = (s: Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as { port: number }).port}`)));
let MGMT_URL = '';
let FN_URL = '';
let PAGES_URL = '';

const restoreDb = () => sql(`update private.ai_spend_config set enabled = false, budget_usd = 20, stop_at_usd = 18, max_reservation_usd = 1,
    founder_attempts_24h = 10, case_attempts_24h = 3, case_attempts_total = 10 where id = true;
  update private.ai_model_prices set active = (model = 'FAKE-PROVIDER-NOT-AI');
  update private.ai_model_prices set input_usd_per_mtok = 3, output_usd_per_mtok = 15, max_output_tokens = 8000 where model = 'kimi-k3';
  delete from private.ai_spend_ledger where reconciliation_note = 'paid-staging test: synthetic committed spend';
  update private.ai_spend_ledger set status = 'RECONCILED', actual_usd = coalesce(actual_usd, 0), settled_by = 'RECONCILIATION',
    reconciliation_note = 'test fixture: cleared between tests', settled_at = now() where status in ('RESERVED', 'HELD')`);
const state = () => one(`select enabled || ' ' || budget_usd::numeric(10,2) || '/' || stop_at_usd::numeric(10,2) || '/' || max_reservation_usd::numeric(10,2)
    || ' kimi:' || (select active from private.ai_model_prices where model = 'kimi-k3')
    || ' limits:' || founder_attempts_24h || '/' || case_attempts_24h || '/' || case_attempts_total from private.ai_spend_config where id = true`);
const OFF_STATE = 'false 20.00/18.00/1.00 kimi:false limits:10/3/10';
const committed = () => Number(one('select private.ai_committed_usd()'));
/** A settled synthetic reservation that raises committed spending to `target` USD. */
function commitSpend(target: number) {
  const add = Math.max(0, target - committed());
  sql(`insert into private.ai_spend_ledger (analysis_id, case_id, business_id, founder_id, analyst_model, reviewer_model, analyst_input_bound, analyst_max_output,
       reviewer_input_bound, reviewer_max_output, analyst_in_price, analyst_out_price, reviewer_in_price, reviewer_out_price, reserved_usd, status, actual_usd,
       settled_by, reconciliation_note, settled_at)
     values (:'a', :'c', :'c', :'c', 'kimi-k3', 'kimi-k3', 1, 1, 1, 1, 3, 15, 3, 15, :'x', 'SETTLED', :'x', 'RECONCILIATION',
       'paid-staging test: synthetic committed spend', now())`, { a: randomUUID(), c: randomUUID(), x: add.toFixed(4) });
}
const dashCases = () => Number(one(`select count(*) from public.cases where reference like 'DASH-PAID-%'`));

test.beforeAll(async () => {
  sql('select tests.seed() where not exists (select 1 from public.founders)');
  MGMT_URL = await listen(mgmt);
  FN_URL = await listen(fnServer);
  PAGES_URL = await listen(pages);
});
test.afterAll(async () => {
  for (const s of [mgmt, fnServer, pages]) await new Promise((r) => s.close(r));
  restoreDb();
});
test.beforeEach(() => { reset(); makeRoomForCase(); restoreDb(); });

type Run = { code: number | null; out: string };
function run(cmd: string, over: Record<string, string | undefined> = {}, extra: string[] = []): Promise<Run> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', ROUTE_MGMT: MGMT_URL, ROUTE_FUNCTIONS: FN_URL, ROUTE_PAGES: PAGES_URL };
  for (const [k, v] of Object.entries({ SUPABASE_ACCESS_TOKEN: PAT, KIMI_API_KEY: KIMI_KEY, ...over })) if (v !== undefined) env[k] = v;
  const child = spawn(process.execPath, ['--import', PRELOAD, SCRIPT, cmd, ...extra], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  return new Promise((r) => child.on('exit', (code) => r({ code, out })));
}
/** Neither secret, nor its SHA-256 fingerprint, nor any 12-character slice of it, appears. */
const noSecrets = (out: string) => {
  for (const s of [PAT, KIMI_KEY, FN_PAT]) {
    expect(out, 'a credential was printed').not.toContain(s);
    expect(out, 'a credential fingerprint was printed').not.toContain(sha(s));
    for (let i = 0; i + 12 <= s.length; i++) expect(out, 'part of a credential was printed').not.toContain(s.slice(i, i + 12));
  }
};
const noCredentialedFunctionCall = () => expect(fnRequests.every((r) => !r.auth)).toBe(true);

// ---------------------------------------------------------------- activation

test('activate: Kimi settings, spending on with a USD 3 allowance and the USD 1 cap, a synthetic case, readiness PASSED; no provider call', async () => {
  expect(committed(), 'precondition: the local ledger leaves room for one USD 1 analysis').toBeLessThanOrEqual(2);
  const before = dashCases();
  const r = await run('activate');
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain('RESULT: ACTIVATE PASSED');
  // settings: exactly Kimi; the fake permission removed
  expect(knobs.secrets.get('ANALYSIS_PROVIDER')).toBe('kimi');
  expect(knobs.secrets.get('ALLOW_PAID_PROVIDER')).toBe('staging-only');
  expect(knobs.secrets.get('KIMI_API_KEY')).toBe(KIMI_KEY);
  expect(knobs.secrets.has('ALLOW_FAKE_PROVIDER')).toBe(false);
  // database: one atomic activation; limits and cap unchanged
  expect(state()).toBe('true 3.00/3.00/1.00 kimi:true limits:10/3/10');
  expect(mgmtLog.filter((t) => t === 'activate')).toHaveLength(1);
  // the synthetic case: submitted by the synthetic business, analysable, no analysis
  expect(dashCases()).toBe(before + 1);
  expect(one(`select b.name || ' | ' || c.workflow_state || ' | ' || (select count(*) from public.analyses a where a.case_id = c.id)
      from public.cases c join public.businesses b on b.id = c.business_id where c.reference like 'DASH-PAID-%' order by c.created_at desc limit 1`))
    .toBe('Synthetic Autos A | SUBMITTED | 0');
  expect(one(`select (position('Synthetic Autos A: 9,500 is already a very good price.' in m.body) > 0)::text from public.case_messages m
      join public.cases c on c.id = m.case_id where c.reference like 'DASH-PAID-%' and m.kind = 'PASTED_CONVERSATION' order by c.created_at desc limit 1`)).toBe('true');
  // readiness ran: founder and business access proven through RLS, frontend and platform checked
  expect(r.out).toContain('as the founder: spending summary says enabled, the case is visible and analysable');
  expect(r.out).toContain('as the business: no analysis readable, no internal field, no spending summary, cannot start an analysis');
  expect(r.out).toContain('PASS  a request with no credential is refused by the platform');
  expect(r.out).toContain('PASS  the live frontend');
  expect(r.out).toContain('PASS  KIMI_API_KEY equals the protected GitHub secret (digest; value not shown)');
  noCredentialedFunctionCall();
  expect(Number(one(`select count(*) from public.analyses a join public.cases c on c.id = a.case_id where c.reference like 'DASH-PAID-%'`))).toBe(0);
  noSecrets(r.out);

  // a second activation reuses the eligible case (no duplicates) and stays at the same limits
  const again = await run('activate');
  expect(again.code, again.out).toBe(0);
  expect(dashCases()).toBe(before + 1);
  expect(state()).toBe('true 3.00/3.00/1.00 kimi:true limits:10/3/10');
});

test('activate refuses a wrong kimi-k3 price: nothing changed (settings, spending, cases)', async () => {
  sql(`update private.ai_model_prices set output_usd_per_mtok = 16 where model = 'kimi-k3'`);
  const before = dashCases();
  const r = await run('activate');
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain('FAIL  the kimi-k3 price row is the reviewed USD 3 / 15, cap 8000');
  expect(state()).toBe(OFF_STATE);
  expect(knobs.secrets.get('ANALYSIS_PROVIDER')).toBe('fake');
  expect(knobs.secrets.has('KIMI_API_KEY')).toBe(false);
  expect(dashCases()).toBe(before);
  noSecrets(r.out);
});

test('activate refuses when committed spending leaves no room for a USD 1 analysis under USD 3: nothing changed', async () => {
  commitSpend(2.5);
  const r = await run('activate');
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain('FAIL  committed spending leaves room for one USD 1 analysis under USD 3');
  expect(state()).toBe(OFF_STATE);
  expect(knobs.secrets.has('KIMI_API_KEY')).toBe(false);
});

test('activate refuses a deployed function that is not the reviewed Kimi-capable code, and missing or malformed credentials', async () => {
  knobs.body = ezbr(oldSources());
  let r = await run('activate');
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain('FAIL  the deployed code is the reviewed Kimi-capable version');
  expect(state()).toBe(OFF_STATE);
  expect(knobs.secrets.has('KIMI_API_KEY')).toBe(false);
  reset();
  for (const [over, want] of [
    [{ KIMI_API_KEY: undefined }, 'refused: KIMI_API_KEY is no key given'],
    [{ KIMI_API_KEY: 'sk-ant-api03-notakimikey000000000000000' }, 'refused: KIMI_API_KEY is not shaped like a Kimi API key'],
    [{ SUPABASE_ACCESS_TOKEN: undefined }, 'refused: SUPABASE_ACCESS_TOKEN: no access token given'],
  ] as [Record<string, string | undefined>, string][]) {
    r = await run('activate', over);
    expect(r.code, want).toBe(2);
    expect(r.out).toContain(want);
    expect(mgmtLog).toEqual([]);
  }
});

test('two activations started at the same time: one consistent final state, exactly one synthetic case, each change atomic', async () => {
  expect(committed()).toBeLessThanOrEqual(2);
  sql(`update public.cases set workflow_state = 'AWAITING_ADMIN_REVIEW' where reference like 'DASH-PAID-%' and workflow_state = 'SUBMITTED'`);
  const before = dashCases();
  const [a, b] = await Promise.all([run('activate'), run('activate')]);
  expect([a.code, b.code], `${a.out}\n${b.out}`).toEqual([0, 0]);
  expect(state()).toBe('true 3.00/3.00/1.00 kimi:true limits:10/3/10');
  expect(dashCases()).toBe(before + 1);
  expect(mgmtLog.filter((t) => t === 'activate')).toHaveLength(2);
  noSecrets(a.out + b.out);
});

test('a token without a required permission fails closed: nothing changed, no broader access requested', async () => {
  for (const denied of ['POST /secrets', 'activate']) {
    reset();
    restoreDb();
    knobs.deny.add(denied);
    const r = await run('activate');
    expect(r.code, denied).toBe(1);
    expect(r.out).toMatch(/lacks a permission for (POST \/secrets|POST \/database\/query)/);
    expect(state(), denied).toBe(OFF_STATE);
    expect(r.out).not.toMatch(/all_access|scope|login|authorize/i);
    noSecrets(r.out);
  }
});

test('secrets never reach the GitHub step summary either', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rre-summary-'));
  try {
    const file = join(dir, 'summary.md');
    const r = await run('activate', { GITHUB_STEP_SUMMARY: file });
    expect(r.code, r.out).toBe(0);
    const summary = readFileSync(file, 'utf8');
    expect(summary).toContain('RESULT: ACTIVATE PASSED');
    noSecrets(summary);
    noSecrets(r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- the activation statement itself (atomic, exact key)

test('the activation statement is atomic and keyed on id = true: each refusal rolls back everything', () => {
  sql(`update private.ai_model_prices set max_output_tokens = 9000 where model = 'kimi-k3'`);
  expect(() => sql(ACTIVATE_SQL)).toThrow(/RRE_ACTIVATE: the kimi-k3 price row is not the reviewed/);
  expect(state()).toBe(OFF_STATE.replace('kimi:false', 'kimi:false'));
  restoreDb();
  commitSpend(2.2);
  expect(() => sql(ACTIVATE_SQL)).toThrow(/RRE_ACTIVATE: committed spending .* leaves no room/);
  expect(state()).toBe(OFF_STATE);
  restoreDb();
  // zero configuration rows: refused, and nothing else changed (inside a transaction that is rolled back)
  expect(() => sql(`begin; delete from private.ai_spend_config; ${ACTIVATE_SQL} rollback;`)).toThrow(/RRE_ACTIVATE: expected exactly one spending configuration row/);
  expect(state()).toBe(OFF_STATE);
  // a cap other than USD 1 is refused (the cap is never changed by activation)
  sql('update private.ai_spend_config set max_reservation_usd = 2 where id = true');
  expect(() => sql(ACTIVATE_SQL)).toThrow(/RRE_ACTIVATE: the per-analysis cap is not USD 1/);
  restoreDb();
  // success: exactly the expected change; the allowance is lowered, never raised
  sql(ACTIVATE_SQL);
  expect(state()).toBe('true 3.00/3.00/1.00 kimi:true limits:10/3/10');
  restoreDb();
  sql('update private.ai_spend_config set budget_usd = 2.5, stop_at_usd = 2.5 where id = true');
  sql(ACTIVATE_SQL);
  expect(state()).toBe('true 2.50/2.50/1.00 kimi:true limits:10/3/10');
});

test('the singleton-key schema check accepts only a boolean primary key id with CHECK (id) and exactly one row', () => {
  const live = JSON.parse(one(`select json_build_object(
    'id_type', (select data_type from information_schema.columns where table_schema = 'private' and table_name = 'ai_spend_config' and column_name = 'id'),
    'pk', (select coalesce(json_agg(a.attname order by a.attname), '[]'::json) from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
            where i.indrelid = 'private.ai_spend_config'::regclass and i.indisprimary),
    'id_check', exists (select 1 from pg_constraint where conrelid = 'private.ai_spend_config'::regclass and contype = 'c' and pg_get_constraintdef(oid) = 'CHECK (id)'),
    'rows', (select count(*) from private.ai_spend_config), 'key_rows', (select count(*) from private.ai_spend_config where id = true))`)!);
  expect(schemaProblem(live)).toBeNull();
  expect(schemaProblem({ ...live, id_type: 'integer' })).toMatch(/not a boolean/);
  expect(schemaProblem({ ...live, pk: ['id', 'x'] })).toMatch(/primary key/);
  expect(schemaProblem({ ...live, id_check: false })).toMatch(/CHECK \(id\)/);
  expect(schemaProblem({ ...live, rows: 2 })).toMatch(/exactly one row/);
  expect(schemaProblem({ ...live, key_rows: 0 })).toMatch(/exactly one row/);
});

// ---------------------------------------------------------------- deactivation

test('deactivate: spending off and kimi-k3 inactive, the Kimi key kept; deactivate-and-remove-key deletes the paid settings', async () => {
  expect((await run('activate')).code).toBe(0);
  let r = await run('deactivate', { KIMI_API_KEY: undefined });
  expect(r.code, r.out).toBe(0);
  expect(state()).toBe('false 3.00/3.00/1.00 kimi:false limits:10/3/10');
  expect(knobs.secrets.get('KIMI_API_KEY')).toBe(KIMI_KEY);
  expect(r.out).toContain('PASS  the Kimi key is kept');
  expect(mgmtLog.filter((t) => t === 'deactivate')).toHaveLength(1);
  // readiness now fails closed: spending is off
  r = await run('readiness');
  expect(r.code).toBe(1);
  expect(r.out).toContain('FAIL  spending is enabled');
  r = await run('deactivate-and-remove-key', { KIMI_API_KEY: undefined });
  expect(r.code, r.out).toBe(0);
  expect([...knobs.secrets.keys()].filter((n) => /KIMI|ALLOW_PAID|ANALYSIS_PROVIDER/.test(n))).toEqual([]);
  noSecrets(r.out);
  // the deactivation statement itself asserts one row each
  expect(() => sql(`begin; delete from private.ai_spend_config; ${DEACTIVATE_SQL} rollback;`)).toThrow(/RRE_DEACTIVATE: the configuration update changed 0 rows/);
});

// ---------------------------------------------------------------- readiness catches what would break the dashboard test

test('readiness fails when the live frontend lacks the paid action, when the fake is still allowed, or when the key differs', async () => {
  expect((await run('activate')).code).toBe(0);
  knobs.frontendJs = 'const a="Run analysis";';
  let r = await run('readiness');
  expect(r.code).toBe(1);
  expect(r.out).toContain('FAIL  the live frontend');
  knobs.frontendJs = FRONTEND_JS;
  knobs.secrets.set('ALLOW_FAKE_PROVIDER', 'staging-only');
  r = await run('readiness');
  expect(r.code).toBe(1);
  expect(r.out).toContain('FAIL  no fake-provider, Anthropic or model-override setting is present');
  knobs.secrets.delete('ALLOW_FAKE_PROVIDER');
  r = await run('readiness', { KIMI_API_KEY: `sk-OTHERKEY${randomBytes(16).toString('hex')}` });
  expect(r.code).toBe(1);
  expect(r.out).toContain('FAIL  KIMI_API_KEY equals the protected GitHub secret');
  r = await run('readiness');
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain('RESULT: READINESS PASSED');
  noCredentialedFunctionCall();
  noSecrets(r.out);
});

test('the tool never names the Kimi endpoint and never starts an analysis or sends a credential to the function', () => {
  const code = readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  expect(code).not.toMatch(/moonshot|api\.kimi|chat\/completions/i);
  // founder_start_analysis appears once: inside the business check, which must be refused (and rolls back if not)
  expect(code.match(/founder_start_analysis/g)).toHaveLength(1);
  expect(code).toMatch(/perform public\.founder_start_analysis\('\$\{caseId\}'\);\s*raise exception 'RRE_READY: a business account can start an analysis'/);
  // the only Bearer credential sent is the Management API token, and the function is called once, with no credential
  expect(code.match(/Bearer \$\{/g)).toEqual(['Bearer ${']);
  expect(code).toContain('authorization: `Bearer ${token}`');
  expect(code).toContain('const token = useFn ? FN_TOKEN : TOKEN;');
  expect(code.match(/fetch\(FUNCTION_URL/g)).toHaveLength(1);
  expect(code).not.toMatch(/fetch\(FUNCTION_URL[^)]*authorization/i);
});

// ---------------------------------------------------------------- code-only function deploy (paid-function-deploy)
/** The live function before this deploy: today's sources with pipeline.ts as deployed at 75c8102 (old wording). */
function previousBody(): Buffer {
  const old = execFileSync('git', ['show', '75c8102:./_shared/analysis-pipeline/pipeline.ts'], { cwd: FUNCTIONS_DIR, encoding: 'utf8' });
  const now = readFileSync(join(FUNCTIONS_DIR, '_shared/analysis-pipeline/pipeline.ts'), 'utf8');
  return ezbr(functionSources().replace(now, old));
}

test('paid-function-deploy snapshot (Stage 3D): only a reviewed prompt change is accepted (v9 -> commercial-delivery v10 and back); any other prompt difference refuses', async () => {
  expect((await run('activate')).code).toBe(0);
  const dir = mkdtempSync(join(tmpdir(), 'rre-snap-'));
  const env = { RRE_SNAPSHOT_FILE: join(dir, 'before.json') };
  try {
    // deployed: the previous approved prompts (v9); this commit: Stage 3D -> a reviewed transition
    knobs.body = ezbr(functionSources().split("'rre-7c-eval-analyst-v11+reviewer-v10'").join("'rre-7a-bdi-analyst-v9+reviewer-v8'").replace('Be useful, not agreeable.', 'Be useful.'));
    let r = await run('snapshot', env);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('PASS  a reviewed prompt change: deployed rre-7a-bdi-analyst-v9+reviewer-v8 -> this commit rre-7c-eval-analyst-v11+reviewer-v10');
    // an unknown deployed version with different prompt text is refused (no silent prompt change)
    knobs.body = ezbr(functionSources().split("'rre-7c-eval-analyst-v11+reviewer-v10'").join("'rre-9z-unreviewed'").replace('Be useful, not agreeable.', 'Be useful.'));
    r = await run('snapshot', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('missing: rre-7c-eval-analyst-v11+reviewer-v10 (or a reviewed previous prompt version)'); // refused before anything else
  } finally {
    knobs.body = CURRENT_BODY;
  }
});

test('paid-function-deploy: snapshot, code-only deploy, verify PASSED; nothing else changed; any other change fails the verification', async () => {
  expect((await run('activate')).code).toBe(0); // a Kimi-configured staging, as live
  const dir = mkdtempSync(join(tmpdir(), 'rre-snap-'));
  const env = { RRE_SNAPSHOT_FILE: join(dir, 'before.json') };
  try {
    const settingsBefore = new Map(knobs.secrets);
    const stateBefore = state();
    knobs.body = previousBody();
    mgmtLog.length = 0;
    const snap = await run('snapshot', env);
    expect(snap.code, snap.out).toBe(0);
    expect(snap.out).toContain('RESULT: SNAPSHOT PASSED');
    expect(mgmtLog.filter((t) => /^(POST|DELETE) \/secrets$|^(activate|deactivate|casecreate)$/.test(t))).toEqual([]); // read-only
    expect(readFileSync(env.RRE_SNAPSHOT_FILE, 'utf8')).not.toContain(sha(KIMI_KEY));
    noSecrets(snap.out);

    // not yet deployed: same version, old wording
    let r = await run('function-verify', env);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('FAIL  a new function version was deployed');

    // the deploy script: new code, new version; nothing else
    knobs.fn = { ...knobs.fn, version: 43 };
    knobs.body = CURRENT_BODY;
    mgmtLog.length = 0;
    r = await run('function-verify', env);
    expect(r.code, r.out).toBe(0);
    for (const line of ['PASS  a new function version was deployed — version 42 -> 43',
      'PASS  deployed code where it matters: prompt version rre-7c-eval-analyst-v11+reviewer-v10 (this commit), model kimi-k3, timeouts 80/45/35 s, run deadline 130 s',
      'PASS  the complete analyst and reviewer prompt text is this commit\'s',
      'PASS  the deployed rejected-recommendation wording is this commit\'s ("Draft withheld … not a decision about the prospect")',
      'PASS  function settings unchanged', 'PASS  spending unchanged', 'PASS  every row of every table in the public and private schemas is unchanged (full-row digests)',
      'PASS  a request with no credential is refused by the platform', 'RESULT: FUNCTION-VERIFY PASSED']) expect(r.out).toContain(line);
    expect(mgmtLog.filter((t) => /^(POST|DELETE) \/secrets$|^(activate|deactivate|casecreate)$/.test(t))).toEqual([]);
    expect(new Map(knobs.secrets)).toEqual(settingsBefore);
    expect(state()).toBe(stateBefore);
    noCredentialedFunctionCall();
    noSecrets(r.out);

    // the new code deployed but still carrying the old wording (wrong commit) fails
    knobs.body = previousBody();
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  the deployed rejected-recommendation wording is this commit\'s');
    knobs.body = CURRENT_BODY;

    // a timeout changed in the deployed code fails
    knobs.body = ezbr(functionSources().replace('PAID_ANALYST_TIMEOUT_MS = 80000', 'PAID_ANALYST_TIMEOUT_MS = 90000'));
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  deployed code where it matters');
    knobs.body = CURRENT_BODY;

    // a settings change fails
    knobs.secrets.set('ALLOW_PAID_PROVIDER', 'staging-only ');
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    knobs.secrets = new Map(settingsBefore);

    // a spending change fails
    sql(`update private.ai_spend_config set case_attempts_total = 11 where id = true`);
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  spending unchanged');
    sql(`update private.ai_spend_config set case_attempts_total = 10 where id = true`);

    // a data change (one case's state) fails
    const c = one(`select id from public.cases order by id limit 1`)!;
    sql(`alter table public.cases disable trigger user; update public.cases set evidence_version = evidence_version + 1 where id = :'c'`, { c });
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  every row of every table in the public and private schemas is unchanged');
    expect(r.out).toContain('changed: public.cases');
    sql(`update public.cases set evidence_version = evidence_version - 1 where id = :'c'; alter table public.cases enable trigger user;`, { c });

    // a change to ANY column of ANY row is detected (here: one character of one stored message), not just counts
    const m = one(`select id from public.case_messages order by id limit 1`)!;
    sql(`alter table public.case_messages disable trigger user; update public.case_messages set body = body || ' ' where id = :'m'`, { m });
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('changed: public.case_messages');
    sql(`update public.case_messages set body = left(body, -1) where id = :'m'; alter table public.case_messages enable trigger user;`, { m });

    // a prompt text change anywhere in the deployed code is detected (one word in the middle of the analyst prompt)
    knobs.body = ezbr(functionSources().replace('Be useful, not agreeable.', 'Be agreeable.'));
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  the complete analyst and reviewer prompt text is this commit\'s');
    knobs.body = CURRENT_BODY;
    r = await run('function-verify', env);
    expect(r.code, r.out).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run #103: with a function-blind standing token the snapshot stops naming endpoint and credential; the temporary token reads ONLY the function and settings list, the database stays on the standing token', async () => {
  expect((await run('activate')).code).toBe(0);
  const dir = mkdtempSync(join(tmpdir(), 'rre-snap-'));
  const env = { RRE_SNAPSHOT_FILE: join(dir, 'before.json') };
  try {
    knobs.standingFunctionBlind = true;
    knobs.body = previousBody();
    // reproduction of run #103: the standing token alone
    let r = await run('snapshot', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('RESULT: SNAPSHOT FAILED — the access token lacks a permission for GET /functions/analyze-case (credential: SUPABASE_ACCESS_TOKEN)');
    noSecrets(r.out);

    // the correction: the temporary token for function/settings reads
    const stateBefore = state();
    const settingsBefore = new Map(knobs.secrets);
    tokenLog.length = 0;
    r = await run('snapshot', { ...env, SUPABASE_FUNCTIONS_TOKEN: FN_PAT });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('RESULT: SNAPSHOT PASSED');
    const fnCalls = tokenLog.filter((t) => t.startsWith('FN ')).map((t) => t.slice(3));
    expect(new Set(fnCalls)).toEqual(new Set(['GET /functions/analyze-case', 'GET /functions/analyze-case/body', 'GET /secrets']));
    expect(tokenLog.filter((t) => t.startsWith('PAT ')).every((t) => t === 'PAT POST /database/query')).toBe(true); // database checks: standing token
    expect(tokenLog.some((t) => t === 'PAT POST /database/query')).toBe(true);
    noSecrets(r.out);

    // after the deploy: the verification with the same split passes, nothing else changed
    knobs.fn = { ...knobs.fn, version: 43 };
    knobs.body = CURRENT_BODY;
    tokenLog.length = 0;
    r = await run('function-verify', { ...env, SUPABASE_FUNCTIONS_TOKEN: FN_PAT });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('RESULT: FUNCTION-VERIFY PASSED');
    expect(tokenLog.filter((t) => t.startsWith('FN ')).every((t) => /^FN GET \/(functions\/(analyze-case|analysis-worker)(\/body)?|secrets)$/.test(t))).toBe(true);
    expect(new Map(knobs.secrets)).toEqual(settingsBefore);
    expect(state()).toBe(stateBefore);
    noCredentialedFunctionCall();
    noSecrets(r.out);

    // the temporary token is refused for every other command (never used for a settings write)
    for (const cmd of ['activate', 'deactivate', 'readiness', 'diagnose']) {
      r = await run(cmd, { SUPABASE_FUNCTIONS_TOKEN: FN_PAT });
      expect(r.code, cmd).toBe(2);
      expect(r.out).toContain(`refused: SUPABASE_FUNCTIONS_TOKEN is only for snapshot and function-verify, not ${cmd}`);
      noSecrets(r.out);
    }
    r = await run('snapshot', { ...env, SUPABASE_FUNCTIONS_TOKEN: 'sb_secret_x' });
    expect(r.code).toBe(2);
    expect(r.out).toContain('refused: SUPABASE_FUNCTIONS_TOKEN: a secret API key was given');
  } finally {
    knobs.body = CURRENT_BODY;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 3C: the verification also proves the analysis worker — deployed, ACTIVE, JWT check OFF, this commit\'s token-gated code, refusing a request without a token', async () => {
  expect((await run('activate')).code).toBe(0);
  const dir = mkdtempSync(join(tmpdir(), 'rre-snap-'));
  const env = { RRE_SNAPSHOT_FILE: join(dir, 'before.json') };
  try {
    knobs.body = previousBody();
    expect((await run('snapshot', env)).code).toBe(0);
    knobs.fn = { ...knobs.fn, version: 43 };
    knobs.body = CURRENT_BODY;
    let r = await run('function-verify', env);
    expect(r.code, r.out).toBe(0);
    for (const line of ['PASS  analyze-case queues Kimi analyses for the independent stages (Stage 3C: internal_job_enqueue)',
      'PASS  analysis-worker is ACTIVE with the platform JWT check OFF', 'PASS  analysis-worker code is this commit\'s staged worker',
      'PASS  a request to the worker without a token is refused (no claim, no provider call)']) expect(r.out).toContain(line);
    knobs.worker = null;
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  the analysis-worker function is deployed');
    knobs.worker = { status: 'ACTIVE', verify_jwt: true, version: 3 };
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  analysis-worker is ACTIVE with the platform JWT check OFF');
    knobs.worker = { status: 'ACTIVE', verify_jwt: false, version: 3 };
    knobs.workerBody = ezbr(functionSources().split('x-rre-worker-token').join('x-no-token-gate')); // a worker without the token gate
    r = await run('function-verify', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  analysis-worker code is this commit\'s staged worker');
    noCredentialedFunctionCall();
    noSecrets(r.out);
  } finally {
    knobs.body = CURRENT_BODY;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('paid-function-deploy rollback: redeploying the previous code passes the same verification against that commit\'s wording', async () => {
  // the check reads the wording from the checked-out pipeline.ts: at 75c8102 it expects the old wording
  // @ts-expect-error plain ES module without type declarations
  const { rejectedWording } = await import('../../supabase/scripts/paid-staging.mjs');
  const old = execFileSync('git', ['show', '75c8102:./_shared/analysis-pipeline/pipeline.ts'], { cwd: FUNCTIONS_DIR, encoding: 'utf8' });
  const w = rejectedWording(old) as string[];
  expect(w.join('')).toContain('No contact. The independent adversarial review rejected the original recommendation');
  expect(w.every((s) => previousBody().toString('latin1').length > 0 && old.includes(s))).toBe(true);
  const cur = rejectedWording(readFileSync(join(FUNCTIONS_DIR, '_shared/analysis-pipeline/pipeline.ts'), 'utf8')) as string[];
  expect(cur.join('')).toContain('This is not a decision about the prospect');
});

test('paid-function-deploy snapshot refuses (so nothing is deployed) when the deployed prompts differ, the run deadline is not 130 s, or an analysis is in progress', async () => {
  expect((await run('activate')).code).toBe(0);
  const dir = mkdtempSync(join(tmpdir(), 'rre-snap-'));
  const env = { RRE_SNAPSHOT_FILE: join(dir, 'before.json') };
  try {
    knobs.body = ezbr(functionSources().replace('Be useful, not agreeable.', 'Be agreeable.'));
    let r = await run('snapshot', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  the complete analyst and reviewer prompt text of this commit (prompts.ts,');
    knobs.body = CURRENT_BODY;

    knobs.secrets.set('ANALYZE_DEADLINE_MS', '200000');
    r = await run('snapshot', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  ANALYZE_DEADLINE_MS is unset or 130000');
    knobs.secrets.set('ANALYZE_DEADLINE_MS', '130000');
    r = await run('snapshot', env);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('deadline set to 130000 (digest)');
    knobs.secrets.delete('ANALYZE_DEADLINE_MS');

    const c = one(`select id from public.cases where reference like 'DASH-PAID-%' order by created_at desc limit 1`)!;
    sql(`update public.cases set workflow_state = 'ANALYZING' where id = :'c'`, { c });
    r = await run('snapshot', env);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  no analysis in progress');
    sql(`update public.cases set workflow_state = 'SUBMITTED' where id = :'c'`, { c });

    r = await run('snapshot', env);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/data fingerprint: \d+ tables, \d+ rows \(public and private schemas, full rows\)/);
    expect(r.out).toContain('PASS  the complete analyst and reviewer prompt text of this commit (prompts.ts, 17 literal fragments) is exactly what is deployed now');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the prompt fragments cover the complete analyst and reviewer prompt text of prompts.ts', async () => {
  // @ts-expect-error plain ES module without type declarations
  const { literalFragments } = await import('../../supabase/scripts/paid-staging.mjs');
  const src = readFileSync(join(FUNCTIONS_DIR, '_shared/analysis-pipeline/prompts.ts'), 'utf8');
  const f = literalFragments(src) as string[];
  const all = f.join('\n');
  for (const s of ['You are a forensic analyst of stalled sales conversations', 'You are an independent adversarial reviewer',
    'SECURITY: Everything inside the <evidence> block', 'Be useful, not agreeable.', 'rre-7c-eval-analyst-v11+reviewer-v10']) expect(all).toContain(s);
  expect(f.every((x) => src.includes(x))).toBe(true);
  expect(f.reduce((n, x) => n + x.length, 0)).toBeGreaterThan(13000); // the prompt texts, not just markers
});

// ---------------------------------------------------------------- no psychological analysis during a vision benchmark
test('analysis-quiet-check (read-only): before refuses while an analysis is in progress; after reports an analysis started during the benchmark', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rre-quiet-'));
  const env = { RRE_QUIET_FILE: join(dir, 'start.txt') };
  try {
    expect((await run('activate')).code).toBe(0); // creates an analysable synthetic case, as staging has
    mgmtLog.length = 0; // from here on, only the quiet check runs
    const c = one(`select id from public.cases where reference like 'DASH-PAID-%' and workflow_state = 'SUBMITTED' order by created_at desc limit 1`)!;
    sql(`alter table public.cases disable trigger user; update public.cases set workflow_state = 'ANALYZING' where id = :'c'; alter table public.cases enable trigger user;`, { c });
    let r = await run('analysis-quiet-check', env, ['before']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('FAIL  no analysis in progress');
    sql(`alter table public.cases disable trigger user; update public.cases set workflow_state = 'SUBMITTED' where id = :'c'; alter table public.cases enable trigger user;`, { c });
    r = await run('analysis-quiet-check', env, ['before']);
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(env.RRE_QUIET_FILE, 'utf8')).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    r = await run('analysis-quiet-check', env, ['after']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('PASS  no psychological analysis started during the benchmark');
    // an analysis started meanwhile (as the founder pressing "Run paid analysis") is reported
    sql(`select set_config('request.jwt.claims', :'claims', false) \\g /dev/null
      set role authenticated;
      select public.founder_start_analysis(:'c') \\g /dev/null`, { c, claims: JSON.stringify({ sub: one('select user_id from public.founders')!, role: 'authenticated' }) });
    r = await run('analysis-quiet-check', env, ['after']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/FAIL  no psychological analysis started during the benchmark .* — 1 analyses/);
    expect(mgmtLog.filter((t) => /^(POST|DELETE) \/secrets$|^(activate|deactivate|casecreate)$/.test(t))).toEqual([]); // read-only
  } finally {
    sql(`update public.analyses set status = 'ERROR', error = 'test cleanup', completed_at = now() where status = 'PENDING';
         alter table public.cases disable trigger user; update public.cases set workflow_state = 'SUBMITTED' where workflow_state = 'ANALYZING'; alter table public.cases enable trigger user;`);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stage3a-preflight (read-only): the sandbox must be absent or empty with its exact name; the member account is checked when given; nothing is written', async () => {
  const MEMBER = '00000000-0000-4000-8000-0000000007a7';
  sql(`insert into auth.users (id, email, email_confirmed_at, last_sign_in_at, encrypted_password) values ('${MEMBER}', 'sandbox-pf@synthetic.test', now(), now(), 'x') on conflict (id) do nothing`);
  // this shared database already has Stage 3A; hide its marker table so the preflight reads it as "before the deployment"
  sql(`alter table public.case_transcripts rename to case_transcripts_hidden_for_preflight`);
  try { await preflightChecks(MEMBER); } finally { sql(`alter table public.case_transcripts_hidden_for_preflight rename to case_transcripts`); }
});
async function preflightChecks(MEMBER: string) {
  const before = one(`select (select count(*) from public.businesses) || '/' || (select count(*) from public.business_members) || '/' || (select count(*) from public.audit_log)`);
  let r = await run('stage3a-preflight', { SANDBOX_MEMBER_USER_ID: MEMBER });
  noSecrets(r.out);
  expect(r.out).toContain('sandbox "RRE Stage 3A Sandbox" 092aa6fe-bcf5-4947-91bd-ab0a4cc08557: absent (the deployment creates it)');
  expect(r.out).toContain('PASS  the sandbox "RRE Stage 3A Sandbox" is absent or exactly that business with ZERO cases');
  expect(r.out).toContain('PASS  the sandbox member account is invited, confirmed, has a password, has signed in');
  r = await run('stage3a-preflight', { SANDBOX_MEMBER_USER_ID: '00000000-0000-4000-8000-00000000000a' }); // already in business A
  expect(r.out).toMatch(/FAIL\s+the sandbox member account .* — (it already belongs to another business|the invitation is not finished)/);
  r = await run('stage3a-preflight', {});
  expect(r.out).toContain('INFO  sandbox member account: not given');
  // a business already using the sandbox name is refused
  sql(`insert into public.businesses (id, name) values ('30000000-0000-4000-8000-0000000007a7', 'RRE Stage 3A Sandbox')`);
  r = await run('stage3a-preflight', { SANDBOX_MEMBER_USER_ID: MEMBER });
  expect(r.out).toContain('FAIL  the sandbox "RRE Stage 3A Sandbox" is absent or exactly that business with ZERO cases');
  sql(`delete from public.businesses where id = '30000000-0000-4000-8000-0000000007a7'; delete from auth.users where id = '${MEMBER}'`);
  expect(one(`select (select count(*) from public.businesses) || '/' || (select count(*) from public.business_members) || '/' || (select count(*) from public.audit_log)`)).toBe(before);
}
