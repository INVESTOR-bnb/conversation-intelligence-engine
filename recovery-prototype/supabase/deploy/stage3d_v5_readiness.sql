-- Stage 3D final staging integrity check and V5 readiness (READ-ONLY: select statements only; changes nothing).
-- Run in the staging SQL Editor. Rows 1-15 must read PASS. Rows 16-18 are INFO: record them, they are the pre-V5
-- baseline that the post-V5 accounting (Block C5) is compared against. Any FAIL: do not activate; paste the result back.
-- Cut-off 2026-12-03 16:16 UTC = start of run #114 (D2), whose verification proved every row unchanged up to then.
-- Row 11 accepts the case either still AWAITING_ADMIN_REVIEW (before "Request re-analysis") or REANALYZING (after it).
with
t(cutoff) as (select timestamptz '2026-12-03 16:16:00+00'),
cfg as (select * from private.ai_spend_config where id = true),
kimi as (select * from private.ai_model_prices where model = 'kimi-k3'),
c as (select * from public.cases where reference = 'HOSTED-P1-P4-001'),
v as (select a.* from public.analyses a join c on c.id = a.case_id),
v4 as (select * from v where version = 4),
cl as (select l.* from private.ai_spend_ledger l join c on c.id = l.case_id),
led as (select
  coalesce(sum(case when status in ('SETTLED', 'RECONCILED') then actual_usd else greatest(reserved_usd, coalesce(actual_usd, 0)) end), 0) as committed,
  count(*) filter (where status in ('RESERVED', 'HELD')) as unsettled
  from private.ai_spend_ledger),
-- the evidence snapshot V5 would freeze (the same function analysis start uses), measured as the reservation measures it
m as (select private.evidence_manifest(c.id, c.evidence_version) as manifest from c),
mb as (select coalesce(sum(octet_length(cm.body)), 0) as bytes, count(*) as msgs,
              (select jsonb_array_length(manifest -> 'screenshots') from m) as shots
       from public.case_messages cm, c
       where cm.case_id = c.id and cm.id::text in (select e ->> 'id' from m, jsonb_array_elements(m.manifest -> 'messages') e)),
