-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 2B-1 VERIFICATION (read-only)
-- One SELECT statement: changes nothing, safe to run any number of times.
-- Run after stage2b1_deploy.sql. Expected: PASS (5 pass, 0 fail).
-- ===================================================================
with
checks(ord, check_name, status, detail) as (
  select 1, 'approvals_no_seller_slot: present, validated, reviewed definition',
    case when exists (select 1 from pg_constraint where conrelid = 'public.approvals'::regclass and conname = 'approvals_no_seller_slot' and contype = 'c' and convalidated
                        and pg_get_constraintdef(oid) = $d$CHECK (((approved_message IS NULL) OR (approved_message !~* '\[\s*SELLER\s*:'::text)))$d$)
         then 'PASS' else 'FAIL' end,
    coalesce((select pg_get_constraintdef(oid) from pg_constraint where conname = 'approvals_no_seller_slot'), 'missing')
  union all
  select 2, 'client_recommendations_no_seller_slot: present, validated, reviewed definition',
    case when exists (select 1 from pg_constraint where conrelid = 'public.client_recommendations'::regclass and conname = 'client_recommendations_no_seller_slot' and contype = 'c' and convalidated
                        and pg_get_constraintdef(oid) = $d$CHECK ((((approved_message IS NULL) OR (approved_message !~* '\[\s*SELLER\s*:'::text)) AND (deal_situation !~* '\[\s*SELLER\s*:'::text) AND (next_action !~* '\[\s*SELLER\s*:'::text)))$d$)
         then 'PASS' else 'FAIL' end,
    coalesce((select pg_get_constraintdef(oid) from pg_constraint where conname = 'client_recommendations_no_seller_slot'), 'missing')
  union all
  select 3, 'No stored approval or recommendation contains a [SELLER: …] placeholder',
    case when (select count(*) from public.approvals where approved_message ~* '\[\s*SELLER\s*:') = 0
          and (select count(*) from public.client_recommendations where approved_message ~* '\[\s*SELLER\s*:' or deal_situation ~* '\[\s*SELLER\s*:' or next_action ~* '\[\s*SELLER\s*:') = 0
         then 'PASS' else 'FAIL' end,
    format('%s approvals, %s recommendations checked', (select count(*) from public.approvals), (select count(*) from public.client_recommendations))
  union all
  select 4, 'RLS unchanged: approvals and client_recommendations readable by the founder only, no insert/update/delete policy',
    case when (select count(*) from pg_policies where schemaname = 'public' and tablename in ('approvals', 'client_recommendations')) = 2
          and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('approvals', 'client_recommendations') and cmd <> 'SELECT')
          and (select bool_and(relrowsecurity) from pg_class where oid in ('public.approvals'::regclass, 'public.client_recommendations'::regclass))
         then 'PASS' else 'FAIL' end,
    (select string_agg(tablename || ':' || policyname || ':' || cmd, ', ' order by tablename) from pg_policies where schemaname = 'public' and tablename in ('approvals', 'client_recommendations'))
  union all
  select 5, 'Stage 2B-1 deployment recorded in the audit log',
    case when (xpath('/row/c/text()', query_to_xml($q$select count(*) as c from public.audit_log where action = 'SCHEMA_DEPLOYED' and details->>'stage' = '2B-1'$q$, false, true, '')))[1]::text::int >= 1
         then 'PASS' else 'FAIL' end, 'action SCHEMA_DEPLOYED, stage 2B-1'
)
select 0 as ord, 'OVERALL' as check_name,
  case when exists (select 1 from checks where status = 'FAIL') then 'FAIL' else 'PASS' end as status,
  (select count(*) filter (where status = 'PASS') || ' pass, ' || count(*) filter (where status = 'FAIL') || ' fail' from checks) as detail
union all
select * from checks
order by ord;
