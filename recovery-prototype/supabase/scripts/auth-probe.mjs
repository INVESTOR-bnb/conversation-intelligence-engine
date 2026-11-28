#!/usr/bin/env node
// Read-only sign-in connectivity probe for the live prototype, run from a GitHub runner (open internet).
// Uses only public information: the live site, its response headers and the PUBLIC publishable key that is
// compiled into the site's JavaScript. No secret, no real account, nothing written.
//
//   1. the live site loads and its Content-Security-Policy allows the Supabase project it is built for;
//   2. the Supabase auth service answers (DNS, TLS, health);
//   3. the browser's CORS preflight for sign-in is accepted for the site's origin;
//   4. a sign-in with a non-existent synthetic address is answered "invalid_credentials" (HTTP 400) with CORS headers:
//      exactly what a browser needs to show "Email or password is incorrect" instead of a network error.
// Prints PASS/FAIL lines; exit 1 if any check fails. Never prints the key (only its prefix and length).

export const SITE = 'https://revenue-recovery-v0.pages.dev';
export const PROBE_EMAIL = 'rre-auth-probe@example.invalid'; // reserved TLD: can never be a real account
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };

async function get(url, init = {}) {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000), ...init });
    return { status: res.status, headers: res.headers, text: await res.text() };
  } catch (e) {
    return { status: 0, error: `${e?.name ?? 'Error'}: ${String(e?.cause?.code ?? e?.message ?? '').slice(0, 80)}` };
  }
}

export async function probe() {
  const page = await get(`${SITE}/app/`);
  check('live site /app/ loads', page.status === 200, page.status ? `HTTP ${page.status}` : page.error);
  const csp = page.headers?.get('content-security-policy') ?? '';
  const scripts = [...(page.text ?? '').matchAll(/<script[^>]+src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  let js = '';
  for (const s of scripts) js += (await get(`${SITE}${s}`)).text ?? '';
  const url = (js.match(/https:\/\/[a-z]{20}\.supabase\.co/) ?? [])[0] ?? '';
  const key = (js.match(/sb_publishable_[A-Za-z0-9_-]{10,}/) ?? [])[0] ?? '';
  check('the site bundle names a Supabase project and a publishable key', !!url && !!key,
    url ? `${url}; key ${key.slice(0, 18)}… (${key.length} chars)` : 'not found');
  if (!url || !key) return finish();
  check('the site CSP allows that project for connections (connect-src)', new RegExp(`connect-src[^;]*${url.replace(/\./g, '\\.')}`).test(csp),
    csp ? csp.slice(0, 160) : 'no CSP header');

  const health = await get(`${url}/auth/v1/health`, { headers: { apikey: key } });
  check('auth service reachable (DNS, TLS) and healthy', health.status === 200,
    health.status ? `HTTP ${health.status} ${String(health.text).slice(0, 120)}` : health.error);

  const tokenUrl = `${url}/auth/v1/token?grant_type=password`;
  const pre = await get(tokenUrl, { method: 'OPTIONS', headers: { origin: SITE, 'access-control-request-method': 'POST',
    'access-control-request-headers': 'apikey,authorization,content-type,x-client-info,x-supabase-api-version' } });
  const acao = pre.headers?.get('access-control-allow-origin');
  check('CORS preflight for sign-in accepted for the site origin', pre.status >= 200 && pre.status < 300 && (acao === SITE || acao === '*'),
    pre.status ? `HTTP ${pre.status}; allow-origin ${acao ?? '(none)'}` : pre.error);

  const signIn = await get(tokenUrl, { method: 'POST', headers: { origin: SITE, apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ email: PROBE_EMAIL, password: `probe-${Date.now()}` }) });
  let code = '';
  try { const j = JSON.parse(signIn.text ?? ''); code = j.error_code ?? j.code ?? j.error ?? ''; } catch { /* not JSON */ }
  const acao2 = signIn.headers?.get('access-control-allow-origin');
  check('a sign-in with a non-existent synthetic address is refused as invalid_credentials (HTTP 400), with CORS headers',
    signIn.status === 400 && /invalid_credentials|invalid_grant/.test(String(code)) && (acao2 === SITE || acao2 === '*'),
    signIn.status ? `HTTP ${signIn.status}; code ${code || '(none)'}; allow-origin ${acao2 ?? '(none)'}` : signIn.error);
  return finish();
}

function finish() {
  const ok = results.length > 0 && results.every(Boolean);
  console.log(`RESULT: AUTH PROBE ${ok ? 'PASSED' : 'FAILED'} (${results.filter(Boolean).length}/${results.length})`);
  return ok;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = (await probe()) ? 0 : 1;
