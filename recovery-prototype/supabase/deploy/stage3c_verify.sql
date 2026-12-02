-- Stage 3C check (read-only). Every row must read PASS. The two scheduler rows report whether the separate schedule step
-- (deploy/stage3c_schedule.sql) has been applied: before it they read WAITING, after it PASS.
select 'staged-analysis tables private, RLS on' as check_name,
  case when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'private' and c.relname in ('analysis_jobs', 'analysis_checkpoints', 'analysis_worker_tokens', 'analysis_worker_config')
               and c.relrowsecurity and not has_table_privilege('authenticated', c.oid, 'SELECT') and not has_table_privilege('anon', c.oid, 'SELECT')
               and not has_table_privilege('service_role', c.oid, 'SELECT')) = 4 then 'PASS' else 'FAIL' end as status
union all
select 'worker functions service-role only',
  case when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and (p.proname like 'internal_job_%' or p.proname = 'internal_worker_redeem')
         and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or has_function_privilege('anon', p.oid, 'EXECUTE'))) then 'PASS' else 'FAIL' end
union all
select 'global stop and fence on every dispatch',
  case when position('SPENDING_DISABLED' in pg_get_functiondef('public.internal_ai_dispatch(uuid, text)'::regprocedure)) > 0
        and position('rre.fenced_dispatch' in pg_get_functiondef('public.internal_ai_dispatch(uuid, text)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all
select 'checkpoints immutable, at most 30 days',
  case when exists (select 1 from pg_trigger where tgname = 'analysis_checkpoints_immutable')
        and not exists (select 1 from private.analysis_checkpoints where expires_at > created_at + interval '30 days') then 'PASS' else 'FAIL' end
union all
select 'no stage running or queued', case when not exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then 'PASS' else 'FAIL' end
union all
select 'spending off', case when (select not enabled from private.ai_spend_config where id) and (select not enabled from private.extraction_spend_config where id = 1) then 'PASS' else 'FAIL' end
union all
select 'scheduler: worker kick configured',
  case when (select kick_enabled and worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker' from private.analysis_worker_config where id) then 'PASS'
       when (select not kick_enabled and worker_url is null from private.analysis_worker_config where id) then 'WAITING' else 'FAIL' end
union all
select 'scheduler: pg_net kick function present',
  case when to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is not null then 'PASS' else 'WAITING' end
union all
select 'scheduler: minute sweep scheduled',
  case when to_regclass('cron.job') is null then 'WAITING'
       -- evaluated only once pg_cron exists (dynamic, so this check also runs before the schedule step)
       when (xpath('/row/n/text()', query_to_xml($q$select count(*) as n from cron.job where jobname = 'rre-analysis-tick'
               and schedule = '* * * * *' and command = 'select private.analysis_tick()' and active$q$, false, true, '')))[1]::text = '1' then 'PASS'
       else 'WAITING' end;
