-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 2B-1 DEPLOYMENT (single transaction)
-- GENERATED FILE — do not edit. Rebuild: supabase/scripts/build-deploy-2b1.sh
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query.
-- Adds TWO CHECK constraints so that no approval or business-facing recommendation can
-- contain a seller-fill placeholder such as "[SELLER: inspection address]":
--   public.approvals.approvals_no_seller_slot
--   public.client_recommendations.client_recommendations_no_seller_slot
-- Changes no function, policy, privilege, trigger, setting, spending value or record
-- (the self-check proves it), except one audit-log entry recording this deployment.
-- All-or-nothing. Contains no credentials. Refuses, changing nothing, if any existing
-- record contains a placeholder or if the guard already exists.
-- Undo: deploy/stage2b1_rollback.sql. Check: deploy/stage2b1_verify.sql.
--
-- Source migration (sha256):
--   20261129120000_stage2b1_seller_slot_guard.sql  70f918022db1472778d9d19c6570e7e6fbee2104e4cd6637ba1c2702f2bebd99
-- ===================================================================

begin;

-- ===================================================================
-- PREFLIGHT — refuses (and changes nothing) unless the guard is not yet applied and NO
-- existing record contains a [SELLER: …] placeholder (the compatibility preflight,
-- repeated inside the deployment transaction). Records a fingerprint of every function,
-- policy, table privilege, other constraint, and every row of every table in the public
-- and private schemas, so the self-check can prove the ONLY change is the two constraints.
-- ===================================================================
do $preflight$
declare
  v_bad integer;
