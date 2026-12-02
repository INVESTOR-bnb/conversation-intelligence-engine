-- Stage 3C ROLLBACK (single transaction; needs approval). Unschedules the minute sweep, switches the worker kick off,
-- restores the Stage 2A-5d-3a dispatch record (no global stop, no fence) and removes the staged-analysis functions.
-- Keeps every analysis and spending record. The job history is kept as private.analysis_jobs_3c_archive (state only, no
-- content). Analyst checkpoints are DELETED (derived, sensitive; without the worker nothing can use them). The ledger
-- column for reviewer-only reservations is kept if such a reservation exists, otherwise removed and the original check
-- restored. Refuses while a staged stage is queued or running, or an analysis is in progress. pg_net/pg_cron stay
-- installed (remove them in the Dashboard if wanted).
begin;
do $pre$
begin
  if to_regclass('private.analysis_jobs') is null then
    raise exception 'ROLLBACK REFUSED (nothing changed): Stage 3C is not installed';
  end if;
  if exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) or exists (select 1 from public.analyses where status = 'PENDING') then
    raise exception 'ROLLBACK REFUSED (nothing changed): a staged stage is queued or running, or an analysis is in progress';
  end if;
  if to_regclass('private.analysis_jobs_3c_archive') is not null then
    raise exception 'ROLLBACK REFUSED (nothing changed): an earlier archive private.analysis_jobs_3c_archive exists; rename it first';
  end if;
  if to_regclass('cron.job') is not null then
    perform cron.unschedule(jobid) from cron.job where jobname = 'rre-analysis-tick';
  end if;
end
$pre$;

create or replace function public.internal_ai_dispatch(p_analysis_id uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_l private.ai_spend_ledger;
begin
  if coalesce((select auth.jwt()) ->> 'role', '') <> 'service_role' then
    perform private.fail('FORBIDDEN', 'server-side only');
  end if;
  if p_role is null or p_role not in ('ANALYST', 'REVIEWER') then
    perform private.fail('VALIDATION', 'role must be ANALYST or REVIEWER');
  end if;
  select * into v_l from private.ai_spend_ledger where analysis_id = p_analysis_id for update;
  if not found then
    perform private.fail('NOT_RESERVED', 'no spending reservation for this analysis');
  end if;
  if v_l.status <> 'RESERVED' then
    perform private.fail('INVALID_STATE', 'the reservation is already settled');
  end if;
  if not exists (select 1 from public.analyses a where a.id = p_analysis_id and a.status = 'PENDING') then
    perform private.fail('INVALID_STATE', 'analysis is not in progress');
  end if;
  if p_role = 'ANALYST' then
    if v_l.analyst_dispatched_at is not null then
      perform private.fail('ALREADY_DISPATCHED', 'the analyst call was already dispatched (no retries)');
    end if;
    update private.ai_spend_ledger set analyst_dispatched_at = clock_timestamp() where analysis_id = p_analysis_id;
    return jsonb_build_object('model', v_l.analyst_model, 'max_output_tokens', v_l.analyst_max_output);
  end if;
  if v_l.analyst_dispatched_at is null or v_l.analyst_input_tokens is null then
    perform private.fail('INVALID_STATE', 'the reviewer runs only after the analyst call has reported its usage');
  end if;
  if v_l.reviewer_dispatched_at is not null then
    perform private.fail('ALREADY_DISPATCHED', 'the reviewer call was already dispatched (no retries)');
  end if;
  update private.ai_spend_ledger set reviewer_dispatched_at = clock_timestamp() where analysis_id = p_analysis_id;
  return jsonb_build_object('model', v_l.reviewer_model, 'max_output_tokens', v_l.reviewer_max_output);
end $$;

drop function public.founder_retry_review(uuid);
drop function public.founder_analysis_jobs(uuid);
drop function public.internal_job_finish(uuid, bigint, text, public.analysis_status, text, text, jsonb, public.classification, text, jsonb, integer, integer, numeric, text);
drop function public.internal_job_checkpoint_read(uuid, bigint);
drop function public.internal_job_checkpoint(uuid, bigint, jsonb, timestamptz, text, text);
drop function public.internal_job_defer(uuid, bigint, integer, text);
drop function public.internal_job_dispatch(uuid, bigint, text);
drop function public.internal_job_claim(text);
drop function public.internal_worker_redeem(text);
drop function public.internal_job_enqueue(uuid);
drop function private.analysis_tick();
drop function private.analysis_queue_cleanup();
drop function private.analysis_expire_claims();
drop function private.analysis_kick(text);
drop function private.job_review_retry_problem(uuid);
drop function private.job_for_fence(uuid, bigint);
drop function private.job_stop(uuid, text);
drop function private.job_record_error(uuid, text);
drop function private.job_stage_dispatched(uuid, text);
drop function private.job_code(text);
drop table private.analysis_checkpoints;
drop function private.tg_checkpoint_immutable();
drop table private.analysis_worker_tokens;
drop table private.analysis_worker_config;
drop index private.analysis_jobs_one_running;
drop index private.analysis_jobs_due;
drop index private.analysis_jobs_case;
alter table private.analysis_jobs rename to analysis_jobs_3c_archive;
alter index private.analysis_jobs_pkey rename to analysis_jobs_3c_archive_pkey;

do $ledger$
begin
  if not exists (select 1 from private.ai_spend_ledger where analyst_reused_from is not null) then
    alter table private.ai_spend_ledger drop constraint ai_spend_ledger_reused_analyst_unpriced;
    alter table private.ai_spend_ledger drop constraint ai_spend_ledger_reviewer_after_analyst;
    alter table private.ai_spend_ledger add check (reviewer_dispatched_at is null or analyst_dispatched_at is not null);
    alter table private.ai_spend_ledger drop column analyst_reused_from;
  else
    raise notice 'Reviewer-only reservations exist: the ledger column analyst_reused_from and its checks are kept.';
  end if;
end
$ledger$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_ROLLED_BACK', jsonb_build_object('stage', '3C'));
commit;
