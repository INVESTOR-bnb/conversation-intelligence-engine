-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3C DEPLOYMENT (single transaction): independent, resumable analyst and reviewer stages
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query (needs approval).
-- Requires Stage 3B. Adds the staged-analysis job queue, fenced claims, analyst checkpoints (30-day retention), single-use
-- worker tokens, reviewer-only recovery with its own reservation, and the global stop on new paid dispatches. Installs NO
-- extension and schedules NOTHING: the worker kick stays OFF (deploy/stage3c_schedule.sql is a separate approval).
-- Changes no existing row: a HELD reservation (awaiting billing reconciliation) is preserved exactly. All-or-nothing;
-- self-check; contains no credentials. Check afterwards: deploy/stage3c_verify.sql. Undo: deploy/stage3c_rollback.sql.
--
-- Source migration (sha256):
--   20261205120000_stage3c_staged_analysis.sql  b66bcbfdb2329ffe2710bff8bd968535dd1f56a0fb2814d0f07a40f8f3eda664
-- ===================================================================

begin;

do $preflight$
begin
  if to_regprocedure('private.analysis_output_problems_2a(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)') is null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3B is not installed';
  end if;
  if to_regclass('private.analysis_jobs') is not null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3C is already installed';
  end if;
  if exists (select 1 from public.analyses where status = 'PENDING')
     or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.ai_spend_ledger where status = 'RESERVED') then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): an analysis is in progress (PENDING analysis, ANALYZING case, or a RESERVED reservation)';
  end if;
  if (select enabled from private.ai_spend_config where id) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): analysis spending is ON; switch it off first';
  end if;
  if (select enabled from private.extraction_spend_config where id = 1) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): screenshot extraction spending is ON; switch it off first';
  end if;
end
$preflight$;

-- data fingerprint before the change (dropped at commit). Rows are hashed as JSON without the one new ledger column, so
-- the self-check proves every existing row (HELD reservations included) is unchanged.
create temp table rre_3c_before on commit drop as
select t, n, h from (
  select 'case_transcripts' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.case_transcripts x
  union all select 'case_transcript_heads' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.case_transcript_heads x
  union all select 'case_messages' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.case_messages x
  union all select 'analyses' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.analyses x
  union all select 'ai_spend_ledger' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.ai_spend_ledger x
  union all select 'ai_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.ai_spend_config x
  union all select 'ai_model_prices' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.ai_model_prices x
  union all select 'extraction_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.extraction_spend_config x
  union all select 'screenshot_extraction_images' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.screenshot_extraction_images x
  union all select 'cases' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.cases x
  union all select 'contact_restrictions' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.contact_restrictions x
) f;

-- Stage 3C — independent, resumable analyst and reviewer stages (database side).
--
-- Why: on the Supabase Free plan a function invocation lives at most 150 s (wall clock), so one synchronous request
-- cannot hold a slow analyst call AND the reviewer. Each stage now runs in its own invocation of the analysis-worker
-- Edge Function, triggered by the database (pg_net, sent after commit) with a pg_cron sweep every minute as the safety
-- net. The founder's browser plays no part after the analysis is queued.
--
-- What it adds (nothing existing is removed; no existing row changes):
--   * private.analysis_jobs         one job per staged analysis: stage ANALYST -> REVIEWER, state QUEUED/RUNNING/
--                                   COMPLETED/FAILED/INTERRUPTED; atomic claims with a fence (incremented on every
--                                   claim) so a stale worker can no longer dispatch, checkpoint or finish; at most one
--                                   RUNNING job project-wide (unique index).
--   * private.analysis_checkpoints  the analyst's validated answer between the stages; immutable; service role only
--                                   through fenced functions; deleted when the analysis completes, otherwise purged
--                                   after 30 days (enforced by the minute sweep).
--   * private.analysis_worker_tokens / analysis_worker_config  single-use, 3-minute worker tokens (only their SHA-256 is
--                                   stored); the worker URL and the kick switch (off until the separate schedule step).
--   * Reviewer-only recovery (founder_retry_review): a NEW analysis version that reuses the checkpointed analyst answer,
--     with its own reviewer-only spending reservation (ledger column analyst_reused_from), after re-checking evidence
--     freshness. The successful analyst request is never repeated.
--   * Global stop: internal_ai_dispatch now refuses every new paid dispatch while analysis spending is OFF, and a staged
--     analysis can dispatch only through its claimed job (fence). Queued jobs are stopped by the sweep.
--   * Recovery from a lost worker: a claim older than 170 s expires. Nothing dispatched -> queued again (at most 3
--     times). A stage that dispatched a request -> INTERRUPTED, the analysis is recorded as ERROR and the reservation
--     settles from the dispatch record: unknown usage stays HELD for reconciliation. Nothing is ever re-sent.
--
-- Not here: installing pg_net/pg_cron and the minute schedule (deploy/stage3c_schedule.sql, a separate approval).
-- Without them nothing is sent anywhere: kicks are no-ops and queued jobs wait (and time out after 30 minutes).
-- Rollback: deploy/stage3c_rollback.sql (keeps every analysis, job, checkpoint and spending record).

-- ================================================================ 1. spending ledger: reviewer-only reservations
alter table private.ai_spend_ledger add column analyst_reused_from uuid;

do $c$
declare
  v_name text;
begin
  select conname into v_name from pg_constraint
  where conrelid = 'private.ai_spend_ledger'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) = 'CHECK (((reviewer_dispatched_at IS NULL) OR (analyst_dispatched_at IS NOT NULL)))';
  if v_name is null then
    raise exception 'STAGE 3C: the ledger''s reviewer-after-analyst check was not found';
  end if;
  execute format('alter table private.ai_spend_ledger drop constraint %I', v_name);
end $c$;
alter table private.ai_spend_ledger add constraint ai_spend_ledger_reviewer_after_analyst
  check (reviewer_dispatched_at is null or analyst_dispatched_at is not null or analyst_reused_from is not null);
alter table private.ai_spend_ledger add constraint ai_spend_ledger_reused_analyst_unpriced
  check (analyst_reused_from is null
         or (analyst_dispatched_at is null and analyst_input_tokens is null and analyst_in_price = 0 and analyst_out_price = 0));

