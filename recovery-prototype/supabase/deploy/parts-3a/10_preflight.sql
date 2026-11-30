-- ===================================================================
-- PREFLIGHT — refuses (and changes nothing) unless Stage 3A is not yet applied and every prerequisite
-- (Stage 2A-1 … 2B-1) is present. Records the row count of every existing public/private table, so the
-- self-check can prove no existing record was added or removed by the migration.
-- ===================================================================
do $preflight$
begin
  if to_regclass('public.case_transcripts') is not null or to_regclass('private.provider_capacity') is not null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3A objects already exist (already applied?).';
  end if;
  if to_regprocedure('public.internal_reserve_ai_spend(uuid, text, text)') is null
     or to_regprocedure('private.evidence_manifest(uuid, integer)') is null
     or to_regprocedure('public.founder_start_analysis(uuid)') is null
     or (select count(*) from pg_constraint where conname in ('approvals_no_seller_slot', 'client_recommendations_no_seller_slot')) <> 2
     or to_regclass('public.case_screenshots') is null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): a prerequisite (Stage 2A-1 … 2B-1) is missing.';
  end if;
  if not (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): role % cannot bypass RLS', current_user;
  end if;
  if exists (select 1 from public.analyses where status = 'PENDING') then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): an analysis is in progress; deploy when none is running.';
  end if;
  perform set_config('rre.counts_before', (
    select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text,
      ';' order by t.table_schema, t.table_name)
    from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'), true);
end
$preflight$;
