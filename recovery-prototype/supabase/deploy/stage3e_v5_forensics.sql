-- Stage 3E forensics for the V5 analyst timeout (READ-ONLY: select statements only; changes nothing).
-- Four independent blocks. In the staging SQL Editor run ONE block at a time (select its text, then Run) and paste or
-- screenshot every row back. Nothing here contains conversation text, prompts, keys or tokens.

-- ============================================================================================================== F1
-- F1. History of every analysis of HOSTED-P1-P4-001 (V1-V5): outcome, timing, ledger, tokens, fingerprint.
with c as (select id from public.cases where reference = 'HOSTED-P1-P4-001')
select a.version, a.status::text as status, a.prompt_version, left(coalesce(a.error, ''), 120) as error,
  a.created_at, l.analyst_dispatched_at, l.reviewer_dispatched_at, a.completed_at,
  round(extract(epoch from (l.analyst_dispatched_at - a.created_at))::numeric, 1) as queue_to_analyst_dispatch_s,
  round(extract(epoch from (coalesce(l.reviewer_dispatched_at, a.completed_at) - l.analyst_dispatched_at))::numeric, 1) as analyst_dispatch_to_next_s,
  round(extract(epoch from (a.completed_at - a.created_at))::numeric, 1) as total_s,
  l.status::text as ledger, l.settled_by::text, l.reserved_usd, l.actual_usd, l.overrun,
  l.analyst_input_tokens as a_in, l.analyst_output_tokens as a_out, l.reviewer_input_tokens as r_in, l.reviewer_output_tokens as r_out,
  (select x.version from public.analyses x where x.id = l.analyst_reused_from) as reuses_analyst_of,
  l.analyst_input_bound, l.analyst_max_output, l.settled_at, left(coalesce(l.reconciliation_note, ''), 80) as reconciliation_note,
  case when a.output is not null then left(encode(sha256(convert_to(a.output::text, 'UTF8')), 'hex'), 16) end as output_fp16
from public.analyses a join c on c.id = a.case_id
left join private.ai_spend_ledger l on l.analysis_id = a.id
order by a.version;

-- ============================================================================================================== F2
-- F2. V5 timeline from every source that records a time, in order, with the seconds since the previous event.
--     Window: 10 minutes before V5 was created until 10 minutes after it ended.
with c as (select id from public.cases where reference = 'HOSTED-P1-P4-001'),
a as (select x.* from public.analyses x join c on c.id = x.case_id where x.version = 5),
w as (select a.created_at - interval '10 minutes' as t0, coalesce(a.completed_at, now()) + interval '10 minutes' as t1 from a),
ev(at, source, event, detail) as (
  select a.created_at, 'analyses', 'V5 created', a.status::text from a
  union all select a.completed_at, 'analyses', 'V5 ended', a.status::text || ' ' || left(coalesce(a.error, ''), 80) from a where a.completed_at is not null
  union all select j.created_at, 'analysis_jobs', 'job created', j.stage::text from private.analysis_jobs j, a where j.analysis_id = a.id
  union all select j.queued_since, 'analysis_jobs', 'queued since', j.stage::text from private.analysis_jobs j, a where j.analysis_id = a.id
  union all select j.claimed_at, 'analysis_jobs', 'claimed (last claim)', format('fence=%s expired_claims=%s deferrals=%s', j.fence, j.expired_claims, j.deferrals) from private.analysis_jobs j, a where j.analysis_id = a.id
  union all select j.claim_expires_at, 'analysis_jobs', 'claim expiry (scheduled)', null from private.analysis_jobs j, a where j.analysis_id = a.id
  union all select j.updated_at, 'analysis_jobs', 'job last updated', j.state::text || ' ' || coalesce(j.last_code, '') from private.analysis_jobs j, a where j.analysis_id = a.id
  union all select l.created_at, 'ledger', 'reserved', l.reserved_usd::text from private.ai_spend_ledger l, a where l.analysis_id = a.id
  union all select l.analyst_dispatched_at, 'ledger', 'analyst dispatch recorded', null from private.ai_spend_ledger l, a where l.analysis_id = a.id
  union all select l.reviewer_dispatched_at, 'ledger', 'reviewer dispatch recorded', null from private.ai_spend_ledger l, a where l.analysis_id = a.id
  union all select l.settled_at, 'ledger', 'settled/held at', l.status::text from private.ai_spend_ledger l, a where l.analysis_id = a.id
  union all select r.started_at, 'provider_request_log', r.purpose, r.holder_kind from private.provider_request_log r, w where r.started_at between w.t0 and w.t1
  union all select t.created_at, 'worker_tokens', 'kick token created', null from private.analysis_worker_tokens t, w where t.created_at between w.t0 and w.t1
  union all select t.used_at, 'worker_tokens', 'kick token redeemed (worker started)', null from private.analysis_worker_tokens t, w where t.used_at between w.t0 and w.t1
  union all select al.at, 'audit_log', al.action, left((al.details - 'analysis_id')::text, 120)
    from public.audit_log al, a, w where al.at between w.t0 and w.t1 and (al.case_id = a.case_id or al.details ->> 'analysis_id' = a.id::text)
)
select at, source, event, detail,
  round(extract(epoch from (at - lag(at) over (order by at, source)))::numeric, 3) as s_since_previous
