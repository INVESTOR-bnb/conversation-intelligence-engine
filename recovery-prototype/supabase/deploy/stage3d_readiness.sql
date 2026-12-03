-- Stage 3D D1 readiness (READ-ONLY: select statements only; changes nothing). Run in the staging SQL Editor BEFORE
-- stage3d_deploy.sql. Every row must read PASS (11 rows). Any FAIL: do not deploy; paste the result back.
with
cfg as (select * from private.ai_spend_config where id = true),
led as (select
  coalesce(sum(case when status in ('SETTLED', 'RECONCILED') then actual_usd
                    else greatest(reserved_usd, coalesce(actual_usd, 0)) end), 0) as committed,
  count(*) filter (where status in ('RESERVED', 'HELD')) as unsettled
  from private.ai_spend_ledger),
p4 as (select c.id, c.evidence_version from public.cases c where c.reference = 'HOSTED-P1-P4-001'),
v4 as (select a.status, a.evidence_version, left(encode(sha256(convert_to(a.output::text, 'UTF8')), 'hex'), 16) as fp
       from public.analyses a join p4 on p4.id = a.case_id where a.version = 4),
checks(n, check_name, ok, detail) as (
  select 1, 'Stage 3C installed (jobs, checkpoints, worker config, request log, queue cleanup)',
    to_regclass('private.analysis_jobs') is not null and to_regclass('private.analysis_checkpoints') is not null
    and to_regclass('private.analysis_worker_config') is not null and to_regclass('private.provider_request_log') is not null
    and to_regprocedure('private.analysis_queue_cleanup()') is not null, null::text
  union all
  select 2, 'Stage 3C scheduler active (worker kick + rre-analysis-tick)',
    exists (select 1 from private.analysis_worker_config where id and kick_enabled
              and worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker')
    and exists (select 1 from cron.job where jobname = 'rre-analysis-tick' and active), null
  union all
  select 3, 'Stage 3D NOT yet installed; database is the exact state the frozen deploy expects',
    not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'businesses' and column_name = 'time_zone')
    and to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type)') is not null
    and to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text)') is null
    and not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'private' and p.proname like 'cd\_%'),
    null
  union all
  select 4, 'analysis spending OFF', (select enabled from cfg) is false,
    'enabled=' || coalesce((select enabled from cfg)::text, 'missing')
  union all
  select 5, 'extraction spending OFF', (select enabled from private.extraction_spend_config where id = 1) is false,
    'enabled=' || coalesce((select enabled from private.extraction_spend_config where id = 1)::text, 'missing')
  union all
  select 6, 'kimi-k3 inactive; no paid model active',
    not exists (select 1 from private.ai_model_prices where active and model <> 'FAKE-PROVIDER-NOT-AI'),
    (select string_agg(model, ', ') from private.ai_model_prices where active)
  union all
  select 7, 'no analysis queued or running (jobs, PENDING analyses, ANALYZING cases)',
    not exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING'))
    and not exists (select 1 from public.analyses where status = 'PENDING')
    and not exists (select 1 from public.cases where workflow_state = 'ANALYZING'),
    format('jobs=%s pending=%s analyzing=%s',
      (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')),
      (select count(*) from public.analyses where status = 'PENDING'),
      (select count(*) from public.cases where workflow_state = 'ANALYZING'))
  union all
  select 8, 'no unsettled reservation (RESERVED or HELD)', (select unsettled from led) = 0,
    'unsettled=' || (select unsettled from led)
  union all
  select 9, 'committed exactly USD 1.6851; limits unchanged (cap 1, stop <= 3)',
    (select committed from led) = 1.6851 and (select max_reservation_usd from cfg) = 1 and (select stop_at_usd from cfg) <= 3,
    format('committed=%s cap=%s stop=%s', (select committed from led), (select max_reservation_usd from cfg), (select stop_at_usd from cfg))
  union all
  select 10, 'V4 baseline intact (exactly V1-V4; V4 COMPLETE, fingerprint 0433342c2ff3db1e, evidence unchanged)',
    (select count(*) from public.analyses a join p4 on p4.id = a.case_id) = 4
    and (select status from v4) = 'COMPLETE' and (select fp from v4) = '0433342c2ff3db1e'
    and (select evidence_version from v4) = (select evidence_version from p4),
    format('versions=%s v4=%s fp=%s', (select count(*) from public.analyses a join p4 on p4.id = a.case_id), (select status from v4), (select fp from v4))
  union all
  select 11, 'no stage checkpoint left behind', not exists (select 1 from private.analysis_checkpoints),
    'checkpoints=' || (select count(*) from private.analysis_checkpoints)
)
select n, check_name, case when ok then 'PASS' else 'FAIL' end as status, detail from checks
union all
-- information only (not a check): founder decisions you would be postponing during the D1 -> D3 window
select 12, 'info: cases awaiting your review (do NOT approve until D3 is done)', 'INFO',
  (select count(*) from public.cases where workflow_state = 'AWAITING_ADMIN_REVIEW')::text
order by n;
