// Stage 2A-5d-4b — a local stand-in for the parts of Supabase's HTTP API the
// analyze-case function uses: Auth (/auth/v1/user), PostgREST (the exact table
// reads and the RPCs it calls) and Storage (authenticated object download). Every
// database operation runs in the REAL local database as the caller's role with
// the caller's claims (tests/pipeline/psqlDb.ts), so RLS, grants and the
// analysis contract decide, as on Supabase. Synthetic data only; 127.0.0.1 only.
//
// Credentials: test-issued JWT-shaped tokens (one per synthetic user), a
// publishable key, a new-style secret key (the gateway is simulated as minting
// {"role": "service_role"} claims — or not, to rehearse the unverified case) and a
// legacy service_role JWT. Every request is recorded with the credential it used.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { sql, type As } from './psqlDb';

export const PUBLISHABLE = 'sb_publishable_TESTONLY_local_fake_key_1234';
export const SECRET = 'sb_secret_TESTONLY_local_fake_key_5678';
export const LEGACY_SERVICE = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.TESTONLYsignature000';

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TABLES = ['contact_restrictions', 'analyses', 'case_messages', 'case_screenshots', 'cases', 'audit_log', 'client_recommendations', 'outcomes', 'businesses'];
const RPCS: Record<string, 'uuid' | 'jsonb' | 'void' | 'table'> = {
  founder_start_analysis: 'uuid', founder_abandon_analysis: 'void', internal_complete_analysis: 'void', whoami: 'jsonb',
  internal_reserve_ai_spend: 'jsonb', internal_ai_reservation_terms: 'jsonb', internal_ai_dispatch: 'jsonb', internal_ai_report_usage: 'void',
  client_create_case: 'uuid', client_submit_case: 'void', client_get_case: 'jsonb', founder_ai_spend_summary: 'jsonb',
  // Stage 3A
  internal_acquire_provider_owner: 'jsonb', internal_release_provider_owner: 'void', internal_schedule_provider_request: 'jsonb',
  internal_claim_extraction_image: 'jsonb', internal_reserve_extraction_image: 'jsonb', internal_record_extraction_image: 'jsonb',
  internal_extraction_results: 'jsonb', internal_save_extraction_transcript: 'jsonb', client_authorize_screenshot_view: 'jsonb',
  client_transcript_state: 'jsonb', client_save_transcript_version: 'jsonb', client_confirm_transcript: 'jsonb', founder_request_extraction: 'jsonb',
  internal_analysis_evidence_current: 'jsonb', internal_mark_extraction_dispatched: 'jsonb', internal_release_extraction_image: 'jsonb',
  client_request_transcript_reorder: 'jsonb', internal_save_reordered_transcript: 'jsonb',
  founder_extraction_spend_summary: 'jsonb', client_list_cases: 'table',
  internal_job_estimate_targets: 'jsonb', internal_record_preflight_estimate: 'jsonb', internal_check_job_budget: 'jsonb',
};

export interface RequestRecord { method: string; path: string; cred: string; query?: string }

export class FakeSupabase {
  server!: Server;
  url = '';
  tokens = new Map<string, string>();
  storage = new Map<string, Uint8Array>();
  requests: RequestRecord[] = [];
  /** What the simulated gateway puts in the claims for a secret-key request (null: no role claim). */
  secretKeyClaims: Record<string, unknown> | null = { role: 'service_role' };
  authDown = false;
  failRpc = new Set<string>();
  /** Called with each request path before it is served (to change state mid-run). */
  beforeHandle: ((path: string) => void) | null = null;
  /** Delay (ms) before serving storage downloads (to hold an analysis PENDING). */
  storageDelayMs = 0;
  /** Stage 3A: delay (ms) before serving one request path (to hold an analysis PENDING without screenshots). */
  pathDelay: { path: string; ms: number } | null = null;
  /** Stage 3A: signed URLs issued (token → object, expiry) and a clock tests can move forward. */
  signed = new Map<string, { name: string; exp: number }>();
  signRequests: { name: string; expiresIn: number }[] = [];
  clock: () => number = () => Date.now();
  /** Password sign-in (Stage 2A-5d-4d live-check tests): email -> synthetic password. */
  passwords = new Map<string, string>();
  /** A shared, ordered log of requests across the local test servers (optional). */
  sequence: string[] | null = null;
  /** Edge Functions served by real handlers (POST /functions/v1/<name>), for end-to-end checks. */
  functions: Record<string, (r: Request) => Promise<Response>> = {};

