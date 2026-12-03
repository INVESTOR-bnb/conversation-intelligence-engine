-- Post-D3 check (READ-ONLY; changes nothing). Every row must read PASS (7 rows).
-- Cut-off 2026-12-03 16:16 UTC = start of run #114 (D2), whose verification proved every row unchanged up to then.
with t(cutoff) as (select timestamptz '2026-12-03 16:16:00+00')
select 1 as n, 'analysis spending OFF; extraction spending OFF; no paid model active' as check_name,
  case when (select not enabled from private.ai_spend_config where id = true)
        and (select not enabled from private.extraction_spend_config where id = 1)
        and not exists (select 1 from private.ai_model_prices where active and model <> 'FAKE-PROVIDER-NOT-AI') then 'PASS' else 'FAIL' end as status,
  null::text as detail
union all
select 2, 'committed exactly USD 1.6851; nothing RESERVED or HELD',
  case when (select coalesce(sum(case when status in ('SETTLED', 'RECONCILED') then actual_usd else greatest(reserved_usd, coalesce(actual_usd, 0)) end), 0) from private.ai_spend_ledger) = 1.6851
        and not exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then 'PASS' else 'FAIL' end,
  (select coalesce(sum(case when status in ('SETTLED', 'RECONCILED') then actual_usd else greatest(reserved_usd, coalesce(actual_usd, 0)) end), 0) from private.ai_spend_ledger)::text
union all
select 3, 'no new analysis, reservation, stage job or provider request since D2',
  case when not exists (select 1 from public.analyses, t where created_at >= t.cutoff)
        and not exists (select 1 from private.ai_spend_ledger, t where created_at >= t.cutoff)
        and not exists (select 1 from private.analysis_jobs, t where created_at >= t.cutoff)
        and not exists (select 1 from private.provider_request_log, t where started_at >= t.cutoff) then 'PASS' else 'FAIL' end,
  format('analyses=%s ledger=%s jobs=%s provider_requests=%s',
    (select count(*) from public.analyses, t where created_at >= t.cutoff), (select count(*) from private.ai_spend_ledger, t where created_at >= t.cutoff),
    (select count(*) from private.analysis_jobs, t where created_at >= t.cutoff), (select count(*) from private.provider_request_log, t where started_at >= t.cutoff))
union all
select 4, 'no new approval and no new screenshot extraction since D2',
  case when not exists (select 1 from public.approvals, t where created_at >= t.cutoff)
        and not exists (select 1 from public.screenshot_extraction_jobs, t where created_at >= t.cutoff) then 'PASS' else 'FAIL' end,
  format('approvals=%s extractions=%s', (select count(*) from public.approvals, t where created_at >= t.cutoff),
    (select count(*) from public.screenshot_extraction_jobs, t where created_at >= t.cutoff))
union all
select 5, 'V4 baseline intact (V1-V4 only; V4 COMPLETE, fingerprint 0433342c2ff3db1e)',
  case when (select count(*) from public.analyses a join public.cases c on c.id = a.case_id where c.reference = 'HOSTED-P1-P4-001') = 4
        and (select left(encode(sha256(convert_to(a.output::text, 'UTF8')), 'hex'), 16) from public.analyses a join public.cases c on c.id = a.case_id
             where c.reference = 'HOSTED-P1-P4-001' and a.version = 4 and a.status = 'COMPLETE') = '0433342c2ff3db1e' then 'PASS' else 'FAIL' end,
  null
union all
select 6, 'cases awaiting review still 12; no held earlier WAIT',
  case when (select count(*) from public.cases where workflow_state = 'AWAITING_ADMIN_REVIEW') = 12
        and not exists (select 1 from public.cases c where c.workflow_state = 'CLIENT_ACTION_REQUIRED' and private.cd_held(c.id)) then 'PASS' else 'FAIL' end,
  (select count(*) from public.cases where workflow_state = 'AWAITING_ADMIN_REVIEW')::text
union all
select 7, 'nothing queued, running or checkpointed',
  case when not exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) and not exists (select 1 from private.analysis_checkpoints)
        and not exists (select 1 from public.analyses where status = 'PENDING') then 'PASS' else 'FAIL' end,
  null
order by n;
