// The staging access token is now READ-ONLY (founder decision after run 69). Model of it, from the staging evidence of
// run 70: it reads every table (RLS bypassed for reading) inside read-only transactions, and it cannot execute private
// functions (private.ai_committed_usd() was refused) nor write. Every read the paid-staging script makes for the
// preflight, diagnosis and quiet checks must work under that model; every write must not.
import { expect, test } from '@playwright/test';
import { one, sql } from './psqlDb';
// @ts-expect-error plain ES module without type declarations
import * as ps from '../../supabase/scripts/paid-staging.mjs';

const ROLE = 'rre_readonly_probe';
const asReadOnly = (q: string) => sql(`begin transaction read only; set local role ${ROLE}; select (${q}) is not null; rollback;`);

test.beforeAll(() => {
  sql(`select tests.seed() where not exists (select 1 from public.founders);
       do $$ begin
         if not exists (select 1 from pg_roles where rolname = '${ROLE}') then
           create role ${ROLE} nologin bypassrls; grant pg_read_all_data to ${ROLE};
         end if;
       end $$;`);
});

test('every read of the preflight, diagnosis and quiet checks works with a read-only token (tables only, no private function)', () => {
  const reads: Record<string, string> = {
    SCHEMA_SQL: ps.SCHEMA_SQL, STATE_SQL: ps.STATE_SQL, IN_FLIGHT_SQL: ps.IN_FLIGHT_SQL, ANALYSES_SINCE_SQL: ps.ANALYSES_SINCE_SQL('2026-11-30T00:00:00Z'),
    DIAGNOSE_SQL: ps.DIAGNOSE_SQL, HISTORY_SQL: ps.HISTORY_SQL, STAGE3A_PREFLIGHT_SQL: ps.STAGE3A_PREFLIGHT_SQL,
    BUSINESS_INVENTORY_SQL: ps.BUSINESS_INVENTORY_SQL('10000000-0000-4000-8000-00000000000a'),
    SANDBOX_BUSINESS_SQL: ps.SANDBOX_BUSINESS_SQL('092aa6fe-bcf5-4947-91bd-ab0a4cc08557', 'RRE Stage 3A Sandbox'),
  };
  for (const [name, q] of Object.entries(reads)) expect(() => asReadOnly(q), name).not.toThrow();
  expect(ps.STAGE3A_PREFLIGHT_READS).toEqual([ps.IN_FLIGHT_SQL, ps.STATE_SQL, ps.STAGE3A_PREFLIGHT_SQL]);
});

test('the cause of run 70 is pinned: the private function is refused to a read-only role, the inlined sum is not, and both always agree', () => {
  expect(() => sql(`begin transaction read only; set local role ${ROLE}; select private.ai_committed_usd(); rollback;`)).toThrow(/permission denied for function ai_committed_usd/);
  expect(ps.STATE_SQL).not.toContain('ai_committed_usd(');
  const inlined = one(`select ((${ps.STATE_SQL}) ->> 'committed')::numeric = private.ai_committed_usd()`);
  expect(inlined).toBe('t');
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim();
  const body = norm(sql(`select prosrc from pg_proc where oid = 'private.ai_committed_usd()'::regprocedure`).join(' '));
  expect(body).toContain(norm(`case when l.status in ('SETTLED', 'RECONCILED') then l.actual_usd else greatest(l.reserved_usd, coalesce(l.actual_usd, 0)) end`));
  expect(norm(ps.STATE_SQL)).toContain(norm(`case when l.status in ('SETTLED', 'RECONCILED') then l.actual_usd else greatest(l.reserved_usd, coalesce(l.actual_usd, 0)) end`));
});

test('a read-only token cannot switch anything on or off (so the emergency stop must not depend on it)', () => {
  for (const [name, q] of [['ACTIVATE_SQL', ps.ACTIVATE_SQL], ['DEACTIVATE_SQL', ps.DEACTIVATE_SQL]] as const) {
    expect(() => sql(`begin transaction read only; set local role ${ROLE}; ${q} rollback;`), name).toThrow();
  }
  expect(() => sql(`begin transaction read only; set local role ${ROLE}; update private.ai_spend_config set enabled = false where id; rollback;`)).toThrow(/read-only transaction|permission denied/);
});
