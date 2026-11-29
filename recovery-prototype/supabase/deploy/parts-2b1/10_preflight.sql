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