from ev where at is not null
order by at, source;

-- ============================================================================================================== F3
-- F3. Provider requests per analysis version (V2-V5): count and timing of token counts and generation starts recorded by
--     the scheduler between creation and end (+2 min), and the seconds from the last generation start to the recorded end.
with c as (select id from public.cases where reference = 'HOSTED-P1-P4-001'),
v as (select a.* from public.analyses a join c on c.id = a.case_id where a.version >= 2)
select v.version, v.status::text as status, left(coalesce(v.error, ''), 60) as error,
  count(r.*) filter (where r.purpose = 'ESTIMATE') as token_counts,
  count(r.*) filter (where r.purpose = 'GENERATE') as generations,
  min(r.started_at) filter (where r.purpose = 'ESTIMATE') as first_count_at,
  min(r.started_at) filter (where r.purpose = 'GENERATE') as first_generate_at,
  max(r.started_at) filter (where r.purpose = 'GENERATE') as last_generate_at,
  round(extract(epoch from (v.completed_at - max(r.started_at) filter (where r.purpose = 'GENERATE')))::numeric, 1) as last_generate_to_end_s,
  (select count(*) from private.provider_request_log x where x.started_at between v.created_at and coalesce(v.completed_at, now()) + interval '2 minutes') as all_requests_in_window
from v left join private.provider_request_log r on r.started_at between v.created_at and coalesce(v.completed_at, now()) + interval '2 minutes'
group by v.version, v.status, v.error, v.created_at, v.completed_at
order by v.version;

-- ============================================================================================================== F4
-- F4. Current safety state: spending, limits, scheduler, queue, ledger, V4 baseline. Expected after Block B5:
--     spending off, stop 3, cap 1, founder limit 10, kimi inactive, extraction off, 0 open jobs, 0 checkpoints,
--     committed 2.1258, one HELD row (V5, 0.4407), V4 fingerprint 0433342c2ff3db1e.
select
  (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
  (select stop_at_usd from private.ai_spend_config where id = true) as stop,
  (select max_reservation_usd from private.ai_spend_config where id = true) as cap,
  (select founder_attempts_24h from private.ai_spend_config where id = true) as founder_limit_24h,
  (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
  (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on,
  (select kick_enabled from private.analysis_worker_config where id) as worker_kick_enabled,
  (select active from cron.job where jobname = 'rre-analysis-tick') as sweep_active,
  (select max(d.start_time) from cron.job_run_details d join cron.job j on j.jobid = d.jobid where j.jobname = 'rre-analysis-tick') as last_sweep_at,
  (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) as jobs_open,
  (select count(*) from private.analysis_checkpoints) as checkpoints,
  (select count(*) from public.analyses where status = 'PENDING') as pending_analyses,
  (select coalesce(sum(case when status in ('SETTLED', 'RECONCILED') then actual_usd else greatest(reserved_usd, coalesce(actual_usd, 0)) end), 0)
     from private.ai_spend_ledger) as committed_usd,
  (select string_agg(status::text || ' ' || reserved_usd::text, ', ') from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) as unsettled,
  (select max(started_at) from private.provider_request_log) as last_provider_request_at,
  (select left(encode(sha256(convert_to(a.output::text, 'UTF8')), 'hex'), 16) from public.analyses a join public.cases c on c.id = a.case_id
     where c.reference = 'HOSTED-P1-P4-001' and a.version = 4) as v4_fingerprint;
