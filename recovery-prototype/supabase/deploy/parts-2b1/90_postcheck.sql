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
