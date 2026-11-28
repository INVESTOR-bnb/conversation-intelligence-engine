// The read-only sign-in probe (supabase/scripts/auth-probe.mjs) against a fake site and a fake Supabase auth
// service: it must pass a healthy setup and name the exact failing layer otherwise. Nothing reaches the internet.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../supabase/scripts/auth-probe.mjs', import.meta.url));
const PRELOAD = pathToFileURL(fileURLToPath(new URL('../pipeline/fixtures/route-to-local.mjs', import.meta.url))).href;
const SB = 'https://aqwdwswpmbnzmkvyuqil.supabase.co';
const SITE = 'https://revenue-recovery-v0.pages.dev';
const KEY = 'sb_publishable_TESTONLYabcdefghij123';
const state = { csp: `default-src 'self'; connect-src 'self' ${SB};`, health: 200, cors: true, signIn: 400 };
let site: Server; let sb: Server; let SITE_URL = ''; let SB_URL = '';

test.beforeAll(async () => {
  site = createServer((req, res) => {
    if (req.url === '/app/') { res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': state.csp }); return res.end('<script type="module" src="/assets/index-x.js"></script>'); }
    if (req.url === '/assets/index-x.js') { res.writeHead(200); return res.end(`const u="${SB}",k="${KEY}";`); }
    res.writeHead(404); res.end();
  });
  sb = createServer((req, res) => {
    const cors = state.cors ? { 'access-control-allow-origin': SITE } : {};
    if (req.url === '/auth/v1/health') { res.writeHead(state.health, { 'content-type': 'application/json' }); return res.end('{"name":"GoTrue"}'); }
    if (req.url?.startsWith('/auth/v1/token') && req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (req.url?.startsWith('/auth/v1/token') && req.method === 'POST') {
      res.writeHead(state.signIn, { 'content-type': 'application/json', ...cors });
      return res.end(state.signIn === 400 ? '{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}' : '{"message":"paused"}');
    }
    res.writeHead(404); res.end();
  });
  SITE_URL = await new Promise((r) => site.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(site.address() as { port: number }).port}`)));
  SB_URL = await new Promise((r) => sb.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(sb.address() as { port: number }).port}`)));
});
test.afterAll(async () => { for (const s of [site, sb]) await new Promise((r) => s.close(r)); });

function run(): Promise<{ code: number | null; out: string }> {
  const child = spawn(process.execPath, ['--import', PRELOAD, SCRIPT], { env: { PATH: process.env.PATH ?? '', ROUTE_PAGES: SITE_URL, ROUTE_SUPABASE: SB_URL }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  return new Promise((r) => child.on('exit', (code) => r({ code, out })));
}

test('healthy: site, CSP, health, CORS preflight and an invalid_credentials answer all pass; the key is never printed whole', async () => {
  const r = await run();
  expect(r.code, r.out).toBe(0);
  expect(r.out).toContain('RESULT: AUTH PROBE PASSED (6/6)');
  expect(r.out).not.toContain(KEY);
});

test('each failing layer is named: CSP, a server error (paused/failing project), missing CORS', async () => {
  state.csp = "default-src 'self'; connect-src 'self';";
  expect((await run()).out).toContain('FAIL  the site CSP allows that project');
  state.csp = `default-src 'self'; connect-src 'self' ${SB};`;
  state.health = 503; state.signIn = 503;
  const down = await run();
  expect(down.out).toContain('FAIL  auth service reachable (DNS, TLS) and healthy — HTTP 503');
  expect(down.out).toContain('HTTP 503; code (none)');
  state.health = 200; state.signIn = 400; state.cors = false;
  const nocors = await run();
  expect(nocors.code).toBe(1);
  expect(nocors.out).toContain('FAIL  CORS preflight for sign-in accepted for the site origin — HTTP 204; allow-origin (none)');
  state.cors = true;
});