est as (select private.ai_estimate_usd(mb.bytes, mb.msgs::integer, mb.shots, kimi, kimi, cfg) as e from mb, kimi, cfg),
checks(n, check_name, ok, detail) as (
  select 1, 'analysis spending OFF; extraction spending OFF; no paid model active',
    (select not enabled from cfg) and (select not enabled from private.extraction_spend_config where id = 1)
    and not exists (select 1 from private.ai_model_prices where active and model <> 'FAKE-PROVIDER-NOT-AI'),
    format('analysis=%s extraction=%s active=%s', (select enabled from cfg), (select enabled from private.extraction_spend_config where id = 1),
      coalesce((select string_agg(model, ',') from private.ai_model_prices where active), 'none'))
  union all
  select 2, 'limits unchanged: per-analysis cap USD 1, stop USD 3, founder limit 10/24h',
    (select max_reservation_usd from cfg) = 1 and (select stop_at_usd from cfg) = 3 and (select founder_attempts_24h from cfg) = 10,
    format('cap=%s stop=%s budget=%s founder_24h=%s case_24h=%s case_total=%s', (select max_reservation_usd from cfg), (select stop_at_usd from cfg),
      (select budget_usd from cfg), (select founder_attempts_24h from cfg), (select case_attempts_24h from cfg), (select case_attempts_total from cfg))
  union all
  select 3, 'committed exactly USD 1.6851; nothing RESERVED or HELD',
    (select committed from led) = 1.6851 and (select unsettled from led) = 0,
    format('committed=%s unsettled=%s', (select committed from led), (select unsettled from led))
  union all
  select 4, 'case financial history unchanged (4 ledger rows; reserved 1.5665; actual/recorded 0.6345)',
    (select count(*) from cl) = 4 and (select sum(reserved_usd) from cl) = 1.5665 and (select sum(actual_usd) from cl) = 0.6345,
    format('rows=%s reserved=%s actual=%s', (select count(*) from cl), (select sum(reserved_usd) from cl), (select sum(actual_usd) from cl))
  union all
  select 5, 'no new analysis, reservation, stage job or provider request since D2',
    not exists (select 1 from public.analyses, t where created_at >= t.cutoff)
    and not exists (select 1 from private.ai_spend_ledger, t where created_at >= t.cutoff)
    and not exists (select 1 from private.analysis_jobs, t where created_at >= t.cutoff)
    and not exists (select 1 from private.provider_request_log, t where started_at >= t.cutoff),
    format('analyses=%s ledger=%s jobs=%s provider_requests=%s',
      (select count(*) from public.analyses, t where created_at >= t.cutoff), (select count(*) from private.ai_spend_ledger, t where created_at >= t.cutoff),
      (select count(*) from private.analysis_jobs, t where created_at >= t.cutoff), (select count(*) from private.provider_request_log, t where started_at >= t.cutoff))
  union all
  select 6, 'no new approval and no new screenshot extraction since D2',
    not exists (select 1 from public.approvals, t where created_at >= t.cutoff)
    and not exists (select 1 from public.screenshot_extraction_jobs, t where created_at >= t.cutoff),
    format('approvals=%s extractions=%s', (select count(*) from public.approvals, t where created_at >= t.cutoff),
      (select count(*) from public.screenshot_extraction_jobs, t where created_at >= t.cutoff))
  union all
  select 7, 'V4 baseline intact (exactly V1-V4: ERROR, ERROR, ERROR, COMPLETE; V4 fingerprint 0433342c2ff3db1e)',
    (select count(*) from v) = 4
    and (select string_agg(status::text, ',' order by version) from v) = 'ERROR,ERROR,ERROR,COMPLETE'
    and (select left(encode(sha256(convert_to(output::text, 'UTF8')), 'hex'), 16) from v4) = '0433342c2ff3db1e'
    and (select prompt_version from v4) = 'rre-7a-bdi-analyst-v9+reviewer-v8',
    format('versions=%s statuses=%s v4_fp=%s', (select count(*) from v), (select string_agg(status::text, ',' order by version) from v),
      (select left(encode(sha256(convert_to(output::text, 'UTF8')), 'hex'), 16) from v4))
  union all
  select 8, 'evidence unchanged since V4 (same evidence version, same confirmed transcript message, confirmed before D2)',
    (select evidence_version from c) = (select evidence_version from v4)
    and (select array_agg(e ->> 'id' order by e ->> 'id') from m, jsonb_array_elements(m.manifest -> 'messages') e)
        = (select array_agg(e ->> 'id' order by e ->> 'id') from v4, jsonb_array_elements(v4.evidence_manifest -> 'messages') e)
    and exists (select 1 from public.case_transcript_heads h, c, t where h.case_id = c.id and h.confirmed_at < t.cutoff),
    format('case_ev=%s v4_ev=%s manifest=%s', (select evidence_version from c), (select evidence_version from v4), (select manifest ->> 'manifest_version' from m))
  union all
  select 9, 'no contact restriction on the case, none added anywhere since D2',
    not exists (select 1 from public.contact_restrictions r join c on c.id = r.case_id)
    and not exists (select 1 from public.audit_log a join c on c.id = a.case_id where a.action = 'RESTRICTION_ADDED')
    and not exists (select 1 from public.contact_restrictions, t where created_at >= t.cutoff),
    format('case_restrictions=%s case_events=%s new_anywhere=%s', (select count(*) from public.contact_restrictions r join c on c.id = r.case_id),
      (select count(*) from public.audit_log a join c on c.id = a.case_id where a.action = 'RESTRICTION_ADDED'),
      (select count(*) from public.contact_restrictions, t where created_at >= t.cutoff))
  union all
  select 10, 'nothing queued, running, pending, analysing or checkpointed',
    not exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) and not exists (select 1 from private.analysis_checkpoints)
    and not exists (select 1 from public.analyses where status = 'PENDING') and not exists (select 1 from public.cases where workflow_state = 'ANALYZING'),
    format('jobs_open=%s checkpoints=%s', (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')), (select count(*) from private.analysis_checkpoints))
  union all
  select 11, 'case state AWAITING_ADMIN_REVIEW (or REANALYZING after the zero-cost re-analysis request); 12 awaiting review otherwise',
    ((select workflow_state from c) = 'AWAITING_ADMIN_REVIEW' and (select count(*) from public.cases where workflow_state = 'AWAITING_ADMIN_REVIEW') = 12)
    or ((select workflow_state from c) = 'REANALYZING' and (select count(*) from public.cases where workflow_state = 'AWAITING_ADMIN_REVIEW') = 11),
    format('case=%s awaiting_review=%s', (select workflow_state from c), (select count(*) from public.cases where workflow_state = 'AWAITING_ADMIN_REVIEW'))
  union all
  select 12, 'Stage 3D installed; staged-analysis scheduler and worker kick active',
    (select count(distinct p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'private' and p.proname in ('cd_commercial_problems', 'cd_timing_quote_problems', 'cd_held')) = 3
    and exists (select 1 from private.analysis_worker_config where id and kick_enabled
                  and worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker')
    and exists (select 1 from cron.job where jobname = 'rre-analysis-tick' and active),
    null
  union all
  select 13, 'kimi-k3 price row as reviewed (USD 3 / 15 per million, output cap 8000) and inactive',
    (select input_usd_per_mtok from kimi) = 3 and (select output_usd_per_mtok from kimi) = 15 and (select max_output_tokens from kimi) = 8000
    and (select not active from kimi),
    format('in=%s out=%s cap=%s active=%s', (select input_usd_per_mtok from kimi), (select output_usd_per_mtok from kimi),
      (select max_output_tokens from kimi), (select active from kimi))
  union all
  select 14, 'case rate limits leave room for exactly this analysis',
    (select count(*) from cl where created_at > now() - interval '24 hours') < (select case_attempts_24h from cfg)
    and (select count(*) from cl) < (select case_attempts_total from cfg),
    format('case_24h=%s/%s case_total=%s/%s', (select count(*) from cl where created_at > now() - interval '24 hours'), (select case_attempts_24h from cfg),
      (select count(*) from cl), (select case_attempts_total from cfg))
  union all
  select 15, 'V5 reservation computed by the database formula = USD 0.4407 (same as V1-V3)',
    ((select e from est) ->> 'usd')::numeric = 0.4407,
    format('usd=%s analyst_in=%s analyst_out=%s reviewer_in=%s reviewer_out=%s (bytes=%s messages=%s screenshots=%s)',
      (select e ->> 'usd' from est), (select e ->> 'analyst_input_bound' from est), (select e ->> 'analyst_max_output' from est),
      (select e ->> 'reviewer_input_bound' from est), (select e ->> 'reviewer_max_output' from est),
      (select bytes from mb), (select msgs from mb), (select shots from mb))
)
select n, check_name, case when ok then 'PASS' else 'FAIL' end as status, detail from checks
union all
select 16, 'info: founder accounts (each has its own per-founder 24 h limit; see the limitation note)', 'INFO',
  (select count(*) from public.founders)::text
union all
select 17, 'info: other analysable cases (SUBMITTED, PROSPECT_REPLIED, REANALYZING) a press could start instead', 'INFO',
  coalesce((select string_agg(reference || ':' || workflow_state, ', ' order by reference) from public.cases
            where workflow_state in ('SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING') and reference <> 'HOSTED-P1-P4-001'), 'none')
union all
select 18, 'info: pre-V5 baseline counts (compare after V5)', 'INFO',
  format('analyses=%s ledger_rows=%s provider_requests=%s (generate=%s) last_request=%s approvals=%s restrictions=%s audit_rows=%s',
    (select count(*) from public.analyses), (select count(*) from private.ai_spend_ledger),
    (select count(*) from private.provider_request_log), (select count(*) from private.provider_request_log where purpose = 'GENERATE'),
    (select max(started_at) from private.provider_request_log), (select count(*) from public.approvals),
    (select count(*) from public.contact_restrictions), (select count(*) from public.audit_log))
order by n;