-- ================================================================ 2. tables (private: no API access)
create table private.analysis_jobs (
  analysis_id uuid primary key references public.analyses (id) on delete cascade,
  case_id uuid not null,
  business_id uuid not null,
  stage text not null check (stage in ('ANALYST', 'REVIEWER')),
  state text not null check (state in ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'INTERRUPTED')),
  reuses_analyst_of uuid references public.analyses (id) on delete cascade,
  fence bigint not null default 0 check (fence >= 0),
  claimed_by text check (claimed_by is null or claimed_by ~ '^[A-Za-z0-9_-]{8,100}$'),
  claimed_at timestamptz,
  claim_expires_at timestamptz,
  expired_claims integer not null default 0 check (expired_claims >= 0),
  deferrals integer not null default 0 check (deferrals >= 0),
  queued_since timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  last_code text check (last_code is null or last_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((state = 'RUNNING') = (claimed_by is not null and claimed_at is not null and claim_expires_at is not null)),
  check (reuses_analyst_of is null or (stage = 'REVIEWER' and reuses_analyst_of <> analysis_id))
);
-- at most one RUNNING stage project-wide (the provider is shared; this is the claim's real guarantee)
create unique index analysis_jobs_one_running on private.analysis_jobs ((state)) where state = 'RUNNING';
create index analysis_jobs_due on private.analysis_jobs (next_attempt_at) where state = 'QUEUED';
create index analysis_jobs_case on private.analysis_jobs (case_id);

create table private.analysis_checkpoints (
  analysis_id uuid primary key references public.analyses (id) on delete cascade,
  case_id uuid not null,
  business_id uuid not null,
  analyst_output jsonb not null check (jsonb_typeof(analyst_output) = 'object' and octet_length(analyst_output::text) <= 500000),
  output_sha256 text not null check (output_sha256 ~ '^[0-9a-f]{64}$'),
  reference_time timestamptz not null,
  prompt_version text not null check (char_length(prompt_version) between 1 and 100),
  model text not null check (char_length(model) between 1 and 100),
  input_tokens integer not null check (input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (expires_at > created_at and expires_at <= created_at + interval '30 days')
);
create index analysis_checkpoints_expiry on private.analysis_checkpoints (expires_at);

create function private.tg_checkpoint_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'IMMUTABLE: analyst checkpoints cannot be changed (only deleted by completion or retention)' using errcode = '42501';
end $$;
create trigger analysis_checkpoints_immutable before update on private.analysis_checkpoints
  for each row execute function private.tg_checkpoint_immutable();

create table private.analysis_worker_tokens (
  token_sha256 text primary key check (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table private.analysis_worker_config (
  id boolean primary key default true check (id),
  worker_url text check (worker_url is null or worker_url ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/analysis-worker$'),
  kick_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into private.analysis_worker_config (id) values (true);

alter table private.analysis_jobs enable row level security;
alter table private.analysis_checkpoints enable row level security;
alter table private.analysis_worker_tokens enable row level security;
alter table private.analysis_worker_config enable row level security;
revoke all on table private.analysis_jobs, private.analysis_checkpoints, private.analysis_worker_tokens, private.analysis_worker_config
  from public, anon, authenticated, service_role;

-- ================================================================ 3. internal helpers (private, no API access)
create function private.job_code(p_code text) returns text
language sql immutable set search_path = '' as $$
  select case when p_code ~ '^[A-Z][A-Z0-9_]{0,63}$' then p_code else 'INTERNAL_ERROR' end
$$;

/** Whether the job's current stage recorded a paid dispatch on the analysis's ledger row. */
create function private.job_stage_dispatched(p_analysis_id uuid, p_stage text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select case when p_stage = 'ANALYST' then l.analyst_dispatched_at is not null else l.reviewer_dispatched_at is not null end
                   from private.ai_spend_ledger l where l.analysis_id = p_analysis_id), false)
$$;

/**
 * Records a PENDING analysis as ERROR through the unchanged internal_complete_analysis (which settles the reservation
 * from the dispatch record). Used by the sweep, which runs as the database owner: the service-role claim is set for
 * this one call only and restored afterwards.
 */
create function private.job_record_error(p_analysis_id uuid, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old text := current_setting('request.jwt.claims', true);
begin
  if not exists (select 1 from public.analyses where id = p_analysis_id and status = 'PENDING') then
    return;
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.internal_complete_analysis(p_analysis_id, 'ERROR'::public.analysis_status, p_error => left(p_error, 2000));
  perform set_config('request.jwt.claims', coalesce(v_old, ''), true);
end $$;

/** Stops a QUEUED or RUNNING job as FAILED (no dispatch happens afterwards) and records its analysis as ERROR. */
create function private.job_stop(p_analysis_id uuid, p_code text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
begin
  update private.analysis_jobs set state = 'FAILED', last_code = private.job_code(p_code), claimed_by = null, claimed_at = null,
    claim_expires_at = null, updated_at = now()
  where analysis_id = p_analysis_id and state in ('QUEUED', 'RUNNING')
  returning * into v_j;
  if not found then
    return;
  end if;
  perform private.job_record_error(p_analysis_id, 'PIPELINE_ERROR: ' || private.job_code(p_code));
  perform private.audit('ANALYSIS_STAGE_STOPPED', v_j.case_id, v_j.business_id, 'SYSTEM', null,
    jsonb_build_object('analysis_id', p_analysis_id, 'stage', v_j.stage, 'code', private.job_code(p_code)));
end $$;

/** The job, locked, if (and only if) the caller still holds its claim: RUNNING, same fence, claim not expired. */
create function private.job_for_fence(p_analysis_id uuid, p_fence bigint) returns private.analysis_jobs
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
begin
  select * into v_j from private.analysis_jobs where analysis_id = p_analysis_id for update;
  if not found then
    perform private.fail('NOT_FOUND', 'no staged job for this analysis');
  end if;
  if v_j.state <> 'RUNNING' or v_j.fence is distinct from p_fence or v_j.claim_expires_at <= clock_timestamp() then
    perform private.fail('FENCED', 'this worker no longer holds the claim');
  end if;
  return v_j;
end $$;

/**
 * Sends one kick to the analysis worker (pg_net: the request leaves only after this transaction commits) carrying a
 * fresh single-use token. A no-op (false) while the kick switch is off, the worker URL is unset or pg_net is absent.
 */
create function private.analysis_kick(p_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg private.analysis_worker_config;
  v_token text;
begin
  select * into v_cfg from private.analysis_worker_config where id;
  if not found or not v_cfg.kick_enabled or v_cfg.worker_url is null then
    return false;
  end if;
  if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    return false;
  end if;
  if (select count(*) from private.analysis_worker_tokens where used_at is null and expires_at > now()) >= 20 then
    return false; -- enough kicks already in flight
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into private.analysis_worker_tokens (token_sha256, expires_at)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), now() + interval '3 minutes');
  execute 'select net.http_post(url := $1, body := $2, params := ''{}''::jsonb, headers := $3, timeout_milliseconds := 5000)'
    using v_cfg.worker_url, jsonb_build_object('reason', left(coalesce(p_reason, ''), 40)),
          jsonb_build_object('Content-Type', 'application/json', 'x-rre-worker-token', v_token);
  return true;
end $$;

/**
 * Expires claims older than their TTL (the worker is gone: 170 s > the 150 s wall clock). A stage that recorded a paid
 * dispatch is INTERRUPTED (never re-sent; the reservation settles from the dispatch record, unknown usage HELD); one
 * that did not is queued again, at most 3 times.
 */
create function private.analysis_expire_claims() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
  v_n integer := 0;
begin
  for v_j in select * from private.analysis_jobs where state = 'RUNNING' and claim_expires_at <= clock_timestamp() for update skip locked loop
    v_n := v_n + 1;
    if private.job_stage_dispatched(v_j.analysis_id, v_j.stage) then
      update private.analysis_jobs set state = 'INTERRUPTED', last_code = 'INTERRUPTED_' || v_j.stage, claimed_by = null, claimed_at = null,
        claim_expires_at = null, updated_at = now()
      where analysis_id = v_j.analysis_id;
      perform private.job_record_error(v_j.analysis_id, 'PIPELINE_ERROR: INTERRUPTED_' || v_j.stage);
      perform private.audit('ANALYSIS_STAGE_INTERRUPTED', v_j.case_id, v_j.business_id, 'SYSTEM', null,
        jsonb_build_object('analysis_id', v_j.analysis_id, 'stage', v_j.stage, 'fence', v_j.fence));
    elsif v_j.expired_claims + 1 >= 3 then
      perform private.job_stop(v_j.analysis_id, 'CLAIM_EXPIRED');
    else
      update private.analysis_jobs set state = 'QUEUED', expired_claims = expired_claims + 1, last_code = 'CLAIM_EXPIRED',
        claimed_by = null, claimed_at = null, claim_expires_at = null, next_attempt_at = now(), updated_at = now()
      where analysis_id = v_j.analysis_id;
    end if;
  end loop;
  return v_n;
end $$;

/** Queued jobs that can no longer run: analysis no longer PENDING, spending OFF (global stop), or queued > 30 minutes. */
create function private.analysis_queue_cleanup() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
  v_n integer := 0;
  v_on boolean := coalesce((select enabled from private.ai_spend_config where id), false);
begin
  for v_j in select * from private.analysis_jobs where state = 'QUEUED' for update skip locked loop
    if not exists (select 1 from public.analyses where id = v_j.analysis_id and status = 'PENDING') then
      update private.analysis_jobs set state = 'FAILED', last_code = 'ANALYSIS_NOT_PENDING', updated_at = now() where analysis_id = v_j.analysis_id;
      v_n := v_n + 1;
    elsif not v_on then
      perform private.job_stop(v_j.analysis_id, 'SPENDING_DISABLED');
      v_n := v_n + 1;
    elsif v_j.queued_since < now() - interval '30 minutes' then
      perform private.job_stop(v_j.analysis_id, 'QUEUE_TIMEOUT');
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

/** The minute sweep (pg_cron, database owner): expiry, cleanup, retention, and a kick when work is due. */
create function private.analysis_tick() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_expired integer;
  v_cleaned integer;
  v_purged integer;
  v_kicked boolean := false;
begin
  v_expired := private.analysis_expire_claims();
  v_cleaned := private.analysis_queue_cleanup();
  delete from private.analysis_checkpoints where expires_at <= now();
  get diagnostics v_purged = row_count;
  delete from private.analysis_worker_tokens where expires_at < now() - interval '1 hour';
  if exists (select 1 from private.analysis_jobs where state = 'QUEUED' and next_attempt_at <= now())
     and not exists (select 1 from private.analysis_jobs where state = 'RUNNING') then
    v_kicked := private.analysis_kick('TICK');
  end if;
  return jsonb_build_object('expired', v_expired, 'cleaned', v_cleaned, 'checkpoints_purged', v_purged, 'kicked', v_kicked);
end $$;

/** Why a reviewer-only recovery of this (failed) analysis is not allowed, or null when it is. */
create function private.job_review_retry_problem(p_analysis_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_a public.analyses;
  v_j private.analysis_jobs;
  v_case public.cases;
  v_head public.case_transcript_heads;
begin
  select * into v_a from public.analyses where id = p_analysis_id;
  select * into v_j from private.analysis_jobs where analysis_id = p_analysis_id;
  if v_a.id is null or v_j.analysis_id is null then
    return 'NOT_STAGED';
  end if;
  if v_j.stage <> 'REVIEWER' or v_j.state not in ('FAILED', 'INTERRUPTED') or v_a.status <> 'ERROR' then
    return 'NOT_A_REVIEWER_FAILURE';
  end if;
  if v_j.last_code in ('CONTRACT_REJECTED', 'STALE_EVIDENCE') then
    return v_j.last_code;
  end if;
  if exists (select 1 from public.analyses x where x.case_id = v_a.case_id and x.version > v_a.version) then
    return 'NOT_LATEST';
  end if;
  if not exists (select 1 from private.analysis_checkpoints c
                 where c.analysis_id = coalesce(v_j.reuses_analyst_of, v_a.id) and c.expires_at > now()) then
    return 'CHECKPOINT_UNAVAILABLE';
  end if;
  select * into v_case from public.cases where id = v_a.case_id;
  if v_case.evidence_version <> v_a.evidence_version then
    return 'STALE_EVIDENCE';
  end if;
  if v_a.evidence_manifest ->> 'manifest_version' = '3' then
    select * into v_head from public.case_transcript_heads where case_id = v_a.case_id;
    if v_head.case_id is null
       or v_head.message_id::text is distinct from v_a.evidence_manifest -> 'provenance' ->> 'transcript_message_id'
       or v_head.transcript_id::text is distinct from v_a.evidence_manifest -> 'provenance' ->> 'transcript_id' then
      return 'STALE_EVIDENCE';
    end if;
  end if;
  if v_case.workflow_state not in ('SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING') then
    return 'CASE_NOT_WAITING';
  end if;
  return null;
end $$;

-- ================================================================ 4. global stop + fence on the dispatch record
-- The Stage 2A-5d-3a function, plus: (a) no new paid dispatch while analysis spending is OFF (the emergency stop);
-- (b) a staged analysis dispatches only through its claimed job (internal_job_dispatch sets the fence flag);
-- (c) a reviewer-only reservation (analyst_reused_from) has no analyst call and lets the reviewer go first.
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
  if not coalesce((select enabled from private.ai_spend_config where id), false) then
    perform private.fail('SPENDING_DISABLED', 'AI spending is disabled: no new paid request may be sent');
  end if;
  if exists (select 1 from private.analysis_jobs j where j.analysis_id = p_analysis_id)
     and coalesce(current_setting('rre.fenced_dispatch', true), '') <> p_analysis_id::text then
    perform private.fail('FENCED', 'a staged analysis dispatches only through its claimed job');
  end if;
  if p_role = 'ANALYST' then
    if v_l.analyst_reused_from is not null then
      perform private.fail('INVALID_STATE', 'this analysis reuses a checkpointed analyst answer: no analyst call');
    end if;
    if v_l.analyst_dispatched_at is not null then
      perform private.fail('ALREADY_DISPATCHED', 'the analyst call was already dispatched (no retries)');
    end if;
    update private.ai_spend_ledger set analyst_dispatched_at = clock_timestamp() where analysis_id = p_analysis_id;
    return jsonb_build_object('model', v_l.analyst_model, 'max_output_tokens', v_l.analyst_max_output);
  end if;
  if v_l.analyst_reused_from is null and (v_l.analyst_dispatched_at is null or v_l.analyst_input_tokens is null) then
    perform private.fail('INVALID_STATE', 'the reviewer runs only after the analyst call has reported its usage');
  end if;
  if v_l.reviewer_dispatched_at is not null then
    perform private.fail('ALREADY_DISPATCHED', 'the reviewer call was already dispatched (no retries)');
  end if;
  update private.ai_spend_ledger set reviewer_dispatched_at = clock_timestamp() where analysis_id = p_analysis_id;
  return jsonb_build_object('model', v_l.reviewer_model, 'max_output_tokens', v_l.reviewer_max_output);
end $$;

-- ================================================================ 5. service-role API (analyze-case and the worker)
/** analyze-case: queues the analyst stage of a reserved, PENDING analysis (nothing dispatched yet). */
create function public.internal_job_enqueue(p_analysis_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.analyses;
  v_l private.ai_spend_ledger;
begin
  perform private.require_service();
  select * into v_a from public.analyses where id = p_analysis_id for update;
  if not found then
    perform private.fail('NOT_FOUND', 'analysis not found');
  end if;
  if v_a.status <> 'PENDING' then
    perform private.fail('INVALID_STATE', 'analysis is not in progress');
  end if;
  select * into v_l from private.ai_spend_ledger where analysis_id = p_analysis_id;
  if not found or v_l.status <> 'RESERVED' or v_l.analyst_dispatched_at is not null or v_l.analyst_reused_from is not null then
    perform private.fail('NOT_RESERVED', 'the analysis needs its own unused spending reservation');
  end if;
  if exists (select 1 from private.analysis_jobs where analysis_id = p_analysis_id) then
    perform private.fail('INVALID_STATE', 'the analysis is already queued');
  end if;
  insert into private.analysis_jobs (analysis_id, case_id, business_id, stage, state)
  values (v_a.id, v_a.case_id, v_a.business_id, 'ANALYST', 'QUEUED');
  perform private.audit('ANALYSIS_QUEUED', v_a.case_id, v_a.business_id, 'SERVICE', null,
    jsonb_build_object('analysis_id', v_a.id, 'stage', 'ANALYST'));
  perform private.analysis_kick('QUEUED');
  return jsonb_build_object('analysis_id', v_a.id, 'stage', 'ANALYST', 'state', 'QUEUED');
end $$;

/** The worker: redeems one single-use token (true exactly once, within 3 minutes of the kick that created it). */
create function public.internal_worker_redeem(p_token text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_service();
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  update private.analysis_worker_tokens set used_at = clock_timestamp()
  where token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and used_at is null and expires_at > clock_timestamp();
  return found;
end $$;

/**
 * The worker: claims the next due stage atomically (expired claims are handled first). At most one RUNNING stage
 * project-wide. Queued jobs that can no longer run are stopped here (spending OFF, analysis no longer PENDING).
 */
create function public.internal_job_claim(p_invocation text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
begin
  perform private.require_service();
  if p_invocation is null or p_invocation !~ '^[A-Za-z0-9_-]{8,100}$' then
    perform private.fail('VALIDATION', 'invalid invocation id');
  end if;
  perform private.analysis_expire_claims();
  if exists (select 1 from private.analysis_jobs where state = 'RUNNING') then
    return jsonb_build_object('claimed', false, 'code', 'BUSY');
  end if;
  loop
    select * into v_j from private.analysis_jobs where state = 'QUEUED' and next_attempt_at <= clock_timestamp()
    order by next_attempt_at, created_at limit 1 for update skip locked;
    if not found then
      return jsonb_build_object('claimed', false, 'code', 'IDLE');
    end if;
    if not exists (select 1 from public.analyses where id = v_j.analysis_id and status = 'PENDING') then
      update private.analysis_jobs set state = 'FAILED', last_code = 'ANALYSIS_NOT_PENDING', updated_at = now() where analysis_id = v_j.analysis_id;
      continue;
    end if;
    if not coalesce((select enabled from private.ai_spend_config where id), false) then
      perform private.job_stop(v_j.analysis_id, 'SPENDING_DISABLED');
      continue;
    end if;
    begin
      update private.analysis_jobs set state = 'RUNNING', fence = fence + 1, claimed_by = p_invocation, claimed_at = clock_timestamp(),
        claim_expires_at = clock_timestamp() + interval '170 seconds', updated_at = now()
      where analysis_id = v_j.analysis_id
      returning * into v_j;
    exception when unique_violation then
      return jsonb_build_object('claimed', false, 'code', 'BUSY'); -- another worker claimed a stage at the same moment
    end;
    perform private.audit('ANALYSIS_STAGE_CLAIMED', v_j.case_id, v_j.business_id, 'SERVICE', null,
      jsonb_build_object('analysis_id', v_j.analysis_id, 'stage', v_j.stage, 'fence', v_j.fence));
    return jsonb_build_object('claimed', true, 'analysis_id', v_j.analysis_id, 'case_id', v_j.case_id, 'stage', v_j.stage,
      'fence', v_j.fence, 'reuses_analyst_of', v_j.reuses_analyst_of, 'claim_expires_at', v_j.claim_expires_at);
  end loop;
end $$;

/** The worker: the paid dispatch record of the claimed stage (fenced), through the unchanged ledger rules. */
create function public.internal_job_dispatch(p_analysis_id uuid, p_fence bigint, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
  v_r jsonb;
begin
  perform private.require_service();
  v_j := private.job_for_fence(p_analysis_id, p_fence);
  if p_role is distinct from v_j.stage then
    perform private.fail('VALIDATION', 'the role does not match the claimed stage');
  end if;
  perform set_config('rre.fenced_dispatch', p_analysis_id::text, true);
  v_r := public.internal_ai_dispatch(p_analysis_id, p_role);
  perform set_config('rre.fenced_dispatch', '', true);
  return v_r;
end $$;

/** The worker: gives a claimed stage back WITHOUT any dispatch (provider busy, scheduling wait too long). */
create function public.internal_job_defer(p_analysis_id uuid, p_fence bigint, p_wait_ms integer, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
begin
  perform private.require_service();
  v_j := private.job_for_fence(p_analysis_id, p_fence);
  if private.job_stage_dispatched(p_analysis_id, v_j.stage) then
    perform private.fail('ALREADY_DISPATCHED', 'a stage that dispatched a request cannot be deferred');
  end if;
  if v_j.deferrals >= 30 then
    perform private.job_stop(p_analysis_id, 'SCHEDULING_EXHAUSTED');
    return jsonb_build_object('state', 'FAILED', 'code', 'SCHEDULING_EXHAUSTED');
  end if;
  update private.analysis_jobs set state = 'QUEUED', deferrals = deferrals + 1, last_code = private.job_code(p_code),
    claimed_by = null, claimed_at = null, claim_expires_at = null,
    next_attempt_at = clock_timestamp() + make_interval(secs => least(greatest(coalesce(p_wait_ms, 1000), 1000), 600000) / 1000.0),
    updated_at = now()
  where analysis_id = p_analysis_id
  returning * into v_j;
  return jsonb_build_object('state', 'QUEUED', 'next_attempt_at', v_j.next_attempt_at);
end $$;

/**
 * The worker: stores the analyst's validated answer (fenced; the analyst's usage must already be on the ledger) and
 * queues the reviewer stage, which is kicked at once.
 */
create function public.internal_job_checkpoint(p_analysis_id uuid, p_fence bigint, p_output jsonb, p_reference_time timestamptz,
  p_prompt_version text, p_model text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
  v_l private.ai_spend_ledger;
begin
  perform private.require_service();
  v_j := private.job_for_fence(p_analysis_id, p_fence);
  if v_j.stage <> 'ANALYST' then
    perform private.fail('VALIDATION', 'only the analyst stage writes a checkpoint');
  end if;
  select * into v_l from private.ai_spend_ledger where analysis_id = p_analysis_id;
  if not found or v_l.analyst_dispatched_at is null or v_l.analyst_input_tokens is null then
    perform private.fail('INVALID_STATE', 'the analyst call''s usage must be reported before its checkpoint');
  end if;
  if p_output is null or jsonb_typeof(p_output) <> 'object' or octet_length(p_output::text) > 500000
     or p_reference_time is null or p_reference_time < now() - interval '1 day' or p_reference_time > now() + interval '5 minutes'
     or p_prompt_version is null or char_length(p_prompt_version) not between 1 and 100
     or p_model is null or p_model <> v_l.analyst_model then
    perform private.fail('VALIDATION', 'invalid checkpoint');
  end if;
  insert into private.analysis_checkpoints (analysis_id, case_id, business_id, analyst_output, output_sha256, reference_time,
    prompt_version, model, input_tokens, output_tokens, expires_at)
  values (p_analysis_id, v_j.case_id, v_j.business_id, p_output, encode(sha256(convert_to(p_output::text, 'UTF8')), 'hex'),
    p_reference_time, p_prompt_version, p_model, v_l.analyst_input_tokens, v_l.analyst_output_tokens, now() + interval '30 days');
  update private.analysis_jobs set stage = 'REVIEWER', state = 'QUEUED', claimed_by = null, claimed_at = null, claim_expires_at = null,
    expired_claims = 0, deferrals = 0, queued_since = now(), next_attempt_at = now(), last_code = 'ANALYST_CHECKPOINTED', updated_at = now()
  where analysis_id = p_analysis_id;
  perform private.audit('ANALYSIS_STAGE_CHECKPOINTED', v_j.case_id, v_j.business_id, 'SERVICE', null,
    jsonb_build_object('analysis_id', p_analysis_id, 'input_tokens', v_l.analyst_input_tokens, 'output_tokens', v_l.analyst_output_tokens));
  perform private.analysis_kick('CHECKPOINT');
  return jsonb_build_object('stage', 'REVIEWER', 'state', 'QUEUED');
end $$;

/** The worker (reviewer stage, fenced): the checkpointed analyst answer this stage reviews, or null when unavailable. */
create function public.internal_job_checkpoint_read(p_analysis_id uuid, p_fence bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
  v_c private.analysis_checkpoints;
begin
  perform private.require_service();
  v_j := private.job_for_fence(p_analysis_id, p_fence);
  if v_j.stage <> 'REVIEWER' then
    perform private.fail('VALIDATION', 'only the reviewer stage reads a checkpoint');
  end if;
  select * into v_c from private.analysis_checkpoints
  where analysis_id = coalesce(v_j.reuses_analyst_of, v_j.analysis_id) and expires_at > now();
  if not found then
    return null;
  end if;
  if encode(sha256(convert_to(v_c.analyst_output::text, 'UTF8')), 'hex') <> v_c.output_sha256 then
    perform private.fail('CHECKPOINT_CORRUPT', 'the checkpoint does not match its digest');
  end if;
  return jsonb_build_object('analysis_id', v_c.analysis_id, 'output', v_c.analyst_output, 'reference_time', v_c.reference_time,
    'prompt_version', v_c.prompt_version, 'model', v_c.model, 'input_tokens', v_c.input_tokens, 'output_tokens', v_c.output_tokens,
    'reused', v_j.reuses_analyst_of is not null);
end $$;

/**
 * The worker (fenced): records the stage's outcome through the unchanged internal_complete_analysis (the database
 * contract decides), then finishes the job. Only the reviewer stage may complete an analysis; any stage may record an
 * ERROR. A completed analysis's checkpoint (and the one it reused) is deleted; a failed one keeps it for recovery.
 */
create function public.internal_job_finish(p_analysis_id uuid, p_fence bigint, p_code text, p_status public.analysis_status,
  p_model text default null, p_prompt_version text default null, p_output jsonb default null,
  p_ai_classification public.classification default null, p_ai_proposed_message text default null,
  p_detected_restrictions jsonb default '[]'::jsonb, p_input_tokens integer default null, p_output_tokens integer default null,
  p_estimated_cost_usd numeric default null, p_error text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_j private.analysis_jobs;
  v_a public.analyses;
  v_state text;
  v_code text;
begin
  perform private.require_service();
  v_j := private.job_for_fence(p_analysis_id, p_fence);
  if p_status is distinct from 'ERROR' and v_j.stage <> 'REVIEWER' then
    perform private.fail('VALIDATION', 'only the reviewer stage completes an analysis');
  end if;
  perform public.internal_complete_analysis(p_analysis_id, p_status, p_model, p_prompt_version, p_output, p_ai_classification,
    p_ai_proposed_message, p_detected_restrictions, p_input_tokens, p_output_tokens, p_estimated_cost_usd, p_error);
  select * into v_a from public.analyses where id = p_analysis_id;
  if v_a.status in ('COMPLETE', 'INSUFFICIENT_EVIDENCE') then
    v_state := 'COMPLETED';
    v_code := 'OK';
    delete from private.analysis_checkpoints where analysis_id in (p_analysis_id, v_j.reuses_analyst_of);
  else
    v_state := 'FAILED';
    v_code := case when coalesce(v_a.error, '') like 'REJECTED%' then 'CONTRACT_REJECTED'
                   when coalesce(v_a.error, '') like 'STALE%' then 'STALE_EVIDENCE'
                   else private.job_code(p_code) end;
  end if;
  update private.analysis_jobs set state = v_state, last_code = v_code, claimed_by = null, claimed_at = null, claim_expires_at = null,
    updated_at = now()
  where analysis_id = p_analysis_id;
  -- another analysis waiting: start it now rather than at the next minute sweep
  if exists (select 1 from private.analysis_jobs where state = 'QUEUED' and next_attempt_at <= now()) then
    perform private.analysis_kick('NEXT');
  end if;
  return jsonb_build_object('status', v_a.status, 'job_state', v_state, 'code', v_code);
end $$;

-- ================================================================ 6. founder API
/** The staged analyses of a case for the founder's workspace: state only, never content. */
create function public.founder_analysis_jobs(p_case_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_founder();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'analysis_id', j.analysis_id, 'version', a.version, 'stage', j.stage, 'state', j.state, 'code', j.last_code,
      'ui_state', case when j.state = 'COMPLETED' then 'COMPLETED' when j.state = 'FAILED' then 'FAILED'
                       when j.state = 'INTERRUPTED' then 'INTERRUPTED' when j.stage = 'REVIEWER' then 'REVIEWING'
                       when j.state = 'RUNNING' then 'ANALYSING' else 'QUEUED' end,
      'review_only', j.reuses_analyst_of is not null,
      'retry_review_allowed', private.job_review_retry_problem(j.analysis_id) is null,
      'updated_at', j.updated_at) order by a.version desc)
    from private.analysis_jobs j join public.analyses a on a.id = j.analysis_id
    where j.case_id = p_case_id), '[]'::jsonb);
end $$;

/**
 * The founder: a reviewer-only recovery of a failed or interrupted reviewer stage. Creates a NEW analysis version on
 * the same (still current) evidence snapshot that reuses the checkpointed analyst answer, with its own reviewer-only
 * spending reservation (the same limits, budget and price rules as a full reservation). The analyst request is never
 * repeated; the failed analysis and its reservation (HELD if its reviewer usage is unknown) stay as they are.
 */
create function public.founder_retry_review(p_analysis_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_src public.analyses;
  v_j private.analysis_jobs;
  v_case public.cases;
  v_problem text;
  v_cp private.analysis_checkpoints;
  v_src_l private.ai_spend_ledger;
  v_cfg private.ai_spend_config;
  v_am private.ai_model_prices;
  v_rm private.ai_model_prices;
  v_ids text[];
  v_bytes bigint;
  v_found integer;
  v_est jsonb;
  v_res numeric;
  v_version integer;
  v_id uuid;
  v_founder uuid := private.require_founder();
begin
  select * into v_src from public.analyses where id = p_analysis_id;
  if not found then
    perform private.fail('NOT_FOUND', 'analysis not found');
  end if;
  v_case := private.founder_case_for_update(v_src.case_id);
  select * into v_j from private.analysis_jobs where analysis_id = p_analysis_id for update;
  v_problem := private.job_review_retry_problem(p_analysis_id);
  if v_problem is not null then
    perform private.fail(case when v_problem = 'STALE_EVIDENCE' then 'STALE_EVIDENCE' else 'INVALID_STATE' end,
      'a reviewer-only recovery is not possible: ' || v_problem);
  end if;
  if not private.processor_allowed(v_case.business_id, 'ANALYSIS') then
    perform private.fail('PROCESSOR_NOT_APPROVED', 'this business is not cleared for processing by the AI provider');
  end if;
  select * into v_cp from private.analysis_checkpoints where analysis_id = coalesce(v_j.reuses_analyst_of, v_src.id);
  select * into v_src_l from private.ai_spend_ledger where analysis_id = p_analysis_id;
  if not found then
    perform private.fail('NOT_RESERVED', 'the failed analysis has no spending record');
  end if;

  -- the reviewer-only reservation: same switch, prices, limits and budget as a full reservation
  select * into v_cfg from private.ai_spend_config where id for update;
  if not found or not v_cfg.enabled then
    perform private.fail('SPENDING_DISABLED', 'AI spending is disabled');
  end if;
  select * into v_rm from private.ai_model_prices where model = v_src_l.reviewer_model and active;
  if not found then
    perform private.fail('MODEL_NOT_PRICED', 'reviewer model has no active price');
  end if;
  select * into v_am from private.ai_model_prices where model = v_cp.model;
  if not found then
    perform private.fail('MODEL_NOT_PRICED', 'the analyst model of the checkpoint has no price row');
  end if;
  select coalesce(array_agg(e ->> 'id'), '{}') into v_ids from jsonb_array_elements(v_src.evidence_manifest -> 'messages') e;
  select coalesce(sum(octet_length(m.body)), 0), count(*) into v_bytes, v_found
  from public.case_messages m where m.case_id = v_src.case_id and m.id::text = any (v_ids);
  if v_found <> cardinality(v_ids) then
    perform private.fail('VALIDATION', 'evidence snapshot cannot be measured');
  end if;
  if (select count(*) from private.ai_spend_ledger where founder_id = v_founder and created_at > now() - interval '24 hours')
     >= v_cfg.founder_attempts_24h then
    perform private.fail('RATE_LIMITED', format('founder analysis limit reached (%s per 24 hours)', v_cfg.founder_attempts_24h));
  end if;
  if (select count(*) from private.ai_spend_ledger where case_id = v_src.case_id and created_at > now() - interval '24 hours')
     >= v_cfg.case_attempts_24h then
    perform private.fail('RATE_LIMITED', format('case analysis limit reached (%s per 24 hours)', v_cfg.case_attempts_24h));
  end if;
  if (select count(*) from private.ai_spend_ledger where case_id = v_src.case_id) >= v_cfg.case_attempts_total then
    perform private.fail('RATE_LIMITED', format('case analysis limit reached (%s in total)', v_cfg.case_attempts_total));
  end if;
  v_est := private.ai_estimate_usd(v_bytes, cardinality(v_ids), jsonb_array_length(v_src.evidence_manifest -> 'screenshots'), v_am, v_rm, v_cfg);
  v_res := ceil(((v_est ->> 'reviewer_input_bound')::numeric * v_rm.input_usd_per_mtok
                 + v_rm.max_output_tokens * v_rm.output_usd_per_mtok) / 1000000 * 10000) / 10000;
  if v_res > v_cfg.max_reservation_usd then
    perform private.fail('RESERVATION_TOO_LARGE', format('this review could cost up to %s USD (limit %s)', v_res, v_cfg.max_reservation_usd));
  end if;
  if private.ai_committed_usd() + v_res > v_cfg.stop_at_usd then
    perform private.fail('BUDGET_EXCEEDED', 'the spending budget does not allow another review');
  end if;

  -- the new analysis version on the same snapshot
  select coalesce(max(version), 0) + 1 into v_version from public.analyses where case_id = v_case.id;
  insert into public.analyses (case_id, business_id, version, evidence_version, evidence_manifest, prior_state, requested_by)
  values (v_case.id, v_case.business_id, v_version, v_src.evidence_version, v_src.evidence_manifest, v_case.workflow_state, v_founder)
  returning id into v_id;
  update public.cases set workflow_state = 'ANALYZING' where id = v_case.id;
  insert into private.ai_spend_ledger (analysis_id, case_id, business_id, founder_id, analyst_model, reviewer_model,
    analyst_input_bound, analyst_max_output, reviewer_input_bound, reviewer_max_output,
    analyst_in_price, analyst_out_price, reviewer_in_price, reviewer_out_price, reserved_usd, analyst_reused_from)
  values (v_id, v_case.id, v_case.business_id, v_founder, v_cp.model, v_rm.model,
    1, 1, (v_est ->> 'reviewer_input_bound')::integer, v_rm.max_output_tokens,
    0, 0, v_rm.input_usd_per_mtok, v_rm.output_usd_per_mtok, v_res, v_cp.analysis_id);
  insert into private.analysis_jobs (analysis_id, case_id, business_id, stage, state, reuses_analyst_of)
  values (v_id, v_case.id, v_case.business_id, 'REVIEWER', 'QUEUED', v_cp.analysis_id);
  perform private.audit('ANALYSIS_REVIEW_RETRY_STARTED', v_case.id, v_case.business_id, 'FOUNDER', null,
    jsonb_build_object('analysis_id', v_id, 'version', v_version, 'failed_analysis_id', p_analysis_id,
                       'reuses_analyst_of', v_cp.analysis_id, 'evidence_version', v_src.evidence_version));
  perform private.audit('AI_SPEND_RESERVED', v_case.id, v_case.business_id, 'FOUNDER', null,
    jsonb_build_object('analysis_id', v_id, 'reserved_usd', v_res, 'reviewer_model', v_rm.model, 'review_only', true));
  perform private.analysis_kick('REVIEW_RETRY');
  return v_id;
end $$;

-- ================================================================ 7. privileges
revoke all on function private.job_code(text), private.job_stage_dispatched(uuid, text), private.job_record_error(uuid, text),
  private.job_stop(uuid, text), private.job_for_fence(uuid, bigint), private.analysis_kick(text), private.analysis_expire_claims(),
  private.analysis_queue_cleanup(), private.analysis_tick(), private.job_review_retry_problem(uuid), private.tg_checkpoint_immutable()
  from public, anon, authenticated, service_role;
revoke all on function public.internal_job_enqueue(uuid), public.internal_worker_redeem(text), public.internal_job_claim(text),
  public.internal_job_dispatch(uuid, bigint, text), public.internal_job_defer(uuid, bigint, integer, text),
  public.internal_job_checkpoint(uuid, bigint, jsonb, timestamptz, text, text), public.internal_job_checkpoint_read(uuid, bigint),
  public.internal_job_finish(uuid, bigint, text, public.analysis_status, text, text, jsonb, public.classification, text, jsonb, integer, integer, numeric, text),
  public.founder_analysis_jobs(uuid), public.founder_retry_review(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.internal_job_enqueue(uuid), public.internal_worker_redeem(text), public.internal_job_claim(text),
  public.internal_job_dispatch(uuid, bigint, text), public.internal_job_defer(uuid, bigint, integer, text),
  public.internal_job_checkpoint(uuid, bigint, jsonb, timestamptz, text, text), public.internal_job_checkpoint_read(uuid, bigint),
  public.internal_job_finish(uuid, bigint, text, public.analysis_status, text, text, jsonb, public.classification, text, jsonb, integer, integer, numeric, text)
  to service_role;
grant execute on function public.founder_analysis_jobs(uuid), public.founder_retry_review(uuid) to authenticated;

do $postcheck$
declare v_problems text[] := array[]::text[];
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'private' and c.relname in ('analysis_jobs', 'analysis_checkpoints', 'analysis_worker_tokens', 'analysis_worker_config')
               and (not c.relrowsecurity or has_table_privilege('authenticated', c.oid, 'SELECT') or has_table_privilege('anon', c.oid, 'SELECT')
                    or has_table_privilege('service_role', c.oid, 'SELECT'))) then
    v_problems := v_problems || 'a staged-analysis table is readable by an API role or lacks RLS'::text;
  end if;
  if (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'private' and c.relname in ('analysis_jobs', 'analysis_checkpoints', 'analysis_worker_tokens', 'analysis_worker_config')) <> 4 then
    v_problems := v_problems || 'tables missing'::text;
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'private' and p.proname in ('job_code', 'job_stage_dispatched', 'job_record_error', 'job_stop', 'job_for_fence', 'analysis_kick',
                   'analysis_expire_claims', 'analysis_queue_cleanup', 'analysis_tick', 'job_review_retry_problem', 'tg_checkpoint_immutable')
               and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or has_function_privilege('anon', p.oid, 'EXECUTE')
                    or has_function_privilege('service_role', p.oid, 'EXECUTE'))) then
    v_problems := v_problems || 'an internal staged-analysis function is callable by an API role'::text;
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname like 'internal_job_%'
               and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or has_function_privilege('anon', p.oid, 'EXECUTE')
                    or not has_function_privilege('service_role', p.oid, 'EXECUTE')))
     or has_function_privilege('authenticated', 'public.internal_worker_redeem(text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.founder_retry_review(uuid)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.founder_analysis_jobs(uuid)', 'EXECUTE') then
    v_problems := v_problems || 'staged-analysis API privileges'::text;
  end if;
  if position('SPENDING_DISABLED' in pg_get_functiondef('public.internal_ai_dispatch(uuid, text)'::regprocedure)) = 0
     or position('rre.fenced_dispatch' in pg_get_functiondef('public.internal_ai_dispatch(uuid, text)'::regprocedure)) = 0 then
    v_problems := v_problems || 'the dispatch record lacks the global stop or the fence'::text;
  end if;
  if (select kick_enabled or worker_url is not null from private.analysis_worker_config where id) then
    v_problems := v_problems || 'the worker kick must stay OFF until the schedule step'::text;
  end if;
  if exists (select 1 from pg_constraint where conrelid = 'private.ai_spend_ledger'::regclass
             and pg_get_constraintdef(oid) = 'CHECK (((reviewer_dispatched_at IS NULL) OR (analyst_dispatched_at IS NOT NULL)))')
     or not exists (select 1 from pg_constraint where conrelid = 'private.ai_spend_ledger'::regclass and conname = 'ai_spend_ledger_reviewer_after_analyst') then
    v_problems := v_problems || 'ledger constraint'::text;
  end if;
  if (select enabled from private.ai_spend_config where id) or (select enabled from private.extraction_spend_config where id = 1) then
    v_problems := v_problems || 'spending must stay OFF'::text;
  end if;
  if exists (
       select 1 from rre_3c_before b join (
         select 'case_transcripts' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.case_transcripts x
         union all select 'case_transcript_heads' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.case_transcript_heads x
         union all select 'case_messages' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.case_messages x
         union all select 'analyses' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.analyses x
         union all select 'ai_spend_ledger' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.ai_spend_ledger x
         union all select 'ai_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.ai_spend_config x
         union all select 'ai_model_prices' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.ai_model_prices x
         union all select 'extraction_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from private.extraction_spend_config x
         union all select 'screenshot_extraction_images' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.screenshot_extraction_images x
         union all select 'cases' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.cases x
         union all select 'contact_restrictions' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.contact_restrictions x
       ) a on a.t = b.t
       where a.n <> b.n or a.h <> b.h) then
    v_problems := v_problems || 'existing data changed'::text;
  end if;
  if array_length(v_problems, 1) > 0 then
    raise exception 'DEPLOYMENT ROLLED BACK (nothing changed): %', array_to_string(v_problems, '; ');
  end if;
  raise notice 'Self-check passed: staged-analysis queue, fences, checkpoints and global stop installed; worker kick OFF; nothing scheduled; spending OFF; transcripts, messages, analyses, cases, restrictions, prices and every spending record (HELD included) unchanged.';
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '3C', 'migrations', jsonb_build_array(
  jsonb_build_object('file', '20261205120000_stage3c_staged_analysis.sql', 'sha256', 'b66bcbfdb2329ffe2710bff8bd968535dd1f56a0fb2814d0f07a40f8f3eda664'))));

commit;