begin
  if exists (select 1 from pg_constraint where conname in ('approvals_no_seller_slot', 'client_recommendations_no_seller_slot')) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): the seller-placeholder guard already exists (Stage 2B-1 already applied?).';
  end if;
  if to_regclass('public.approvals') is null or to_regclass('public.client_recommendations') is null
     or to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type)') is null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): the approval tables or founder_approve are missing.';
  end if;
  select (select count(*) from public.approvals where approved_message ~* '\[\s*SELLER\s*:')
       + (select count(*) from public.client_recommendations where approved_message ~* '\[\s*SELLER\s*:'
            or deal_situation ~* '\[\s*SELLER\s*:' or next_action ~* '\[\s*SELLER\s*:')
    into v_bad;
  if v_bad <> 0 then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): % existing record(s) contain a [SELLER: …] placeholder; run supabase/proposed/preflight_seller_slots.sql and review them first.', v_bad;
  end if;
  if not (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): role % cannot bypass RLS', current_user;
  end if;
  perform set_config('rre.schema_before', (
    select md5(concat_ws('|',
      (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc || coalesce(p.proacl::text, '') || p.prosecdef::text || coalesce(p.proconfig::text, '')), ';' order by p.oid::regprocedure::text)
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')),
      (select string_agg(format('%s.%s.%s=%s/%s/%s/%s/%s', schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check), ';' order by schemaname, tablename, policyname)
         from pg_policies where schemaname in ('public', 'private')),
      (select string_agg(c.oid::regclass::text || '=' || coalesce(c.relacl::text, '') || '/' || c.relrowsecurity::text || '/' || c.relforcerowsecurity::text, ';' order by c.oid::regclass::text)
         from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'v', 'm', 'S')),
      (select string_agg(conrelid::regclass::text || '.' || conname || '=' || pg_get_constraintdef(oid), ';' order by conrelid::regclass::text, conname)
         from pg_constraint where connamespace in ('public'::regnamespace, 'private'::regnamespace)),
      (select string_agg(tgrelid::regclass::text || '.' || tgname || '=' || tgenabled::text, ';' order by tgrelid::regclass::text, tgname)
         from pg_trigger where not tgisinternal)))), true);
  perform set_config('rre.data_before', (
    select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/d/text()', query_to_xml(format(
        'select count(*) || '':'' || md5(coalesce(string_agg(md5(r::text), '','' order by md5(r::text)), '''')) as d from %I.%I r',
        t.table_schema, t.table_name), false, true, '')))[1]::text, ';' order by t.table_schema, t.table_name)
    from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'), true);
  raise notice 'Preflight passed: no record contains a placeholder; adding the seller-placeholder guard (Stage 2B-1).';
end
$preflight$;

-- >>>>>>>>>>>>>>>>>>>> BEGIN MIGRATION 20261129120000_stage2b1_seller_slot_guard.sql >>>>>>>>>>>>>>>>>>>>
-- Stage 2B-1 — authoritative guard against seller-fill placeholders such as "[SELLER: inspection address]".
--
-- Nothing containing such a placeholder may reach a business. Everything a business sees comes from
-- public.client_recommendations (read through security-definer functions; RLS is founder-only), written only by
-- public.founder_approve and public.founder_stop_contact, each of which also writes public.approvals. The business's
-- "I sent it" record (case_messages RECOVERY_SENT) copies approved_message from client_recommendations or is the
-- business's own text. A CHECK constraint is enforced for every writer (these functions, a direct RPC call, the
-- service role, the SQL editor), on INSERT and on the ON CONFLICT ... DO UPDATE re-approval path alike.
--
-- Adds two CHECK constraints and nothing else: no function, policy, privilege, setting or record changes.
-- ADD CONSTRAINT validates every existing row; if any row contained a placeholder the statement fails and
-- changes nothing.

alter table public.approvals
  add constraint approvals_no_seller_slot
  check (approved_message is null or approved_message !~* '\[\s*SELLER\s*:');

alter table public.client_recommendations
  add constraint client_recommendations_no_seller_slot
  check ((approved_message is null or approved_message !~* '\[\s*SELLER\s*:')
         and deal_situation !~* '\[\s*SELLER\s*:'
         and next_action !~* '\[\s*SELLER\s*:');
-- <<<<<<<<<<<<<<<<<<<< END MIGRATION 20261129120000_stage2b1_seller_slot_guard.sql <<<<<<<<<<<<<<<<<<<<

-- ===================================================================
-- POST-INSTALL SELF-CHECK — still inside the transaction. Any problem rolls everything
-- back. Checks the two constraints exist, are VALIDATED against every existing row, have
-- exactly the reviewed definitions, and that NOTHING else changed: every function, policy,
-- privilege, trigger, other constraint, and every row of every public/private table.
-- ===================================================================
do $postcheck$
declare
  v_problems text[] := '{}';
  v_schema text;
  v_data text;
begin
  if (select count(*) from pg_constraint where conrelid = 'public.approvals'::regclass and conname = 'approvals_no_seller_slot'
        and contype = 'c' and convalidated
        and pg_get_constraintdef(oid) = $d$CHECK (((approved_message IS NULL) OR (approved_message !~* '\[\s*SELLER\s*:'::text)))$d$) <> 1 then
    v_problems := array_append(v_problems, 'approvals_no_seller_slot is missing, not validated or not the reviewed definition'::text);
  end if;
  if (select count(*) from pg_constraint where conrelid = 'public.client_recommendations'::regclass and conname = 'client_recommendations_no_seller_slot'
        and contype = 'c' and convalidated
        and pg_get_constraintdef(oid) = $d$CHECK ((((approved_message IS NULL) OR (approved_message !~* '\[\s*SELLER\s*:'::text)) AND (deal_situation !~* '\[\s*SELLER\s*:'::text) AND (next_action !~* '\[\s*SELLER\s*:'::text)))$d$) <> 1 then
    v_problems := array_append(v_problems, 'client_recommendations_no_seller_slot is missing, not validated or not the reviewed definition'::text);
  end if;
  select md5(concat_ws('|',
      (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc || coalesce(p.proacl::text, '') || p.prosecdef::text || coalesce(p.proconfig::text, '')), ';' order by p.oid::regprocedure::text)
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')),
      (select string_agg(format('%s.%s.%s=%s/%s/%s/%s/%s', schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check), ';' order by schemaname, tablename, policyname)
         from pg_policies where schemaname in ('public', 'private')),
      (select string_agg(c.oid::regclass::text || '=' || coalesce(c.relacl::text, '') || '/' || c.relrowsecurity::text || '/' || c.relforcerowsecurity::text, ';' order by c.oid::regclass::text)
         from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind in ('r', 'v', 'm', 'S')),
      (select string_agg(conrelid::regclass::text || '.' || conname || '=' || pg_get_constraintdef(oid), ';' order by conrelid::regclass::text, conname)
         from pg_constraint where connamespace in ('public'::regnamespace, 'private'::regnamespace)
           and conname not in ('approvals_no_seller_slot', 'client_recommendations_no_seller_slot')),
      (select string_agg(tgrelid::regclass::text || '.' || tgname || '=' || tgenabled::text, ';' order by tgrelid::regclass::text, tgname)
         from pg_trigger where not tgisinternal)))
    into v_schema;
  if v_schema is distinct from current_setting('rre.schema_before', true) then
    v_problems := array_append(v_problems, 'a function, policy, privilege, trigger or other constraint changed'::text);
  end if;
  select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/d/text()', query_to_xml(format(
        'select count(*) || '':'' || md5(coalesce(string_agg(md5(r::text), '','' order by md5(r::text)), '''')) as d from %I.%I r',
        t.table_schema, t.table_name), false, true, '')))[1]::text, ';' order by t.table_schema, t.table_name)
    into v_data
  from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE';
  if v_data is distinct from current_setting('rre.data_before', true) then
    v_problems := array_append(v_problems, 'a record changed'::text);
  end if;
  if array_length(v_problems, 1) > 0 then
    raise exception 'DEPLOYMENT ROLLED BACK (nothing changed): %', array_to_string(v_problems, '; ');
  end if;
  raise notice 'Self-check passed: the two constraints are in place and validated; nothing else changed.';
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '2B-1', 'migrations', jsonb_build_array(
  jsonb_build_object('file', '20261129120000_stage2b1_seller_slot_guard.sql', 'sha256', '70f918022db1472778d9d19c6570e7e6fbee2104e4cd6637ba1c2702f2bebd99'))));

commit;
-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run.
