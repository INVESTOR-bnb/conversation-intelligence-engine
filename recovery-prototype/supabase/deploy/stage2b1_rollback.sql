-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 2B-1 ROLLBACK (single transaction)
-- Removes the two seller-placeholder CHECK constraints, and nothing else. Every function,
-- policy, privilege, trigger, other constraint and record is left exactly as it is (the
-- self-check proves it), except one audit-log entry recording the rollback.
-- Refuses, changing nothing, if Stage 2B-1 is not applied.
-- After a rollback the frontend form still blocks placeholders, but a direct call can
-- release one again: do not introduce placeholders into any prompt while rolled back.
-- ===================================================================

begin;

do $preflight$
begin
  if (select count(*) from pg_constraint where conname in ('approvals_no_seller_slot', 'client_recommendations_no_seller_slot')) <> 2 then
    raise exception 'ROLLBACK REFUSED (nothing changed): Stage 2B-1 is not (fully) applied.';
  end if;
  perform set_config('rre.data_before', (
    select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/d/text()', query_to_xml(format(
        'select count(*) || '':'' || md5(coalesce(string_agg(md5(r::text), '','' order by md5(r::text)), '''')) as d from %I.%I r',
        t.table_schema, t.table_name), false, true, '')))[1]::text, ';' order by t.table_schema, t.table_name)
    from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'), true);
  perform set_config('rre.other_before', (
    select md5(coalesce(string_agg(conrelid::regclass::text || '.' || conname || '=' || pg_get_constraintdef(oid), ';' order by conrelid::regclass::text, conname), ''))
    from pg_constraint where connamespace in ('public'::regnamespace, 'private'::regnamespace)
      and conname not in ('approvals_no_seller_slot', 'client_recommendations_no_seller_slot')), true);
end
$preflight$;

alter table public.client_recommendations drop constraint client_recommendations_no_seller_slot;
alter table public.approvals drop constraint approvals_no_seller_slot;

do $postcheck$
begin
  if exists (select 1 from pg_constraint where conname in ('approvals_no_seller_slot', 'client_recommendations_no_seller_slot')) then
    raise exception 'ROLLBACK ROLLED BACK (nothing changed): a guard constraint is still present';
  end if;
  if (select md5(coalesce(string_agg(conrelid::regclass::text || '.' || conname || '=' || pg_get_constraintdef(oid), ';' order by conrelid::regclass::text, conname), ''))
      from pg_constraint where connamespace in ('public'::regnamespace, 'private'::regnamespace)) is distinct from current_setting('rre.other_before', true) then
    raise exception 'ROLLBACK ROLLED BACK (nothing changed): another constraint changed';
  end if;
  if (select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/d/text()', query_to_xml(format(
        'select count(*) || '':'' || md5(coalesce(string_agg(md5(r::text), '','' order by md5(r::text)), '''')) as d from %I.%I r',
        t.table_schema, t.table_name), false, true, '')))[1]::text, ';' order by t.table_schema, t.table_name)
      from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE') is distinct from current_setting('rre.data_before', true) then
    raise exception 'ROLLBACK ROLLED BACK (nothing changed): a record changed';
  end if;
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '2B-1-rollback'));

commit;
-- END OF ROLLBACK FILE — if this line is missing, the copy is incomplete: do not run.
