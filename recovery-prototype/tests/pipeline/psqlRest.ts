// Stage 3C — test-only stand-in for PostgREST over the LOCAL test database, for the analysis worker's service-role
// calls. A request carrying the service key runs as `service_role` with service-role claims (exactly what PostgREST does
// for the secret key); anything else is refused. RPC arguments are passed as psql variables (never spliced into SQL);
// table reads support only the evidence queries the worker makes. Errors are mapped like PostgREST ("CODE: …").

import { one, sql } from './psqlDb';
import { DbError } from '../../supabase/functions/_shared/analysis-pipeline/index.ts';

export const LOCAL_URL = 'http://127.0.0.1:54321';
export const SERVICE_KEY = 'sb_secret_StagedWorkerTestKey_0001';
export const PUBLISHABLE_KEY = 'sb_publishable_StagedWorkerTestKey_01';

const SERVICE = { role: 'service_role' as const };
const ok = (body: unknown, status = 200) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (e: unknown) => {
  const code = e instanceof DbError ? e.code : 'SQL_ERROR';
  const message = e instanceof DbError ? e.message : String(e);
  return ok({ message: /^[A-Z_]+:/.test(message) ? message : `${code}: ${message}` }, code === 'PERMISSION_DENIED' ? 403 : 400);
};

/** Counts calls per RPC (tests assert, e.g., that no second dispatch was even attempted). */
export const rpcLog: string[] = [];

export async function psqlFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const headers = new Headers(init?.headers);
  if (url.origin !== LOCAL_URL) return ok({ message: 'unexpected host' }, 502);
  if (headers.get('apikey') !== SERVICE_KEY) return ok({ message: 'permission denied' }, 401);
  try {
    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(url.pathname);
    if (rpc && init?.method === 'POST') {
      const fn = rpc[1];
      rpcLog.push(fn);
      const args = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      const vars: Record<string, string> = {};
      const named = Object.entries(args).map(([k, v], i) => {
        if (v === null || v === undefined) return `${k} => null`;
        vars[`a${i}`] = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `${k} => :'a${i}'`;
      });
      // ::text works for every return type (void prints nothing); mapped back to JSON as PostgREST would answer
      const out = one(`select public.${fn}(${named.join(', ')})::text`, vars, SERVICE);
      if (out === null || out === '') return ok(null);
      if (out === 't' || out === 'f') return ok(out === 't');
      try { JSON.parse(out); return new Response(out, { status: 200, headers: { 'content-type': 'application/json' } }); } catch { return ok(out); }
    }
    const table = /^\/rest\/v1\/([a-z_]+)$/.exec(url.pathname);
    if (table && (init?.method ?? 'GET') === 'GET') {
      const q = url.searchParams;
      const eq = (k: string) => (q.get(k) ?? '').replace(/^eq\./, '');
      let rows: string | null = null;
      if (table[1] === 'analyses') {
        rows = one(`select coalesce(json_agg(json_build_object('id', id, 'case_id', case_id, 'business_id', business_id, 'status', status, 'evidence_version', evidence_version,
          'evidence_manifest', evidence_manifest, 'error', error)), '[]') from public.analyses where id = :'id'`, { id: eq('id') }, SERVICE);
      } else if (table[1] === 'businesses') {
        rows = one(`select coalesce(json_agg(json_build_object('time_zone', time_zone)), '[]') from public.businesses where id = :'id'`, { id: eq('id') }, SERVICE);
      } else if (table[1] === 'contact_restrictions') {
        rows = one(`select coalesce(json_agg(json_build_object('id', id)), '[]') from public.contact_restrictions where case_id = :'c' and status = 'ACTIVE'`,
          { c: eq('case_id') }, SERVICE);
      } else if (table[1] === 'case_messages') {
        const ids = (q.get('id') ?? '').replace(/^in\.\(|\)$/g, '');
        rows = one(`select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'body', body)), '[]') from public.case_messages
          where case_id = :'c' and id::text = any (string_to_array(:'ids', ','))`, { c: eq('case_id'), ids }, SERVICE);
      } else if (table[1] === 'case_screenshots') {
        rows = '[]';
      }
      if (rows !== null) return new Response(rows, { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return ok({ message: 'not emulated' }, 404);
  } catch (e) {
    return fail(e);
  }
}

/** Installs a recording stand-in for pg_net (the real extension is not available locally) and points the kick at it. */
export function installNetStub() {
  sql(`do $$ begin
         if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
           create schema if not exists net;
           create table net.calls (id bigserial primary key, url text, body jsonb, headers jsonb, at timestamptz default clock_timestamp());
           create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
           returns bigint language sql as 'insert into net.calls (url, body, headers) values (url, body, headers) returning id';
         end if;
       end $$;
       update private.analysis_worker_config set worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker', kick_enabled = true where id;`);
}

/** The newest kick the database sent (what pg_net would POST), or null. */
export function lastKick(): { id: number; token: string; reason: string } | null {
  const r = one(`select json_build_object('id', id, 'token', headers ->> 'x-rre-worker-token', 'reason', body ->> 'reason') from net.calls order by id desc limit 1`);
  return r ? JSON.parse(r) : null;
}