  async start() {
    this.server = createServer((req, res) => { this.handle(req, res).catch(() => this.send(res, 500, { message: 'fake server error' })); });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    const addr = this.server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    this.url = `http://127.0.0.1:${addr.port}`;
  }
  async stop() { await new Promise<void>((r) => this.server.close(() => r())); }

  /** A JWT-shaped token for a synthetic user (validated only by this fake Auth). */
  tokenFor(userId: string): string {
    const t = `${b64({ alg: 'ES256', typ: 'JWT' })}.${b64({ sub: userId, role: 'authenticated', iat: 1 })}.${randomBytes(24).toString('base64url')}`;
    this.tokens.set(t, userId);
    return t;
  }

  private send(res: ServerResponse, status: number, body: unknown, raw?: Uint8Array) {
    if (raw) { res.writeHead(status, { 'content-type': 'image/png', 'content-length': String(raw.length) }); res.end(raw); return; }
    if (status === 204) { res.writeHead(204); res.end(); return; }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  /** The caller, as the gateway would resolve it. */
  private caller(req: IncomingMessage): { as: As; cred: string } | null {
    const apikey = req.headers.apikey;
    const auth = req.headers.authorization;
    const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (apikey === PUBLISHABLE) {
      if (bearer === null || bearer === PUBLISHABLE) return { as: { role: 'anon' }, cred: 'anon' };
      const sub = this.tokens.get(bearer);
      return sub ? { as: { role: 'authenticated', sub }, cred: `user:${sub}` } : null;
    }
    if (apikey === SECRET && bearer === null) {
      return { as: { role: 'service_role', claims: this.secretKeyClaims ?? {} }, cred: 'service:secret' };
    }
    if (apikey === LEGACY_SERVICE && bearer === LEGACY_SERVICE) return { as: { role: 'service_role' }, cred: 'service:legacy' };
    return null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const u = new URL(req.url ?? '/', 'http://x');
    const who = this.caller(req);
    this.requests.push({ method: req.method ?? '', path: u.pathname, cred: who?.cred ?? 'invalid', query: u.search });
    this.sequence?.push(`supabase ${req.method} ${u.pathname}${u.search}`);
    this.beforeHandle?.(u.pathname);
    if (this.pathDelay && this.pathDelay.path === u.pathname) { const ms = this.pathDelay.ms; await new Promise((r) => setTimeout(r, ms)); }
    // Stage 3A: a signed URL needs no API key — only its unexpired token
    const signedGet = /^\/storage\/v1\/object\/sign\/case-screenshots\/(.+)$/.exec(u.pathname);
    if (signedGet && req.method === 'GET') {
      const t = this.signed.get(u.searchParams.get('token') ?? '');
      const name = signedGet[1].split('/').map(decodeURIComponent).join('/');
      if (!t || t.name !== name || this.clock() > t.exp) return this.send(res, 400, { statusCode: '400', error: 'InvalidJWT', message: 'jwt expired' });
      return this.send(res, 200, null, this.storage.get(name));
    }
    if (!who) return this.send(res, 401, { message: 'Invalid API key or JWT' });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');

    const fnName = /^\/functions\/v1\/([a-z-]+)$/.exec(u.pathname)?.[1];
    if (fnName && req.method === 'POST') {
      const h = this.functions[fnName];
      if (!h) return this.send(res, 404, { message: 'function not found' });
      const r = await h(new Request(`http://fn/${fnName}`, { method: 'POST', body, headers: { 'content-type': 'application/json',
        ...(typeof req.headers.authorization === 'string' ? { authorization: req.headers.authorization } : {}) } }));
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(await r.text()); return;
    }

    if (req.method === 'POST' && u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'password') {
      const { email, password } = JSON.parse(body || '{}') as { email?: string; password?: string };
      const id = typeof email === 'string' ? sql(`select id from auth.users where email = :'e'`, { e: email })[0] : undefined;
      if (!id || !email || this.passwords.get(email) !== password) return this.send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
      const now = Math.floor(Date.now() / 1000);
      return this.send(res, 200, { access_token: this.tokenFor(id), token_type: 'bearer', expires_in: 3600, expires_at: now + 3600,
        refresh_token: randomBytes(16).toString('hex'), user: { id, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } });
    }
    if (req.method === 'POST' && u.pathname === '/auth/v1/logout') return this.send(res, 204, null);
    if (req.headers['accept-profile'] && req.headers['accept-profile'] !== 'public') {
      return this.send(res, 406, { code: 'PGRST106', message: 'The schema must be one of the following: public, graphql_public' });
    }
    if (req.method === 'GET' && u.pathname === '/auth/v1/user') {
      if (this.authDown) return this.send(res, 500, { message: 'auth down' });
      if (who.as?.role !== 'authenticated') return this.send(res, 401, { message: 'invalid JWT' });
      return this.send(res, 200, { id: who.as.sub, aud: 'authenticated', role: 'authenticated' });
    }

    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(u.pathname);
    if (req.method === 'POST' && rpc) {
      const fn = rpc[1];
      if (!(fn in RPCS)) return this.send(res, 404, { message: 'function not found' });
      if (this.failRpc.has(fn)) return this.send(res, 503, { message: 'unavailable' });
      const args = JSON.parse(body || '{}') as Record<string, unknown>;
      const vars: Record<string, string> = {};
      const parts = Object.entries(args).map(([k, v], i) => {
        if (!/^p_[a-z0-9_]+$/.test(k)) throw new Error('bad arg');
        if (v === null) return `${k} => null`;
        // PostgREST turns a JSON array of plain values into a PostgreSQL array for array parameters (integer[] etc.)
        // (only a NON-EMPTY array of numbers: an empty JSON array must stay '[]', or a jsonb parameter would read '{}')
        const pgArray = Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number') ? `{${v.join(',')}}` : null;
        vars[`v${i}`] = pgArray ?? (typeof v === 'string' ? v : JSON.stringify(v));
        return `${k} => :'v${i}'`;
      });
      try {
        if (RPCS[fn] === 'table') {
          const rows = sql(`select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.${fn}(${parts.join(', ')}) t`, vars, who.as);
          return this.send(res, 200, JSON.parse(rows.join('\n')));
        }
        const out = sql(`select public.${fn}(${parts.join(', ')})`, vars, who.as);
        if (RPCS[fn] === 'void') return this.send(res, 204, null);
        if (RPCS[fn] === 'uuid') return this.send(res, 200, out[0]);
        return this.send(res, 200, JSON.parse(out.join('\n')));
      } catch (e) {
        const message = (e as Error).message;
        return this.send(res, /permission denied/i.test(message) ? 403 : 400, { code: 'P0001', message });
      }
    }

    const table = /^\/rest\/v1\/([a-z_]+)$/.exec(u.pathname);
    if (req.method === 'GET' && table && TABLES.includes(table[1])) {
      let cols = u.searchParams.get('select') ?? '*';
      // one embedded parent the founder case page uses: businesses(name,currency) through business_id
      const emb = /,businesses\(([a-z_]+(?:,[a-z_]+)*)\)$/.exec(cols);
      if (emb) cols = cols.slice(0, emb.index);
      if (!/^[a-z_]+(,[a-z_]+)*$/.test(cols)) return this.send(res, 400, { message: 'bad select' });
      if (emb) cols = `${cols.split(',').map((c) => `t0.${c}`).join(', ')}, (select to_jsonb(x) from (select ${emb[1]} from public.businesses b where b.id = t0.business_id) x) as businesses`;
      const where: string[] = [];
      const vars: Record<string, string> = {};
      let limit = '';
      let order = '';
      let i = 0;
      for (const [k, v] of u.searchParams) {
        if (k === 'select') continue;
        if (k === 'limit') { limit = ` limit ${Number(v) | 0}`; continue; }
        if (k === 'order') {
          const o = /^([a-z_]+)\.(asc|desc)$/.exec(v);
          if (!o) return this.send(res, 400, { message: 'bad order' });
          order = ` order by ${o[1]} ${o[2]}`; continue;
        }
        if (!/^[a-z_]+$/.test(k)) return this.send(res, 400, { message: 'bad column' });
        if (v === 'is.null') { where.push(`${k} is null`); continue; }
        const eq = /^eq\.(.*)$/.exec(v);
        const neq = /^neq\.(.*)$/.exec(v);
        const inn = /^in\.\((.*)\)$/.exec(v);
        if (eq) { vars[`f${i}`] = eq[1]; where.push(`${k}::text = :'f${i}'`); i++; continue; }
        if (neq) { vars[`f${i}`] = neq[1]; where.push(`${k}::text <> :'f${i}'`); i++; continue; }
        if (inn) { vars[`f${i}`] = inn[1]; where.push(`${k}::text = any (string_to_array(:'f${i}', ','))`); i++; continue; }
        return this.send(res, 400, { message: 'bad filter' });
      }
      try {
        const out = sql(`select coalesce(jsonb_agg(to_jsonb(t)), '[]') from (select ${cols} from public.${table[1]}${emb ? ' t0' : ''}${where.length ? ` where ${where.map((w) => (emb ? `t0.${w}` : w)).join(' and ')}` : ''}${order}${limit}) t`, vars, who.as);
        const rows = JSON.parse(out.join('\n') || '[]') as unknown[];
        if (String(req.headers.accept ?? '').includes('vnd.pgrst.object')) { // .single() / .maybeSingle()
          if (rows.length === 1) return this.send(res, 200, rows[0]);
          return this.send(res, 406, { code: 'PGRST116', details: `The result contains ${rows.length} rows`, hint: null, message: 'JSON object requested, multiple (or no) rows returned' });
        }
        return this.send(res, 200, rows);
      } catch (e) {
        return this.send(res, /permission denied/i.test((e as Error).message) ? 401 : 400, { message: (e as Error).message });
      }
    }

    // Stage 3A: signed URLs (service role signs; anyone holding the URL may read until it expires)
    const sign = /^\/storage\/v1\/object\/sign\/case-screenshots\/(.+)$/.exec(u.pathname);
    if (sign && req.method === 'POST') {
      if (who.as?.role !== 'service_role') return this.send(res, 400, { statusCode: '403', error: 'Unauthorized' });
      const name = sign[1].split('/').map(decodeURIComponent).join('/');
      const expiresIn = Number((JSON.parse(body || '{}') as { expiresIn?: unknown }).expiresIn);
      if (!this.storage.has(name) || !(expiresIn > 0)) return this.send(res, 400, { statusCode: '404', error: 'not_found' });
      const token = randomBytes(16).toString('hex');
      this.signed.set(token, { name, exp: this.clock() + expiresIn * 1000 });
      this.signRequests.push({ name, expiresIn });
      return this.send(res, 200, { signedURL: `/object/sign/case-screenshots/${sign[1]}?token=${token}` });
    }
    const obj = /^\/storage\/v1\/object\/authenticated\/case-screenshots\/(.+)$/.exec(u.pathname);
    if (req.method === 'GET' && obj) {
      if (this.storageDelayMs) await new Promise((r) => setTimeout(r, this.storageDelayMs));
      if (who.as?.role !== 'authenticated') return this.send(res, 400, { statusCode: '403', error: 'Unauthorized' });
      const name = obj[1].split('/').map(decodeURIComponent).join('/');
      // Storage authorises a download with the caller's SELECT policy on storage.objects.
      const visible = sql(`select count(*) from storage.objects where bucket_id = 'case-screenshots' and name = :'n'`, { n: name }, who.as)[0];
      const bytes = this.storage.get(name);
      if (visible !== '1' || !bytes) return this.send(res, 400, { statusCode: '404', error: 'not_found' });
      return this.send(res, 200, null, bytes);
    }
    return this.send(res, 404, { message: 'not found' });
  }
}
