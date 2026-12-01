-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3A DEPLOYMENT (single transaction)
-- GENERATED FILE — do not edit. Rebuild: supabase/scripts/build-deploy-3a.sh
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query, ONLY after separate approval.
-- Adds screenshot intelligence (Revision 2): privacy gate (businesses.data_class, processor approvals — none
-- approved), screenshot ownership, extraction jobs and checkpoints, separate extraction spending (OFF, USD 0),
-- provider-wide lease and request scheduling shared with the analysis, immutable transcripts with an atomic
-- confirmation, evidence manifest v3, and the analysis refusals TRANSCRIPT_NOT_CONFIRMED / PROCESSOR_NOT_APPROVED.
-- AFTER IT: the founder must classify the synthetic test business (founder_set_business_data_class … 'SYNTHETIC')
-- before its next analysis — every existing business starts UNCLASSIFIED and is refused (fail closed).
-- Deploy the analyze-case function (Stage 3A code) only AFTER this file; the function needs the lease functions.
-- All-or-nothing. Contains no credentials. Refuses, changing nothing, if already applied or a prerequisite is missing.
-- Undo: deploy/stage3a_rollback.sql (keeps every transcript, message, analysis and refusal).
-- Check: deploy/stage3a_verify.sql.
--
-- Source migration (sha256):
--   20261202120000_stage3a_screenshot_extraction.sql  346af766a38a3895e4911d364634db929b98ebb0ce371e4d7aca76701958417b
-- ===================================================================

begin;

-- ===================================================================
-- PREFLIGHT — refuses (and changes nothing) unless Stage 3A is not yet applied and every prerequisite
-- (Stage 2A-1 … 2B-1) is present. Records the row count of every existing public/private table, so the
-- self-check can prove no existing record was added or removed by the migration.
-- ===================================================================
do $preflight$
begin
  if to_regclass('public.case_transcripts') is not null or to_regclass('private.provider_capacity') is not null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3A objects already exist (already applied?).';
  end if;
  if to_regprocedure('public.internal_reserve_ai_spend(uuid, text, text)') is null
     or to_regprocedure('private.evidence_manifest(uuid, integer)') is null
     or to_regprocedure('public.founder_start_analysis(uuid)') is null
     or (select count(*) from pg_constraint where conname in ('approvals_no_seller_slot', 'client_recommendations_no_seller_slot')) <> 2
     or to_regclass('public.case_screenshots') is null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): a prerequisite (Stage 2A-1 … 2B-1) is missing.';
  end if;
  if not (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): role % cannot bypass RLS', current_user;
  end if;
  if exists (select 1 from public.analyses where status = 'PENDING') then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): an analysis is in progress; deploy when none is running.';
  end if;
  perform set_config('rre.counts_before', (
    select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text,
      ';' order by t.table_schema, t.table_name)
    from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'), true);
end
$preflight$;

-- >>>>>>>>>>>>>>>>>>>> BEGIN MIGRATION 20261202120000_stage3a_screenshot_extraction.sql >>>>>>>>>>>>>>>>>>>>
-- Stage 3A — screenshot intelligence (Revision 2, architect-approved design baseline).
--
-- Adds, without changing any analysis prompt:
--   1. Privacy gate (fail closed): businesses.data_class + private.processor_approvals. Extraction AND analysis
--      refuse any business that is not SYNTHETIC unless the processor is approved for real data (none is).
--   2. Screenshot ownership: cases.screenshot_owner_role (business sets it in DRAFT).
--   3. Extraction jobs with durable per-image checkpoints and atomic claims (one claimed image per job; a claim
--      older than its TTL becomes INTERRUPTED with its worst case HELD and is never re-sent automatically).
--   4. Separate extraction spending: disabled by default, monthly allowance 0, per-business daily cap, per-case
--      job limit, reservation from the provider's token estimate checked before every paid request, post-request
--      overrun check that stops the job.
--   5. Provider-wide capacity shared with the psychological analysis: one owner at a time (lease) and a request
--      scheduler admitting at most `rpm` request starts per rolling window (token estimates included), with
--      quiet-start admission for analysis and a starvation guard.
--   6. Immutable transcript versions + a head pointer; one-transaction confirmation that writes the confirmed
--      version, the transcript message (existing kind PASTED_CONVERSATION, origin CONFIRMED_TRANSCRIPT), bumps
--      the evidence version and moves the head.
--   7. Evidence manifest v3 for screenshot cases (only the head's transcript message is model input; screenshots
--      become provenance); founder_start_analysis refuses TRANSCRIPT_NOT_CONFIRMED and PROCESSOR_NOT_APPROVED.
--   8. Case-scoped screenshot viewing for business members (authorisation + audit; signing is done by the
--      screenshot-view function with a fixed short expiry).
-- Rollback: supabase/deploy/stage3a_rollback.sql (keeps every transcript, message, analysis and refusal).

-- ================================================================ 1. privacy gate
alter table public.businesses add column data_class text not null default 'UNCLASSIFIED'
  check (data_class in ('SYNTHETIC', 'REAL', 'UNCLASSIFIED'));

create table private.processor_approvals (
  provider text not null check (provider in ('kimi')),
  purpose text not null check (purpose in ('ANALYSIS', 'EXTRACTION')),
  real_data_approved boolean not null default false,
  reference text check (reference is null or char_length(reference) <= 500),
  approved_by uuid,
  approved_at timestamptz,
  primary key (provider, purpose),
  check (not real_data_approved or (reference is not null and approved_by is not null and approved_at is not null))
);
insert into private.processor_approvals (provider, purpose) values ('kimi', 'ANALYSIS'), ('kimi', 'EXTRACTION');

create function private.processor_allowed(p_business_id uuid, p_purpose text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select case b.data_class
                            when 'SYNTHETIC' then true
                            when 'REAL' then coalesce((select a.real_data_approved from private.processor_approvals a
                                                       where a.provider = 'kimi' and a.purpose = p_purpose), false)
                            else false end
                   from public.businesses b where b.id = p_business_id), false)
$$;

create function public.founder_set_business_data_class(p_business_id uuid, p_class text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
begin
  perform private.require_founder();
  if p_class is null or p_class not in ('SYNTHETIC', 'REAL', 'UNCLASSIFIED') then
    perform private.fail('VALIDATION', 'data class must be SYNTHETIC, REAL or UNCLASSIFIED');
  end if;
  select data_class into v_old from public.businesses where id = p_business_id for update;
  if not found then
    perform private.fail('NOT_FOUND', 'business not found');
  end if;
  update public.businesses set data_class = p_class where id = p_business_id;
  perform private.audit('BUSINESS_DATA_CLASS_SET', null, p_business_id, 'FOUNDER', null,
    jsonb_build_object('from', v_old, 'to', p_class));
end $$;

-- ================================================================ 2. screenshot ownership
alter table public.cases add column screenshot_owner_role text
  check (screenshot_owner_role is null or screenshot_owner_role in ('SELLER', 'PROSPECT', 'UNKNOWN'));

create function public.client_set_screenshot_owner_role(p_case_id uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.client_case_for_update(p_case_id);
begin
  if v_case.conversation_source <> 'SCREENSHOTS' then
    perform private.fail('VALIDATION', 'only screenshot cases have a screenshot owner');
  end if;
  if v_case.workflow_state <> 'DRAFT' then
    perform private.fail('INVALID_STATE', 'the screenshot owner can only be set before submission');
  end if;
  if p_role is null or p_role not in ('SELLER', 'PROSPECT', 'UNKNOWN') then
    perform private.fail('VALIDATION', 'owner must be SELLER, PROSPECT or UNKNOWN');
  end if;
  update public.cases set screenshot_owner_role = p_role where id = v_case.id;
  perform private.audit('SCREENSHOT_OWNER_SET', v_case.id, v_case.business_id, 'CLIENT', 'Screenshot owner set',
    jsonb_build_object('owner_role', p_role));
end $$;

-- ================================================================ 3. extraction configuration (off by default)
create table private.extraction_spend_config (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default false,
  model text not null default 'kimi-k3' check (model = 'kimi-k3'),
  prompt_version text not null default 'rre-extract-v0.2' check (prompt_version = 'rre-extract-v0.2'),
  input_usd_per_mtok numeric(10, 4) not null default 3 check (input_usd_per_mtok > 0),
  output_usd_per_mtok numeric(10, 4) not null default 15 check (output_usd_per_mtok > 0),
  max_output_tokens integer not null default 3000 check (max_output_tokens between 256 and 8000),
  input_margin numeric(6, 3) not null default 1.10 check (input_margin >= 1),
  input_extra_tokens integer not null default 512 check (input_extra_tokens >= 400),
  max_estimate_tokens integer not null default 6200 check (max_estimate_tokens between 1000 and 20000),
  monthly_allowance_usd numeric(10, 4) not null default 0 check (monthly_allowance_usd >= 0),
  per_business_daily_usd numeric(10, 4) not null default 1.00 check (per_business_daily_usd >= 0),
  per_case_jobs_per_day integer not null default 2 check (per_case_jobs_per_day between 1 and 10),
  claim_ttl_seconds integer not null default 180 check (claim_ttl_seconds between 120 and 900),
  updated_at timestamptz not null default now()
);
insert into private.extraction_spend_config (id) values (1);

-- ================================================================ 4. jobs and per-image checkpoints
create table public.screenshot_extraction_jobs (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  business_id uuid not null,
  run_no integer not null check (run_no >= 1),
  idempotency_key uuid not null,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'COMPLETE', 'STOPPED')),
  stop_reason text check (stop_reason is null or char_length(stop_reason) <= 200),
  owner_role text not null check (owner_role in ('SELLER', 'PROSPECT', 'UNKNOWN')),
  image_manifest jsonb not null,
  model text not null,
  prompt_version text not null,
  requested_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  -- job-level budget gate: the aggregate worst case of the MEASURED token estimates, checked before any paid request
  budget_checked_at timestamptz,
  budget_worst_case_usd numeric(12, 6) check (budget_worst_case_usd is null or budget_worst_case_usd >= 0),
  foreign key (case_id, business_id) references public.cases (id, business_id) on delete cascade,
  unique (case_id, idempotency_key),
  unique (case_id, run_no)
);
create unique index screenshot_extraction_jobs_one_active on public.screenshot_extraction_jobs (case_id) where status = 'ACTIVE';

create table public.screenshot_extraction_images (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.screenshot_extraction_jobs (id) on delete cascade,
  case_id uuid not null,
  business_id uuid not null,
  screenshot_id uuid not null,
  position integer not null check (position between 1 and 10),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  attempt integer not null default 1 check (attempt between 1 and 2),
  state text not null default 'PENDING'
    check (state in ('PENDING', 'CLAIMED', 'DONE', 'FAILED', 'INTERRUPTED', 'ACCEPTED_FAILED', 'SUPERSEDED')),
  claimed_by text check (claimed_by is null or char_length(claimed_by) <= 100),
  claimed_at timestamptz,
  estimate_tokens integer check (estimate_tokens is null or estimate_tokens > 0),
  -- measured before ANY paid request of the job (0 = this image will not be sent: its file check failed)
  preflight_estimate integer check (preflight_estimate is null or preflight_estimate >= 0),
  input_bound integer check (input_bound is null or input_bound > 0),
  reserved_usd numeric(12, 6) not null default 0 check (reserved_usd >= 0),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  cost_usd numeric(12, 6) check (cost_usd is null or cost_usd >= 0),
  held_usd numeric(12, 6) not null default 0 check (held_usd >= 0),
  overrun boolean not null default false,
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  request_id text check (request_id is null or char_length(request_id) <= 200),
  error_code text check (error_code is null or error_code ~ '^[A-Z0-9_]{1,80}$'),
  reconciled_note text check (reconciled_note is null or char_length(reconciled_note) <= 500),
  -- set immediately BEFORE the paid request is sent; a claim without it never reached the provider
  dispatched_at timestamptz,
  -- times this image went back to PENDING without any paid request (scheduling refusal, deadline, expired claim)
  release_count integer not null default 0 check (release_count between 0 and 6),
  -- SHA-256 of the raw answer, kept after the answer text is deleted under retention (provenance)
  answer_sha256 text check (answer_sha256 is null or answer_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  foreign key (case_id, business_id) references public.cases (id, business_id) on delete cascade,
  unique (job_id, position, attempt)
);
create unique index screenshot_extraction_images_one_claim on public.screenshot_extraction_images (job_id) where state = 'CLAIMED';
create index screenshot_extraction_images_spend_idx on public.screenshot_extraction_images (claimed_at, business_id);

-- Raw model answers: founder/service only, never exposed through the API to businesses.
create table private.screenshot_extraction_raw (
  image_id uuid primary key references public.screenshot_extraction_images (id) on delete cascade,
  raw_answer text not null check (char_length(raw_answer) <= 200000),
  raw_sha256 text not null check (raw_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

-- ================================================================ 5. extraction spending
-- Committed = settled cost + held worst cases + reservations of in-flight claims, over a period.
create function private.extraction_committed_usd(p_since timestamptz, p_business_id uuid default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(coalesce(i.cost_usd, 0) + i.held_usd + case when i.state = 'CLAIMED' then i.reserved_usd else 0 end), 0)
  from public.screenshot_extraction_images i
  where i.claimed_at >= p_since and (p_business_id is null or i.business_id = p_business_id)
$$;

create function private.extraction_image_reservation(p_estimate integer) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'input_bound', ceil(p_estimate * c.input_margin)::integer + c.input_extra_tokens,
    'max_output_tokens', c.max_output_tokens,
    'reserved_usd', round(((ceil(p_estimate * c.input_margin) + c.input_extra_tokens) * c.input_usd_per_mtok
                           + c.max_output_tokens * c.output_usd_per_mtok) / 1000000.0, 6))
  from private.extraction_spend_config c where c.id = 1
$$;

-- ================================================================ 6. provider capacity (shared with analysis)
create table private.provider_capacity (
  provider text primary key check (provider in ('kimi')),
  rpm integer not null check (rpm between 1 and 1000),
  window_seconds integer not null check (window_seconds between 10 and 600),
  min_gap_ms integer not null check (min_gap_ms between 0 and 60000),
  holder_kind text check (holder_kind is null or holder_kind in ('ANALYSIS', 'EXTRACTION')),
  holder_id text check (holder_id is null or char_length(holder_id) <= 100),
  lease_expires_at timestamptz,
  analysis_waiting_since timestamptz
);
insert into private.provider_capacity (provider, rpm, window_seconds, min_gap_ms) values ('kimi', 3, 60, 1000);

create table private.provider_request_log (
  id bigint generated always as identity primary key,
  provider text not null,
  started_at timestamptz not null,
  holder_kind text not null,
  holder_id text not null,
  purpose text not null check (purpose in ('ESTIMATE', 'GENERATE'))
);
create index provider_request_log_idx on private.provider_request_log (provider, started_at desc);

create function private.require_service() returns void
language plpgsql stable set search_path = '' as $$
begin
  if coalesce((select auth.jwt()) ->> 'role', '') <> 'service_role' then
    perform private.fail('FORBIDDEN', 'service role required');
  end if;
end $$;

-- Exclusive ownership. Analysis needs a quiet window (no request start in the last window) so its four scheduled
-- requests fit its deadline; while an analysis waits, extraction may not take the lease (starvation guard).
create function public.internal_acquire_provider_owner(p_provider text, p_kind text, p_holder text, p_ttl_seconds integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cap private.provider_capacity;
  v_now timestamptz := clock_timestamp();
  v_last timestamptz;
begin
  perform private.require_service();
  if p_kind not in ('ANALYSIS', 'EXTRACTION') or p_holder is null or char_length(p_holder) > 100
     or p_ttl_seconds is null or p_ttl_seconds not between 30 and 300 then
    perform private.fail('VALIDATION', 'invalid lease request');
  end if;
  select * into v_cap from private.provider_capacity where provider = p_provider for update;
  if not found then
    perform private.fail('NOT_FOUND', 'unknown provider');
  end if;
  if v_cap.holder_id is not null and v_cap.lease_expires_at > v_now and v_cap.holder_id <> p_holder then
    if p_kind = 'ANALYSIS' and v_cap.analysis_waiting_since is null then
      update private.provider_capacity set analysis_waiting_since = v_now where provider = p_provider;
    end if;
    return jsonb_build_object('granted', false, 'code', 'PROVIDER_BUSY',
      'retry_after_ms', greatest(1000, ceil(extract(epoch from (v_cap.lease_expires_at - v_now)) * 1000)::bigint));
  end if;
  select max(started_at) into v_last from private.provider_request_log where provider = p_provider;
  if p_kind = 'ANALYSIS' and v_last is not null and v_last > v_now - make_interval(secs => v_cap.window_seconds) then
    update private.provider_capacity set analysis_waiting_since = coalesce(analysis_waiting_since, v_now),
      holder_kind = null, holder_id = null, lease_expires_at = null where provider = p_provider;
    return jsonb_build_object('granted', false, 'code', 'PROVIDER_BUSY',
      'retry_after_ms', greatest(1000, ceil(extract(epoch from (v_last + make_interval(secs => v_cap.window_seconds) - v_now)) * 1000)::bigint));
  end if;
  if p_kind = 'EXTRACTION' and v_cap.analysis_waiting_since is not null and v_cap.analysis_waiting_since > v_now - interval '3 minutes' then
    return jsonb_build_object('granted', false, 'code', 'ANALYSIS_WAITING', 'retry_after_ms', 30000);
  end if;
  update private.provider_capacity set holder_kind = p_kind, holder_id = p_holder,
    lease_expires_at = v_now + make_interval(secs => p_ttl_seconds),
    analysis_waiting_since = case when p_kind = 'ANALYSIS' then null else analysis_waiting_since end
  where provider = p_provider;
  return jsonb_build_object('granted', true, 'expires_at', v_now + make_interval(secs => p_ttl_seconds));
end $$;

create function public.internal_release_provider_owner(p_provider text, p_holder text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_service();
  update private.provider_capacity set holder_kind = null, holder_id = null, lease_expires_at = null
  where provider = p_provider and holder_id = p_holder;
end $$;

-- Every provider request start (estimates included) is admitted here and logged BEFORE it is sent.
create function public.internal_schedule_provider_request(p_provider text, p_holder text, p_purpose text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_cap private.provider_capacity;
  v_now timestamptz := clock_timestamp();
  v_starts timestamptz[];
  v_n integer;
  v_wait_ms bigint := 0;
begin
  perform private.require_service();
  if p_purpose not in ('ESTIMATE', 'GENERATE') then
    perform private.fail('VALIDATION', 'purpose must be ESTIMATE or GENERATE');
  end if;
  select * into v_cap from private.provider_capacity where provider = p_provider for update;
  if not found then
    perform private.fail('NOT_FOUND', 'unknown provider');
  end if;
  if v_cap.holder_id is distinct from p_holder or v_cap.lease_expires_at is null or v_cap.lease_expires_at <= v_now then
    perform private.fail('LEASE_NOT_HELD', 'the caller does not own the provider lease');
  end if;
  select coalesce(array_agg(started_at order by started_at), '{}') into v_starts
  from private.provider_request_log
  where provider = p_provider and started_at > v_now - make_interval(secs => v_cap.window_seconds);
  v_n := coalesce(array_length(v_starts, 1), 0);
  if v_n >= v_cap.rpm then
    -- the start that must leave the window before another may begin
    v_wait_ms := ceil(extract(epoch from (v_starts[v_n - v_cap.rpm + 1] + make_interval(secs => v_cap.window_seconds) - v_now)) * 1000)::bigint + 1;
  end if;
  if v_n > 0 then
    v_wait_ms := greatest(v_wait_ms, ceil(extract(epoch from (v_starts[v_n] + make_interval(secs => v_cap.min_gap_ms / 1000.0) - v_now)) * 1000)::bigint);
  end if;
  if v_wait_ms > 0 then
    return jsonb_build_object('granted', false, 'wait_ms', v_wait_ms);
  end if;
  insert into private.provider_request_log (provider, started_at, holder_kind, holder_id, purpose)
  values (p_provider, v_now, v_cap.holder_kind, p_holder, p_purpose);
  return jsonb_build_object('granted', true, 'started_at', v_now);
end $$;

-- ================================================================ 7. extraction RPCs
create function public.founder_request_extraction(p_case_id uuid, p_idempotency_key uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.founder_case_for_update(p_case_id);
  v_cfg private.extraction_spend_config;
  v_job public.screenshot_extraction_jobs;
  v_manifest jsonb;
  v_n integer;
  v_max_each numeric;
  v_month numeric;
  v_day numeric;
  v_run integer;
begin
  if p_idempotency_key is null then
    perform private.fail('VALIDATION', 'idempotency key required');
  end if;
  select * into v_job from public.screenshot_extraction_jobs where case_id = v_case.id and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('job_id', v_job.id, 'status', v_job.status, 'replayed', true);
  end if;
  select * into v_cfg from private.extraction_spend_config where id = 1;
  if not v_cfg.enabled then
    perform private.fail('EXTRACTION_DISABLED', 'screenshot extraction is switched off');
  end if;
  if not private.processor_allowed(v_case.business_id, 'EXTRACTION') then
    perform private.fail('PROCESSOR_NOT_APPROVED', 'this business is not cleared for processing by the AI provider');
  end if;
  if v_case.conversation_source <> 'SCREENSHOTS' then
    perform private.fail('VALIDATION', 'not a screenshot case');
  end if;
  if v_case.workflow_state not in ('SUBMITTED', 'AWAITING_ADMIN_REVIEW', 'PROSPECT_REPLIED', 'REANALYZING') then
    perform private.fail('INVALID_STATE', 'screenshots can be read only for a submitted case that is not being analysed');
  end if;
  if v_case.screenshot_owner_role is null then
    perform private.fail('OWNER_ROLE_REQUIRED', 'the business has not said whose phone took the screenshots');
  end if;
  if exists (select 1 from public.screenshot_extraction_jobs where case_id = v_case.id and status = 'ACTIVE') then
    perform private.fail('JOB_ALREADY_ACTIVE', 'an extraction is already running for this case');
  end if;
  if (select count(*) from public.screenshot_extraction_jobs where case_id = v_case.id and created_at > now() - interval '24 hours') >= v_cfg.per_case_jobs_per_day then
    perform private.fail('RATE_LIMITED', 'too many extraction runs for this case today');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('screenshot_id', s.id, 'position', s.position, 'sha256', s.sha256,
                                               'mime_type', s.mime_type, 'storage_path', s.storage_path) order by s.position), '[]'::jsonb),
         count(*)
    into v_manifest, v_n
  from public.case_screenshots s where s.case_id = v_case.id and s.file_deleted_at is null;
  if v_n = 0 then
    perform private.fail('INSUFFICIENT_EVIDENCE', 'no stored screenshots');
  end if;
  -- coarse check here; the BINDING check is the job budget gate (internal_check_job_budget): the aggregate worst
  -- case of the MEASURED token estimates must fit before any paid request of the job is allowed
  v_max_each := (private.extraction_image_reservation(v_cfg.max_estimate_tokens) ->> 'reserved_usd')::numeric;
  v_month := private.extraction_committed_usd(date_trunc('month', now()));
  v_day := private.extraction_committed_usd(now() - interval '24 hours', v_case.business_id);
  if v_cfg.monthly_allowance_usd - v_month < (private.extraction_image_reservation(1000) ->> 'reserved_usd')::numeric then
    perform private.fail('BUDGET_EXCEEDED', format('monthly extraction allowance: committed %s of %s; not even one screenshot fits',
      v_month, v_cfg.monthly_allowance_usd));
  end if;
  if v_cfg.per_business_daily_usd - v_day < (private.extraction_image_reservation(1000) ->> 'reserved_usd')::numeric then
    perform private.fail('BUDGET_EXCEEDED', 'daily extraction limit for this business');
  end if;
  select coalesce(max(run_no), 0) + 1 into v_run from public.screenshot_extraction_jobs where case_id = v_case.id;
  insert into public.screenshot_extraction_jobs (case_id, business_id, run_no, idempotency_key, owner_role, image_manifest, model, prompt_version, requested_by)
  values (v_case.id, v_case.business_id, v_run, p_idempotency_key, v_case.screenshot_owner_role, v_manifest, v_cfg.model, v_cfg.prompt_version, (select auth.uid()))
  returning * into v_job;
  insert into public.screenshot_extraction_images (job_id, case_id, business_id, screenshot_id, position, sha256)
  select v_job.id, v_case.id, v_case.business_id, (e ->> 'screenshot_id')::uuid, (e ->> 'position')::integer, e ->> 'sha256'
  from jsonb_array_elements(v_manifest) e;
  perform private.audit('EXTRACTION_REQUESTED', v_case.id, v_case.business_id, 'FOUNDER', null,
    jsonb_build_object('job_id', v_job.id, 'run_no', v_run, 'images', v_n, 'model', v_cfg.model, 'prompt_version', v_cfg.prompt_version));
  return jsonb_build_object('job_id', v_job.id, 'status', 'ACTIVE', 'images', v_n, 'replayed', false);
end $$;

create function private.extraction_finish_job_if_done(p_job_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.screenshot_extraction_jobs j set status = 'COMPLETE', finished_at = now()
  where j.id = p_job_id and j.status = 'ACTIVE'
    and not exists (select 1 from public.screenshot_extraction_images i where i.job_id = p_job_id and i.state in ('PENDING', 'CLAIMED'));
end $$;

-- Atomic claim of the next image. Expires stale claims first (INTERRUPTED, worst case HELD; never re-sent).
create function public.internal_claim_extraction_image(p_job_id uuid, p_invocation text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_job public.screenshot_extraction_jobs;
  v_cfg private.extraction_spend_config;
  v_img public.screenshot_extraction_images;
  v_shot public.case_screenshots;
begin
  perform private.require_service();
  if p_invocation is null or char_length(p_invocation) not between 8 and 100 then
    perform private.fail('VALIDATION', 'invocation id required');
  end if;
  select * into v_job from public.screenshot_extraction_jobs where id = p_job_id for update;
  if not found then
    perform private.fail('NOT_FOUND', 'job not found');
  end if;
  select * into v_cfg from private.extraction_spend_config where id = 1;
  -- an expired claim that never dispatched a paid request goes back to PENDING (nothing to hold, retry not used);
  -- one that did dispatch is INTERRUPTED with its worst case HELD and is never re-sent automatically
  update public.screenshot_extraction_images set
    state = case when dispatched_at is null then (case when release_count >= 5 then 'FAILED' else 'PENDING' end) else 'INTERRUPTED' end,
    held_usd = case when dispatched_at is null then 0 else reserved_usd end,
    reserved_usd = case when dispatched_at is null then 0 else reserved_usd end,
    release_count = case when dispatched_at is null then release_count + 1 else release_count end,
    error_code = case when dispatched_at is null then (case when release_count >= 5 then 'SCHEDULING_EXHAUSTED' else null end) else 'CLAIM_EXPIRED' end,
    claimed_by = null, claimed_at = case when dispatched_at is null then null else claimed_at end,
    finished_at = case when dispatched_at is null and release_count < 5 then null else now() end
  where job_id = p_job_id and state = 'CLAIMED' and claimed_at < now() - make_interval(secs => v_cfg.claim_ttl_seconds);
  if v_job.status <> 'ACTIVE' then
    return jsonb_build_object('done', true, 'status', v_job.status);
  end if;
  if not v_cfg.enabled then
    return jsonb_build_object('refused', 'EXTRACTION_DISABLED');
  end if;
  if not private.processor_allowed(v_job.business_id, 'EXTRACTION') then
    return jsonb_build_object('refused', 'PROCESSOR_NOT_APPROVED');
  end if;
  if exists (select 1 from public.screenshot_extraction_images where job_id = p_job_id and state = 'CLAIMED') then
    return jsonb_build_object('busy', true);
  end if;
  -- no image may be claimed (so no paid request sent) before the job budget gate passed on measured estimates
  if v_job.budget_checked_at is null then
    return jsonb_build_object('refused', 'BUDGET_NOT_CHECKED');
  end if;
  select * into v_img from public.screenshot_extraction_images
  where job_id = p_job_id and state = 'PENDING' order by position, attempt limit 1 for update;
  if not found then
    perform private.extraction_finish_job_if_done(p_job_id);
    return jsonb_build_object('done', true, 'status', (select status from public.screenshot_extraction_jobs where id = p_job_id));
  end if;
  update public.screenshot_extraction_images set state = 'CLAIMED', claimed_by = p_invocation, claimed_at = now()
  where id = v_img.id;
  select * into v_shot from public.case_screenshots where id = v_img.screenshot_id;
  return jsonb_build_object('image_id', v_img.id, 'position', v_img.position, 'attempt', v_img.attempt,
    'sha256', v_img.sha256, 'storage_path', v_shot.storage_path, 'mime_type', v_shot.mime_type,
    'file_deleted', v_shot.file_deleted_at is not null or v_shot.id is null,
    'case_id', v_job.case_id, 'business_id', v_job.business_id, 'owner_role', v_job.owner_role,
    'model', v_job.model, 'prompt_version', v_job.prompt_version, 'preflight_estimate', v_img.preflight_estimate);
end $$;

-- ================================================================ job budget gate (measured estimates, before any paid request)
-- 1. the images still to read, with what the step needs to measure their token estimates (free provider requests)
create function public.internal_job_estimate_targets(p_job_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_job public.screenshot_extraction_jobs;
  v_cfg private.extraction_spend_config;
begin
  perform private.require_service();
  select * into v_job from public.screenshot_extraction_jobs where id = p_job_id;
  if not found then perform private.fail('NOT_FOUND', 'job not found'); end if;
  if v_job.budget_checked_at is not null or v_job.status <> 'ACTIVE' then
    return jsonb_build_object('checked', v_job.budget_checked_at is not null, 'status', v_job.status, 'images', '[]'::jsonb);
  end if;
  select * into v_cfg from private.extraction_spend_config where id = 1;
  if not v_cfg.enabled then return jsonb_build_object('refused', 'EXTRACTION_DISABLED'); end if;
  if not private.processor_allowed(v_job.business_id, 'EXTRACTION') then return jsonb_build_object('refused', 'PROCESSOR_NOT_APPROVED'); end if;
  return jsonb_build_object('checked', false, 'status', v_job.status, 'images', coalesce((
    select jsonb_agg(jsonb_build_object('image_id', i.id, 'position', i.position, 'sha256', i.sha256, 'storage_path', s.storage_path,
             'mime_type', s.mime_type, 'file_deleted', s.file_deleted_at is not null or s.id is null,
             'case_id', v_job.case_id, 'business_id', v_job.business_id, 'owner_role', v_job.owner_role) order by i.position)
    from public.screenshot_extraction_images i left join public.case_screenshots s on s.id = i.screenshot_id
    where i.job_id = p_job_id and i.state = 'PENDING' and i.preflight_estimate is null), '[]'::jsonb));
end $$;

-- 2. one measured estimate (once per image; 0 = the image will not be sent because its file check failed)
create function public.internal_record_preflight_estimate(p_image_id uuid, p_estimate integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images;
begin
  perform private.require_service();
  if p_estimate is null or p_estimate < 0 or p_estimate > 1000000 then perform private.fail('VALIDATION', 'estimate'); end if;
  select * into v_img from public.screenshot_extraction_images where id = p_image_id for update;
  if not found then perform private.fail('NOT_FOUND', 'image not found'); end if;
  if v_img.state <> 'PENDING' or exists (select 1 from public.screenshot_extraction_jobs where id = v_img.job_id and budget_checked_at is not null) then
    perform private.fail('INVALID_STATE', 'the job budget was already checked');
  end if;
  update public.screenshot_extraction_images set preflight_estimate = coalesce(preflight_estimate, p_estimate) where id = p_image_id;
  return jsonb_build_object('recorded', true);
end $$;

-- 3. the gate: the aggregate worst case of every image still to read must fit what is left of BOTH the monthly
--    allowance and the business's daily limit. Otherwise the job is STOPPED before any paid request.
create function public.internal_check_job_budget(p_job_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_job public.screenshot_extraction_jobs;
  v_cfg private.extraction_spend_config;
  v_missing integer;
  v_too_large integer;
  v_worst numeric;
  v_available numeric;
  v_reason text;
begin
  perform private.require_service();
  select * into v_job from public.screenshot_extraction_jobs where id = p_job_id for update;
  if not found then perform private.fail('NOT_FOUND', 'job not found'); end if;
  if v_job.budget_checked_at is not null then
    return jsonb_build_object('ok', true, 'worst_case_usd', v_job.budget_worst_case_usd, 'replayed', true);
  end if;
  if v_job.status <> 'ACTIVE' then return jsonb_build_object('ok', false, 'code', 'JOB_NOT_ACTIVE'); end if;
  select * into v_cfg from private.extraction_spend_config where id = 1 for update;
  select count(*) filter (where preflight_estimate is null), count(*) filter (where preflight_estimate > v_cfg.max_estimate_tokens),
         coalesce(sum(case when preflight_estimate > 0 then (private.extraction_image_reservation(least(preflight_estimate, v_cfg.max_estimate_tokens)) ->> 'reserved_usd')::numeric else 0 end), 0)
    into v_missing, v_too_large, v_worst
  from public.screenshot_extraction_images where job_id = p_job_id and state = 'PENDING';
  if v_missing > 0 then return jsonb_build_object('ok', false, 'code', 'ESTIMATES_MISSING', 'missing', v_missing); end if;
  v_available := least(v_cfg.monthly_allowance_usd - private.extraction_committed_usd(date_trunc('month', now())),
                       v_cfg.per_business_daily_usd - private.extraction_committed_usd(now() - interval '24 hours', v_job.business_id));
  if not v_cfg.enabled then v_reason := 'EXTRACTION_DISABLED';
  elsif v_too_large > 0 then v_reason := 'ESTIMATE_TOO_LARGE';
  elsif v_worst > v_available then v_reason := 'JOB_BUDGET_INSUFFICIENT';
  end if;
  if v_reason is not null then
    update public.screenshot_extraction_jobs set status = 'STOPPED', finished_at = now(),
      stop_reason = left(format('%s: worst case %s, available %s (nothing was sent)', v_reason, round(v_worst, 6), round(v_available, 6)), 200)
    where id = p_job_id;
    perform private.audit('EXTRACTION_BUDGET_REFUSED', v_job.case_id, v_job.business_id, 'SYSTEM', null,
      jsonb_build_object('job_id', p_job_id, 'code', v_reason, 'worst_case_usd', round(v_worst, 6), 'available_usd', round(v_available, 6)));
    return jsonb_build_object('ok', false, 'code', v_reason, 'worst_case_usd', round(v_worst, 6), 'available_usd', round(v_available, 6));
  end if;
  update public.screenshot_extraction_jobs set budget_checked_at = now(), budget_worst_case_usd = round(v_worst, 6) where id = p_job_id;
  perform private.audit('EXTRACTION_BUDGET_CHECKED', v_job.case_id, v_job.business_id, 'SYSTEM', null,
    jsonb_build_object('job_id', p_job_id, 'worst_case_usd', round(v_worst, 6), 'available_usd', round(v_available, 6)));
  return jsonb_build_object('ok', true, 'worst_case_usd', round(v_worst, 6), 'available_usd', round(v_available, 6));
end $$;

create function private.extraction_claimed_image(p_image_id uuid, p_invocation text) returns public.screenshot_extraction_images
language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images;
begin
  select * into v_img from public.screenshot_extraction_images where id = p_image_id for update;
  if not found or v_img.state <> 'CLAIMED' or v_img.claimed_by is distinct from p_invocation then
    perform private.fail('CLAIM_NOT_HELD', 'this invocation does not hold the claim for the image');
  end if;
  return v_img;
end $$;

-- Reservation from the provider's free token estimate, before the paid request. Refuses (image FAILED, nothing
-- sent, nothing held) when the estimate is outside the envelope or a cap would be exceeded.
create function public.internal_reserve_extraction_image(p_image_id uuid, p_invocation text, p_estimate_tokens integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images := private.extraction_claimed_image(p_image_id, p_invocation);
  v_cfg private.extraction_spend_config;
  v_res jsonb;
  v_amount numeric;
  v_code text;
begin
  perform private.require_service();
  select * into v_cfg from private.extraction_spend_config where id = 1;
  if p_estimate_tokens is null or p_estimate_tokens < 1 then
    v_code := 'ESTIMATE_UNAVAILABLE';
  elsif p_estimate_tokens > v_cfg.max_estimate_tokens then
    v_code := 'ESTIMATE_OUTSIDE_ENVELOPE';
  else
    v_res := private.extraction_image_reservation(p_estimate_tokens);
    v_amount := (v_res ->> 'reserved_usd')::numeric;
    if private.extraction_committed_usd(date_trunc('month', now())) + v_amount > v_cfg.monthly_allowance_usd then
      v_code := 'BUDGET_EXCEEDED';
    elsif private.extraction_committed_usd(now() - interval '24 hours', v_img.business_id) + v_amount > v_cfg.per_business_daily_usd then
      v_code := 'BUDGET_EXCEEDED';
    end if;
  end if;
  if v_code is not null then
    update public.screenshot_extraction_images set state = 'FAILED', error_code = v_code, claimed_by = null, finished_at = now(),
      estimate_tokens = case when p_estimate_tokens > 0 then p_estimate_tokens end
    where id = v_img.id;
    perform private.extraction_finish_job_if_done(v_img.job_id);
    return jsonb_build_object('reserved', false, 'code', v_code);
  end if;
  update public.screenshot_extraction_images set estimate_tokens = p_estimate_tokens,
    input_bound = (v_res ->> 'input_bound')::integer, reserved_usd = v_amount
  where id = v_img.id;
  return jsonb_build_object('reserved', true, 'reserved_usd', v_amount, 'input_bound', (v_res ->> 'input_bound')::integer,
    'max_output_tokens', (v_res ->> 'max_output_tokens')::integer);
end $$;

-- Marks the paid request as dispatched, immediately BEFORE it is sent (requires a reservation). From here on the
-- image can only be finished by its result or expire as INTERRUPTED with its worst case held.
create function public.internal_mark_extraction_dispatched(p_image_id uuid, p_invocation text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images := private.extraction_claimed_image(p_image_id, p_invocation);
begin
  perform private.require_service();
  if v_img.reserved_usd <= 0 or v_img.input_bound is null then
    perform private.fail('NOT_RESERVED', 'no reservation for this image');
  end if;
  if v_img.dispatched_at is not null then
    perform private.fail('ALREADY_DISPATCHED', 'the paid request for this attempt was already dispatched');
  end if;
  update public.screenshot_extraction_images set dispatched_at = clock_timestamp() where id = v_img.id;
  return jsonb_build_object('dispatched', true);
end $$;

-- Gives a claimed image back (state PENDING) when NO paid request was dispatched: a scheduling refusal or a deadline
-- reached before dispatch. Does not use the image's retry and holds nothing; capped (6 releases → FAILED, nothing sent)
-- so an image can never be claimed forever.
create function public.internal_release_extraction_image(p_image_id uuid, p_invocation text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images := private.extraction_claimed_image(p_image_id, p_invocation);
  v_exhausted boolean;
begin
  perform private.require_service();
  if p_reason is null or p_reason !~ '^[A-Z0-9_]{1,80}$' then
    perform private.fail('VALIDATION', 'release reason code required');
  end if;
  if v_img.dispatched_at is not null then
    perform private.fail('CANNOT_RELEASE_DISPATCHED', 'a dispatched request is finished by its result or by expiry only');
  end if;
  v_exhausted := v_img.release_count >= 5;
  update public.screenshot_extraction_images set
    state = case when v_exhausted then 'FAILED' else 'PENDING' end,
    error_code = case when v_exhausted then 'SCHEDULING_EXHAUSTED' else null end,
    finished_at = case when v_exhausted then now() else null end,
    claimed_by = null, claimed_at = null, reserved_usd = 0, held_usd = 0, estimate_tokens = null, input_bound = null,
    release_count = release_count + 1
  where id = v_img.id;
  if v_exhausted then
    perform private.extraction_finish_job_if_done(v_img.job_id);
  end if;
  perform private.audit('EXTRACTION_IMAGE_RELEASED', v_img.case_id, v_img.business_id, 'SYSTEM', null,
    jsonb_build_object('image_id', v_img.id, 'position', v_img.position, 'reason', p_reason, 'release', v_img.release_count + 1, 'exhausted', v_exhausted));
  return jsonb_build_object('released', true, 'exhausted', v_exhausted);
end $$;

-- Answer, usage and settlement in ONE transaction, accepted only from the claim holder.
create function public.internal_record_extraction_image(
  p_image_id uuid, p_invocation text, p_ok boolean, p_sent boolean, p_raw_answer text,
  p_input_tokens integer, p_output_tokens integer, p_latency_ms integer, p_request_id text, p_error_code text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images := private.extraction_claimed_image(p_image_id, p_invocation);
  v_cfg private.extraction_spend_config;
  v_cost numeric;
  v_overrun boolean := false;
  v_usage_known boolean := p_input_tokens is not null and p_output_tokens is not null;
begin
  perform private.require_service();
  select * into v_cfg from private.extraction_spend_config where id = 1;
  if p_ok and (p_raw_answer is null or not v_usage_known) then
    perform private.fail('VALIDATION', 'a successful result needs the answer and the reported usage');
  end if;
  if p_error_code is not null and p_error_code !~ '^[A-Z0-9_]{1,80}$' then
    perform private.fail('VALIDATION', 'error code format');
  end if;
  if p_sent and v_img.dispatched_at is null then
    perform private.fail('NOT_DISPATCHED', 'a sent request must be marked dispatched before it is sent');
  end if;
  if v_usage_known then
    v_cost := round((p_input_tokens * v_cfg.input_usd_per_mtok + p_output_tokens * v_cfg.output_usd_per_mtok) / 1000000.0, 6);
    v_overrun := p_input_tokens > coalesce(v_img.input_bound, 0) or p_output_tokens > v_cfg.max_output_tokens;
  end if;
  update public.screenshot_extraction_images set
    state = case when p_ok then 'DONE' else 'FAILED' end,
    claimed_by = null, finished_at = now(),
    input_tokens = p_input_tokens, output_tokens = p_output_tokens, cost_usd = v_cost,
    -- usage unknown after a request that may have reached the provider: the worst case stays held
    held_usd = case when p_sent and not v_usage_known then v_img.reserved_usd else 0 end,
    overrun = v_overrun, latency_ms = p_latency_ms, request_id = left(p_request_id, 200),
    error_code = case when p_ok then null else coalesce(p_error_code, 'EXTRACTION_FAILED') end,
    answer_sha256 = case when p_ok then encode(sha256(convert_to(p_raw_answer, 'UTF8')), 'hex') end
  where id = v_img.id;
  if p_ok then
    insert into private.screenshot_extraction_raw (image_id, raw_answer, raw_sha256)
    values (v_img.id, p_raw_answer, encode(sha256(convert_to(p_raw_answer, 'UTF8')), 'hex'));
  end if;
  if v_overrun then
    update public.screenshot_extraction_jobs set status = 'STOPPED', stop_reason = 'OVERRUN: provider usage exceeded the reservation', finished_at = now()
    where id = v_img.job_id and status = 'ACTIVE';
    update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1;
    perform private.audit('EXTRACTION_OVERRUN', v_img.case_id, v_img.business_id, 'SYSTEM', null,
      jsonb_build_object('image_id', v_img.id, 'input_tokens', p_input_tokens, 'input_bound', v_img.input_bound,
                         'output_tokens', p_output_tokens, 'max_output_tokens', v_cfg.max_output_tokens));
  end if;
  perform private.extraction_finish_job_if_done(v_img.job_id);
  perform private.audit(case when p_ok then 'EXTRACTION_IMAGE_DONE' else 'EXTRACTION_IMAGE_FAILED' end, v_img.case_id, v_img.business_id, 'SYSTEM', null,
    jsonb_build_object('image_id', v_img.id, 'position', v_img.position, 'attempt', v_img.attempt, 'cost_usd', v_cost,
                       'held_usd', case when p_sent and not v_usage_known then v_img.reserved_usd else 0 end, 'error', p_error_code));
  return jsonb_build_object('recorded', true, 'overrun', v_overrun, 'cost_usd', v_cost);
end $$;

create function public.founder_retry_extraction_image(p_image_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images;
  v_job public.screenshot_extraction_jobs;
begin
  perform private.require_founder();
  select * into v_img from public.screenshot_extraction_images where id = p_image_id for update;
  if not found then
    perform private.fail('NOT_FOUND', 'image not found');
  end if;
  select * into v_job from public.screenshot_extraction_jobs where id = v_img.job_id for update;
  if exists (select 1 from public.case_transcripts where extraction_job_id = v_job.id) then
    perform private.fail('DRAFT_ALREADY_CREATED', 'the transcript draft exists: the business types or removes the unread screenshot');
  end if;
  if v_img.state not in ('FAILED', 'INTERRUPTED') or v_img.attempt >= 2
     or exists (select 1 from public.screenshot_extraction_images n where n.job_id = v_img.job_id and n.position = v_img.position and n.attempt > v_img.attempt) then
    perform private.fail('NOT_RETRYABLE', 'only a failed or interrupted first attempt can be retried, once');
  end if;
  if v_job.status = 'STOPPED' then
    perform private.fail('INVALID_STATE', 'the job was stopped');
  end if;
  if v_job.status = 'COMPLETE' and exists (select 1 from public.screenshot_extraction_jobs where case_id = v_job.case_id and status = 'ACTIVE') then
    perform private.fail('JOB_ALREADY_ACTIVE', 'another extraction is running for this case');
  end if;
  update public.screenshot_extraction_images set state = 'SUPERSEDED' where id = v_img.id and state = 'FAILED';
  insert into public.screenshot_extraction_images (job_id, case_id, business_id, screenshot_id, position, sha256, attempt, preflight_estimate)
  values (v_img.job_id, v_img.case_id, v_img.business_id, v_img.screenshot_id, v_img.position, v_img.sha256, v_img.attempt + 1, v_img.preflight_estimate);
  update public.screenshot_extraction_jobs set status = 'ACTIVE', finished_at = null where id = v_job.id;
  perform private.audit('EXTRACTION_IMAGE_RETRY', v_img.case_id, v_img.business_id, 'FOUNDER', null,
    jsonb_build_object('image_id', v_img.id, 'position', v_img.position, 'held_usd', v_img.held_usd));
  return jsonb_build_object('job_id', v_job.id, 'position', v_img.position, 'attempt', v_img.attempt + 1);
end $$;

create function public.founder_reconcile_extraction_image(p_image_id uuid, p_actual_usd numeric, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_img public.screenshot_extraction_images;
begin
  perform private.require_founder();
  select * into v_img from public.screenshot_extraction_images where id = p_image_id for update;
  if not found or v_img.held_usd = 0 then
    perform private.fail('INVALID_STATE', 'nothing is held for this image');
  end if;
  if p_actual_usd is null or p_actual_usd < 0 or p_actual_usd > v_img.held_usd * 10 or p_note is null or char_length(btrim(p_note)) < 3 then
    perform private.fail('VALIDATION', 'actual amount and a note (from the provider billing page) are required');
  end if;
  update public.screenshot_extraction_images set cost_usd = p_actual_usd, held_usd = 0, reconciled_note = left(p_note, 500)
  where id = v_img.id;
  perform private.audit('EXTRACTION_RECONCILED', v_img.case_id, v_img.business_id, 'FOUNDER', null,
    jsonb_build_object('image_id', v_img.id, 'held_usd', v_img.held_usd, 'actual_usd', p_actual_usd));
end $$;

create function public.founder_extraction_spend_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_cfg private.extraction_spend_config;
begin
  perform private.require_founder();
  select * into v_cfg from private.extraction_spend_config where id = 1;
  return jsonb_build_object('enabled', v_cfg.enabled, 'monthly_allowance_usd', v_cfg.monthly_allowance_usd,
    'committed_this_month_usd', private.extraction_committed_usd(date_trunc('month', now())),
    'held_usd', (select coalesce(sum(held_usd), 0) from public.screenshot_extraction_images),
    'per_business_daily_usd', v_cfg.per_business_daily_usd, 'model', v_cfg.model, 'prompt_version', v_cfg.prompt_version);
end $$;

-- Raw answers for the merge step (service only).
create function public.internal_extraction_results(p_job_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_service();
  return (select jsonb_build_object('job_id', j.id, 'case_id', j.case_id, 'status', j.status, 'owner_role', j.owner_role,
    'images', coalesce((select jsonb_agg(jsonb_build_object('position', i.position, 'sha256', i.sha256, 'state', i.state,
                                                            'raw_answer', r.raw_answer) order by i.position)
                        from public.screenshot_extraction_images i
                        left join private.screenshot_extraction_raw r on r.image_id = i.id
                        where i.job_id = j.id and i.state in ('DONE', 'FAILED', 'INTERRUPTED', 'ACCEPTED_FAILED')
                          and not exists (select 1 from public.screenshot_extraction_images n
                                          where n.job_id = i.job_id and n.position = i.position and n.attempt > i.attempt)), '[]'::jsonb))
    from public.screenshot_extraction_jobs j where j.id = p_job_id);
end $$;

-- ================================================================ 8. transcripts: immutable versions + head
create table public.case_transcripts (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  business_id uuid not null,
  version integer not null check (version between 1 and 500),
  status_at_creation text not null check (status_at_creation in ('DRAFT', 'CONFIRMED')),
  transcript jsonb not null check (octet_length(transcript::text) <= 300000),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  based_on_version integer,
  extraction_job_id uuid references public.screenshot_extraction_jobs (id),
  edit_summary text check (edit_summary is null or char_length(edit_summary) <= 1000),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (case_id, business_id) references public.cases (id, business_id) on delete cascade,
  unique (case_id, version)
);
create trigger case_transcripts_immutable before update or delete on public.case_transcripts
  for each row execute function public.tg_forbid_change();
create trigger case_transcripts_no_truncate before truncate on public.case_transcripts
  for each statement execute function public.tg_forbid_change();

alter table public.case_messages add column origin text not null default 'BUSINESS'
  check (origin in ('BUSINESS', 'CONFIRMED_TRANSCRIPT'));
alter table public.case_messages add column transcript_id uuid references public.case_transcripts (id);
alter table public.case_messages add constraint case_messages_transcript_origin check (
  (origin = 'CONFIRMED_TRANSCRIPT') = (transcript_id is not null)
  and (origin <> 'CONFIRMED_TRANSCRIPT' or kind = 'PASTED_CONVERSATION'));

create table public.case_transcript_heads (
  case_id uuid primary key,
  business_id uuid not null,
  transcript_id uuid not null references public.case_transcripts (id),
  message_id uuid not null unique references public.case_messages (id),
  confirmed_at timestamptz not null,
  confirmed_by uuid,
  foreign key (case_id, business_id) references public.cases (id, business_id) on delete cascade
);

-- Structural validation of a transcript (rre-transcript/1 as stored by RRE).
create function private.transcript_problems(p_t jsonb) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  v_p text[] := '{}';
  v_m jsonb;
  v_i integer := 0;
  v_f jsonb;
begin
  if jsonb_typeof(p_t) is distinct from 'object' or p_t ->> 'schema' is distinct from 'rre-transcript/1' then
    return array['transcript must be an rre-transcript/1 object'];
  end if;
  if jsonb_typeof(p_t -> 'messages') is distinct from 'array' or jsonb_array_length(p_t -> 'messages') not between 1 and 500 then
    return array['transcript needs 1-500 messages'];
  end if;
  -- screenshot order (business-correctable; provenance in the versions and the audit trail)
  if p_t ? 'screenshot_order' and (jsonb_typeof(p_t -> 'screenshot_order') is distinct from 'array' or jsonb_array_length(p_t -> 'screenshot_order') > 10
      or exists (select 1 from jsonb_array_elements(p_t -> 'screenshot_order') x where jsonb_typeof(x) is distinct from 'number' or (x #>> '{}') !~ '^([1-9]|10)$')) then
    v_p := array_append(v_p, 'screenshot order');
  end if;
  if p_t ? 'order_conflicts' and (jsonb_typeof(p_t -> 'order_conflicts') is distinct from 'array' or jsonb_array_length(p_t -> 'order_conflicts') > 100) then
    v_p := array_append(v_p, 'order conflicts');
  end if;
  if p_t ? 'order_confirmed' and jsonb_typeof(p_t -> 'order_confirmed') is distinct from 'boolean' then
    v_p := array_append(v_p, 'order confirmed');
  end if;
  for v_m in select * from jsonb_array_elements(p_t -> 'messages') loop
    v_i := v_i + 1;
    if jsonb_typeof(v_m) is distinct from 'object' then v_p := array_append(v_p, format('message %s: not an object', v_i)); continue; end if;
    if coalesce(v_m ->> 'speaker', '') not in ('SELLER', 'PROSPECT', 'SYSTEM', 'UNCLEAR', 'OTHER') then
      v_p := array_append(v_p, format('message %s: speaker', v_i)); end if;
    if coalesce(v_m ->> 'kind', '') not in ('TEXT', 'MEDIA_PLACEHOLDER', 'DELETED', 'CALL', 'SYSTEM', 'UNREADABLE_SCREENSHOT') then
      v_p := array_append(v_p, format('message %s: kind', v_i)); end if;
    if jsonb_typeof(v_m -> 'text') is distinct from 'string' or char_length(v_m ->> 'text') > 5000 then
      v_p := array_append(v_p, format('message %s: text', v_i)); end if;
    if (v_m ->> 'kind') = 'TEXT' and char_length(btrim(coalesce(v_m ->> 'text', ''))) = 0 then
      v_p := array_append(v_p, format('message %s: empty text message', v_i)); end if;
    if jsonb_typeof(v_m -> 'time_raw') not in ('string', 'null') and v_m ? 'time_raw' or char_length(coalesce(v_m ->> 'time_raw', '')) > 40 then
      v_p := array_append(v_p, format('message %s: time', v_i)); end if;
    if jsonb_typeof(v_m -> 'date_label') not in ('string', 'null') and v_m ? 'date_label' or char_length(coalesce(v_m ->> 'date_label', '')) > 60 then
      v_p := array_append(v_p, format('message %s: date label', v_i)); end if;
    if char_length(coalesce(v_m ->> 'sender_label', '')) > 100 then
      v_p := array_append(v_p, format('message %s: sender label', v_i)); end if;
    if v_m ? 'flags' then
      if jsonb_typeof(v_m -> 'flags') is distinct from 'array' then
        v_p := array_append(v_p, format('message %s: flags', v_i));
      else
        for v_f in select * from jsonb_array_elements(v_m -> 'flags') loop
          if jsonb_typeof(v_f) is distinct from 'string' or (v_f #>> '{}') not in ('CROPPED_TOP', 'CROPPED_BOTTOM', 'ILLEGIBLE_PART', 'UNCERTAIN_TEXT',
              'EDITED', 'FORWARDED', 'DUPLICATE_OVERLAP', 'POSSIBLE_DUPLICATE', 'POSSIBLE_GAP', 'DUPLICATE_CANDIDATE', 'READING_CONFLICT') then
            v_p := array_append(v_p, format('message %s: unknown flag', v_i));
          end if;
        end loop;
      end if;
    end if;
    if v_m ? 'quoted' and jsonb_typeof(v_m -> 'quoted') <> 'null'
       and (jsonb_typeof(v_m -> 'quoted') <> 'object' or char_length(coalesce(v_m -> 'quoted' ->> 'text', '')) > 2000) then
      v_p := array_append(v_p, format('message %s: quoted', v_i)); end if;
    if v_m ? 'reactions' and (jsonb_typeof(v_m -> 'reactions') <> 'array' or jsonb_array_length(v_m -> 'reactions') > 20) then
      v_p := array_append(v_p, format('message %s: reactions', v_i)); end if;
    -- conservative reconstruction (reconcile.ts): review groups, preserved conflicting readings, the business's decision
    if v_m ? 'review_group' and (jsonb_typeof(v_m -> 'review_group') is distinct from 'string' or (v_m ->> 'review_group') !~ '^g[0-9]{1,4}$') then
      v_p := array_append(v_p, format('message %s: review group', v_i)); end if;
    if v_m ? 'review_resolved' and jsonb_typeof(v_m -> 'review_resolved') is distinct from 'boolean' then
      v_p := array_append(v_p, format('message %s: review resolved', v_i)); end if;
    if (v_m -> 'flags') ?| array['DUPLICATE_CANDIDATE', 'READING_CONFLICT'] and not v_m ? 'review_group' then
      v_p := array_append(v_p, format('message %s: duplicate or conflict without a review group', v_i)); end if;
    if v_m ? 'readings' and (jsonb_typeof(v_m -> 'readings') is distinct from 'array' or jsonb_array_length(v_m -> 'readings') > 20
        or exists (select 1 from jsonb_array_elements(v_m -> 'readings') r
                    where jsonb_typeof(r) is distinct from 'object' or jsonb_typeof(r -> 'text') is distinct from 'string'
                       or char_length(r ->> 'text') > 5000)) then
      v_p := array_append(v_p, format('message %s: readings', v_i)); end if;
  end loop;
  return v_p;
end $$;

-- The text the analysis reads. Statements are quoted; everything else is an explicit EVENT line (approved
-- principle: deleted messages, calls and media are never presented as something a person said).
create function private.render_transcript(p_t jsonb, p_version integer, p_screenshots integer, p_at timestamptz) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_lines text[] := '{}';
  v_m jsonb;
  v_label text;
  v_line text;
  v_when text;
  v_flags jsonb;
begin
  v_lines := array_append(v_lines, format('RRE confirmed transcript v%s · %s messages · from %s screenshot(s) · confirmed by the business %s',
    p_version, jsonb_array_length(p_t -> 'messages'), p_screenshots, to_char(p_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"')));
  for v_m in select * from jsonb_array_elements(p_t -> 'messages') loop
    v_flags := coalesce(v_m -> 'flags', '[]'::jsonb);
    v_label := case v_m ->> 'speaker' when 'SELLER' then 'BUSINESS' when 'PROSPECT' then 'CUSTOMER' when 'SYSTEM' then 'SYSTEM'
                 when 'OTHER' then 'OTHER PERSON' || coalesce(' (' || nullif(v_m ->> 'sender_label', '') || ')', '')
                 else 'UNCLEAR SPEAKER' end;
    v_when := nullif(btrim(concat_ws(' ', nullif(v_m ->> 'date_label', ''), nullif(v_m ->> 'time_raw', ''))), '');
    v_line := format('[%s] %s', coalesce(v_m ->> 'seq', '?'), v_label) || coalesce(' · ' || v_when, '');
    if v_flags ? 'FORWARDED' then v_line := v_line || ' · FORWARDED (not written by this sender)'; end if;
    if v_flags ? 'EDITED' then v_line := v_line || ' · EDITED'; end if;
    if v_flags ? 'CROPPED_TOP' then v_line := v_line || ' · CUT OFF at the top of the screenshot (visible part only)'; end if;
    if v_flags ? 'CROPPED_BOTTOM' then v_line := v_line || ' · CUT OFF at the bottom of the screenshot (visible part only)'; end if;
    if v_flags ? 'ILLEGIBLE_PART' then v_line := v_line || ' · PARTLY ILLEGIBLE'; end if;
    if coalesce((v_m ->> 'added_by_business')::boolean, false) then v_line := v_line || ' · ADDED BY THE BUSINESS'; end if;
    if jsonb_typeof(v_m -> 'quoted') = 'object' then
      v_line := v_line || format(' · replying to %s: "%s"', coalesce(nullif(v_m -> 'quoted' ->> 'sender_label', ''), 'an earlier message'),
                                 coalesce(v_m -> 'quoted' ->> 'text', ''));
    end if;
    v_line := v_line || case v_m ->> 'kind'
      when 'TEXT' then format(' · "%s"', v_m ->> 'text')
      when 'MEDIA_PLACEHOLDER' then format(' · EVENT media or document shared (screenshot shows: "%s")', v_m ->> 'text')
      when 'DELETED' then format(' · EVENT deleted message (screenshot shows: "%s")', v_m ->> 'text')
      when 'CALL' then format(' · EVENT call (screenshot shows: "%s")', v_m ->> 'text')
      when 'SYSTEM' then format(' · EVENT system notice (screenshot shows: "%s")', v_m ->> 'text')
      else format(' · EVENT unreadable screenshot (%s)', v_m ->> 'text') end;
    if jsonb_typeof(v_m -> 'reactions') = 'array' and jsonb_array_length(v_m -> 'reactions') > 0 then
      v_line := v_line || ' · reactions: ' || (select string_agg(r #>> '{}', ' ') from jsonb_array_elements(v_m -> 'reactions') r);
    end if;
    v_lines := array_append(v_lines, v_line);
  end loop;
  return array_to_string(v_lines, E'\n');
end $$;

create function private.case_for_transcript(p_case_id uuid) returns public.cases
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases;
begin
  if (select auth.uid()) is null then
    perform private.fail('FORBIDDEN', 'sign-in required');
  end if;
  select * into v_case from public.cases where id = p_case_id for update;
  if not found or not (private.is_member(v_case.business_id) or private.is_founder()) then
    perform private.fail('NOT_FOUND', 'case not found');
  end if;
  if v_case.conversation_source <> 'SCREENSHOTS' then
    perform private.fail('VALIDATION', 'not a screenshot case');
  end if;
  return v_case;
end $$;

-- Draft v1 from a completed extraction job (service; the merge is deterministic code in the function).
create function public.internal_save_extraction_transcript(p_job_id uuid, p_transcript jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_job public.screenshot_extraction_jobs;
  v_problems text[];
  v_version integer;
  v_id uuid;
begin
  perform private.require_service();
  select * into v_job from public.screenshot_extraction_jobs where id = p_job_id;
  if not found or v_job.status <> 'COMPLETE' then
    perform private.fail('INVALID_STATE', 'the extraction job is not complete');
  end if;
  perform 1 from public.cases where id = v_job.case_id for update;
  if exists (select 1 from public.case_transcripts where extraction_job_id = p_job_id) then
    return jsonb_build_object('replayed', true);
  end if;
  v_problems := private.transcript_problems(p_transcript);
  if cardinality(v_problems) > 0 then
    perform private.fail('VALIDATION', array_to_string(v_problems[1:5], '; '));
  end if;
  select coalesce(max(version), 0) + 1 into v_version from public.case_transcripts where case_id = v_job.case_id;
  insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256, extraction_job_id, edit_summary)
  values (v_job.case_id, v_job.business_id, v_version, 'DRAFT', p_transcript,
          encode(sha256(convert_to(p_transcript::text, 'UTF8')), 'hex'), p_job_id, 'Read from screenshots')
  returning id into v_id;
  perform private.audit('TRANSCRIPT_DRAFTED', v_job.case_id, v_job.business_id, 'SYSTEM', 'Transcript ready for review',
    jsonb_build_object('transcript_id', v_id, 'version', v_version, 'job_id', p_job_id));
  return jsonb_build_object('transcript_id', v_id, 'version', v_version);
end $$;

create function public.client_save_transcript_version(p_case_id uuid, p_based_on_version integer, p_transcript jsonb, p_edit_summary text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.case_for_transcript(p_case_id);
  v_latest integer;
  v_problems text[];
  v_id uuid;
begin
  if not private.is_member(v_case.business_id) then
    perform private.fail('FORBIDDEN', 'only the business edits its transcript');
  end if;
  if v_case.workflow_state = 'ANALYZING' or v_case.workflow_state = 'DRAFT' or private.is_terminal(v_case.workflow_state) then
    perform private.fail('INVALID_STATE', 'the transcript cannot be edited now');
  end if;
  select max(version) into v_latest from public.case_transcripts where case_id = v_case.id;
  if v_latest is null or p_based_on_version is distinct from v_latest then
    perform private.fail('STALE_VERSION', 'the transcript changed since you opened it; reload and try again');
  end if;
  v_problems := private.transcript_problems(p_transcript);
  if cardinality(v_problems) > 0 then
    perform private.fail('VALIDATION', array_to_string(v_problems[1:5], '; '));
  end if;
  insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256, based_on_version, edit_summary, created_by)
  values (v_case.id, v_case.business_id, v_latest + 1, 'DRAFT', p_transcript, encode(sha256(convert_to(p_transcript::text, 'UTF8')), 'hex'),
          v_latest, left(p_edit_summary, 1000), (select auth.uid()))
  returning id into v_id;
  perform private.audit('TRANSCRIPT_VERSION_SAVED', v_case.id, v_case.business_id, 'CLIENT', 'Transcript edited',
    jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1));
  return jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1,
                            'sha256', (select sha256 from public.case_transcripts where id = v_id));
end $$;

-- ONE transaction: confirmed version + transcript message + evidence version bump + head pointer + audit.
create function public.client_confirm_transcript(p_case_id uuid, p_version integer, p_sha256 text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.case_for_transcript(p_case_id);
  v_draft public.case_transcripts;
  v_latest integer;
  v_old public.case_transcript_heads;
  v_id uuid;
  v_msg uuid;
  v_body text;
  v_now timestamptz := now();
  v_shots integer;
  v_system jsonb;
begin
  if not private.is_member(v_case.business_id) then
    perform private.fail('FORBIDDEN', 'only the business confirms its transcript');
  end if;
  if v_case.workflow_state not in ('SUBMITTED', 'AWAITING_ADMIN_REVIEW', 'PROSPECT_REPLIED', 'REANALYZING') then
    perform private.fail('INVALID_STATE', 'the transcript cannot be confirmed now');
  end if;
  select max(version) into v_latest from public.case_transcripts where case_id = v_case.id;
  select * into v_draft from public.case_transcripts where case_id = v_case.id and version = p_version;
  if not found or p_version is distinct from v_latest or v_draft.sha256 is distinct from p_sha256 then
    perform private.fail('STALE_VERSION', 'the transcript changed since you reviewed it; reload and review again');
  end if;
  if v_draft.status_at_creation = 'CONFIRMED' then
    perform private.fail('ALREADY_CONFIRMED', 'this version is already confirmed');
  end if;
  if exists (select 1 from jsonb_array_elements(v_draft.transcript -> 'messages') m
             where m ->> 'kind' = 'UNREADABLE_SCREENSHOT') then
    perform private.fail('VALIDATION', 'type or remove the unreadable screenshot placeholders first');
  end if;
  if exists (select 1 from jsonb_array_elements(v_draft.transcript -> 'messages') m
             where m ->> 'speaker' = 'UNCLEAR' and coalesce((m ->> 'speaker_not_sure')::boolean, false) = false) then
    perform private.fail('VALIDATION', 'choose a speaker, or mark "Not sure", for every unclear message');
  end if;
  -- possible duplicates and conflicting readings across screenshots (reconcile.ts) block confirmation, and therefore the
  -- analysis, until the business resolves each one. Every group found by the reading itself (the latest draft written
  -- by an extraction job, up to this version) must still be present with an explicit decision: stripping the flags
  -- or deleting every copy is refused.
  if exists (select 1 from jsonb_array_elements(v_draft.transcript -> 'messages') m
             where (m -> 'flags') ?| array['DUPLICATE_CANDIDATE', 'READING_CONFLICT']
               and coalesce((m ->> 'review_resolved')::boolean, false) = false) then
    perform private.fail('VALIDATION', 'resolve every possible duplicate and every conflicting reading first');
  end if;
  select t.transcript into v_system from public.case_transcripts t
   where t.case_id = v_case.id and t.extraction_job_id is not null and t.version <= p_version
   order by t.version desc limit 1;
  if v_system is not null and exists (
       select 1 from (select distinct m ->> 'review_group' as g from jsonb_array_elements(v_system -> 'messages') m
                       where (m -> 'flags') ?| array['DUPLICATE_CANDIDATE', 'READING_CONFLICT']) found
        where not exists (select 1 from jsonb_array_elements(v_draft.transcript -> 'messages') d
                           where d ->> 'review_group' = found.g and coalesce((d ->> 'review_resolved')::boolean, false))) then
    perform private.fail('VALIDATION', 'every possible duplicate or conflicting reading found in the screenshots needs a decision, keeping at least one copy');
  end if;
  -- evidence that the screenshots are out of order (the end of one repeats the start of an earlier one) blocks
  -- confirmation until the business rebuilds the transcript in the right order or states that the order is right
  if v_system is not null and jsonb_typeof(v_system -> 'order_conflicts') = 'array' and jsonb_array_length(v_system -> 'order_conflicts') > 0
     and coalesce((v_draft.transcript ->> 'order_confirmed')::boolean, false) = false then
    perform private.fail('VALIDATION', 'the screenshots may be out of order: put them in order, or confirm that the order is right');
  end if;
  select count(*) into v_shots from public.case_screenshots where case_id = v_case.id;
  v_body := private.render_transcript(v_draft.transcript, v_latest + 1, v_shots, v_now);
  if char_length(v_body) > 20000 then
    perform private.fail('VALIDATION', 'the confirmed transcript is longer than 20,000 characters');
  end if;
  insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256, based_on_version, edit_summary, created_by)
  values (v_case.id, v_case.business_id, v_latest + 1, 'CONFIRMED', v_draft.transcript, v_draft.sha256, v_draft.version, 'Confirmed by the business', (select auth.uid()))
  returning id into v_id;
  insert into public.case_messages (case_id, business_id, kind, body, created_by, origin, transcript_id)
  values (v_case.id, v_case.business_id, 'PASTED_CONVERSATION', v_body, (select auth.uid()), 'CONFIRMED_TRANSCRIPT', v_id)
  returning id into v_msg;
  select * into v_old from public.case_transcript_heads where case_id = v_case.id for update;
  insert into public.case_transcript_heads (case_id, business_id, transcript_id, message_id, confirmed_at, confirmed_by)
  values (v_case.id, v_case.business_id, v_id, v_msg, v_now, (select auth.uid()))
  on conflict (case_id) do update set transcript_id = excluded.transcript_id, message_id = excluded.message_id,
    confirmed_at = excluded.confirmed_at, confirmed_by = excluded.confirmed_by;
  update public.cases set evidence_version = evidence_version + 1 where id = v_case.id;
  perform private.audit('TRANSCRIPT_CONFIRMED', v_case.id, v_case.business_id, 'CLIENT', 'Transcript confirmed',
    jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1, 'sha256', v_draft.sha256, 'message_id', v_msg,
                       'superseded_transcript_id', v_old.transcript_id));
  return jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1, 'message_id', v_msg);
end $$;

-- Screenshot order correction (final hardening): the business chooses the order; the server rebuilds the draft from
-- the readings already stored (no new provider request) in the rebuild-transcript Edge Function. Step 1, as the
-- business: authorise the request and return what the rebuild needs. Upload order (case_screenshots.position) is never
-- changed; every rebuilt version records its order, and the audit trail records who changed it from what to what.
create function public.client_request_transcript_reorder(p_case_id uuid, p_order integer[], p_based_on_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.case_for_transcript(p_case_id);
  v_latest public.case_transcripts;
  v_job uuid;
  v_positions integer[];
begin
  if not private.is_member(v_case.business_id) then
    perform private.fail('FORBIDDEN', 'only the business changes the order of its screenshots');
  end if;
  if v_case.workflow_state not in ('SUBMITTED', 'AWAITING_ADMIN_REVIEW', 'PROSPECT_REPLIED', 'REANALYZING') then
    perform private.fail('INVALID_STATE', 'the transcript cannot be changed now');
  end if;
  select * into v_latest from public.case_transcripts where case_id = v_case.id order by version desc limit 1;
  if not found or v_latest.version is distinct from p_based_on_version then
    perform private.fail('STALE_VERSION', 'the transcript changed since you reviewed it; reload and review again');
  end if;
  if v_latest.status_at_creation = 'CONFIRMED' then
    perform private.fail('INVALID_STATE', 'the transcript is already confirmed');
  end if;
  select t.extraction_job_id into v_job from public.case_transcripts t
   where t.case_id = v_case.id and t.extraction_job_id is not null order by t.version desc limit 1;
  if v_job is null or not exists (select 1 from public.screenshot_extraction_jobs where id = v_job and status = 'COMPLETE') then
    perform private.fail('INVALID_STATE', 'no completed reading of these screenshots');
  end if;
  select array_agg(position order by position) into v_positions from public.case_screenshots where case_id = v_case.id;
  if p_order is null or cardinality(p_order) is distinct from cardinality(v_positions)
     or (select array_agg(x order by x) from unnest(p_order) x) is distinct from v_positions then
    perform private.fail('VALIDATION', 'the order must list every screenshot of the case exactly once');
  end if;
  if (select count(*) from public.audit_log where case_id = v_case.id and action = 'TRANSCRIPT_REORDERED') >= 20 then
    perform private.fail('RATE_LIMITED', 'the order of these screenshots has been changed too many times');
  end if;
  return jsonb_build_object('job_id', v_job, 'user_id', (select auth.uid()), 'upload_order', to_jsonb(v_positions));
end $$;

-- Step 2, service only (the Edge Function, after rebuilding deterministically from the stored readings).
create function public.internal_save_reordered_transcript(p_case_id uuid, p_job_id uuid, p_order integer[], p_based_on_version integer,
  p_transcript jsonb, p_requested_by uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases;
  v_latest integer;
  v_problems text[];
  v_previous jsonb;
  v_id uuid;
  v_positions integer[];
begin
  perform private.require_service();
  select * into v_case from public.cases where id = p_case_id for update;
  if not found then perform private.fail('NOT_FOUND', 'case not found'); end if;
  if not exists (select 1 from public.business_members where business_id = v_case.business_id and user_id = p_requested_by) then
    perform private.fail('FORBIDDEN', 'the order can only be changed by the business');
  end if;
  select max(version) into v_latest from public.case_transcripts where case_id = p_case_id;
  if v_latest is distinct from p_based_on_version then
    perform private.fail('STALE_VERSION', 'the transcript changed since you reviewed it; reload and review again');
  end if;
  if not exists (select 1 from public.screenshot_extraction_jobs where id = p_job_id and case_id = p_case_id and status = 'COMPLETE') then
    perform private.fail('INVALID_STATE', 'no completed reading of these screenshots');
  end if;
  select array_agg(position order by position) into v_positions from public.case_screenshots where case_id = p_case_id;
  if (select array_agg(x order by x) from unnest(p_order) x) is distinct from v_positions
     or p_transcript -> 'screenshot_order' is distinct from to_jsonb(p_order) then
    perform private.fail('VALIDATION', 'the rebuilt transcript does not follow the requested order');
  end if;
  v_problems := private.transcript_problems(p_transcript);
  if cardinality(v_problems) > 0 then
    perform private.fail('VALIDATION', array_to_string(v_problems[1:5], '; '));
  end if;
  select t.transcript -> 'screenshot_order' into v_previous from public.case_transcripts t
   where t.case_id = p_case_id and t.extraction_job_id is not null order by t.version desc limit 1;
  insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256, based_on_version, extraction_job_id, edit_summary, created_by)
  values (p_case_id, v_case.business_id, v_latest + 1, 'DRAFT', p_transcript, encode(sha256(convert_to(p_transcript::text, 'UTF8')), 'hex'), p_based_on_version,
          p_job_id, format('Rebuilt from the stored readings in the order chosen by the business: %s', array_to_string(p_order, ', ')), p_requested_by)
  returning id into v_id;
  perform private.audit('TRANSCRIPT_REORDERED', p_case_id, v_case.business_id, 'CLIENT', 'Screenshot order changed; transcript rebuilt without a new reading',
    jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1, 'job_id', p_job_id, 'requested_by', p_requested_by,
                       'upload_order', to_jsonb(v_positions), 'from_order', coalesce(v_previous, to_jsonb(v_positions)), 'to_order', to_jsonb(p_order)));
  return jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1);
end $$;

create function public.client_transcript_state(p_case_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_case public.cases;
  v_job public.screenshot_extraction_jobs;
  v_latest public.case_transcripts;
  v_head public.case_transcript_heads;
begin
  if (select auth.uid()) is null then
    perform private.fail('FORBIDDEN', 'sign-in required');
  end if;
  select * into v_case from public.cases where id = p_case_id;
  if not found or not (private.is_member(v_case.business_id) or private.is_founder()) then
    perform private.fail('NOT_FOUND', 'case not found');
  end if;
  select * into v_job from public.screenshot_extraction_jobs where case_id = v_case.id order by run_no desc limit 1;
  select * into v_latest from public.case_transcripts where case_id = v_case.id order by version desc limit 1;
  select * into v_head from public.case_transcript_heads where case_id = v_case.id;
  return jsonb_build_object(
    'owner_role', v_case.screenshot_owner_role,
    'job', case when v_job.id is null then null else jsonb_build_object('id', v_job.id, 'status', v_job.status, 'run_no', v_job.run_no,
      'total', (select count(distinct position) from public.screenshot_extraction_images where job_id = v_job.id),
      'done', (select count(*) from public.screenshot_extraction_images where job_id = v_job.id and state = 'DONE'),
      'failed', (select count(*) from public.screenshot_extraction_images i where i.job_id = v_job.id and i.state in ('FAILED', 'INTERRUPTED')
                   and not exists (select 1 from public.screenshot_extraction_images n where n.job_id = i.job_id and n.position = i.position and n.attempt > i.attempt))) end,
    'latest', case when v_latest.id is null then null else jsonb_build_object('version', v_latest.version, 'status_at_creation', v_latest.status_at_creation,
      'sha256', v_latest.sha256, 'transcript', v_latest.transcript, 'created_at', v_latest.created_at) end,
    'confirmed', case when v_head.case_id is null then null else jsonb_build_object('transcript_id', v_head.transcript_id,
      'version', (select version from public.case_transcripts where id = v_head.transcript_id), 'confirmed_at', v_head.confirmed_at) end);
end $$;

-- Screenshot viewing for the case's own business members (and founders): authorises, rate-limits and audits;
-- the screenshot-view function then signs the returned paths with a fixed short expiry.
create function public.client_authorize_screenshot_view(p_case_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases;
begin
  if (select auth.uid()) is null then
    perform private.fail('FORBIDDEN', 'sign-in required');
  end if;
  select * into v_case from public.cases where id = p_case_id;
  if not found or not (private.is_member(v_case.business_id) or private.is_founder()) then
    perform private.fail('NOT_FOUND', 'case not found');
  end if;
  if v_case.conversation_source <> 'SCREENSHOTS' then
    perform private.fail('VALIDATION', 'not a screenshot case');
  end if;
  if not private.is_founder() and not exists (select 1 from public.screenshot_extraction_jobs where case_id = v_case.id)
     and not exists (select 1 from public.case_transcripts where case_id = v_case.id) then
    perform private.fail('INVALID_STATE', 'screenshots are shown for transcript review only');
  end if;
  if (select count(*) from public.audit_log where action = 'SCREENSHOTS_VIEWED' and actor = (select auth.uid())
        and at > now() - interval '1 hour') >= 30 then
    perform private.fail('RATE_LIMITED', 'too many screenshot views; try again later');
  end if;
  perform private.audit('SCREENSHOTS_VIEWED', v_case.id, v_case.business_id, case when private.is_founder() then 'FOUNDER' else 'CLIENT' end,
    null, jsonb_build_object('positions', (select jsonb_agg(s.position order by s.position) from public.case_screenshots s
                                          where s.case_id = v_case.id and s.file_deleted_at is null)));
  return jsonb_build_object('expires_in_seconds', 300, 'screenshots',
    coalesce((select jsonb_agg(jsonb_build_object('position', s.position, 'storage_path', s.storage_path, 'sha256', s.sha256) order by s.position)
              from public.case_screenshots s where s.case_id = v_case.id and s.file_deleted_at is null), '[]'::jsonb));
end $$;

-- ================================================================ 9. evidence manifest v3 + analysis guards
-- TEXT cases (and screenshot cases without a confirmed transcript) keep manifest v2 exactly as before.
create or replace function private.evidence_manifest(p_case_id uuid, p_evidence_version integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_head public.case_transcript_heads;
  v_t public.case_transcripts;
begin
  select h.* into v_head from public.case_transcript_heads h join public.cases c on c.id = h.case_id
  where h.case_id = p_case_id and c.conversation_source = 'SCREENSHOTS';
  if v_head.case_id is null then
    return jsonb_build_object(
      'manifest_version', 2,
      'evidence_version', p_evidence_version,
      'screenshots', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'position', s.position, 'sha256', s.sha256) order by s.position)
                               from public.case_screenshots s where s.case_id = p_case_id and s.file_deleted_at is null), '[]'::jsonb),
      'excluded_screenshots', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'position', s.position, 'sha256', s.sha256,
                                                                            'reason', 'FILE_DELETED', 'deleted_at', s.file_deleted_at) order by s.position)
                                        from public.case_screenshots s where s.case_id = p_case_id and s.file_deleted_at is not null), '[]'::jsonb),
      'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'created_at', m.created_at,
                                                                'body_sha256', encode(sha256(convert_to(m.body, 'UTF8')), 'hex'))
                                             order by m.created_at, m.id)
                            from public.case_messages m where m.case_id = p_case_id), '[]'::jsonb),
      'restrictions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'source', r.source, 'status', r.status)
                                                 order by r.created_at)
                                from public.contact_restrictions r where r.case_id = p_case_id), '[]'::jsonb));
  end if;
  select * into v_t from public.case_transcripts where id = v_head.transcript_id;
  return jsonb_build_object(
    'manifest_version', 3,
    'evidence_version', p_evidence_version,
    'screenshots', '[]'::jsonb,
    'excluded_screenshots', '[]'::jsonb,
    -- only the CURRENT confirmed transcript message; earlier transcript messages never reach the model
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'created_at', m.created_at,
                                                              'body_sha256', encode(sha256(convert_to(m.body, 'UTF8')), 'hex'))
                                           order by m.created_at, m.id)
                          from public.case_messages m
                          where m.case_id = p_case_id and (m.origin = 'BUSINESS' or m.id = v_head.message_id)), '[]'::jsonb),
    'restrictions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'source', r.source, 'status', r.status)
                                               order by r.created_at)
                              from public.contact_restrictions r where r.case_id = p_case_id), '[]'::jsonb),
    'provenance', jsonb_build_object(
      'transcript_id', v_t.id, 'transcript_version', v_t.version, 'transcript_sha256', v_t.sha256,
      'transcript_message_id', v_head.message_id, 'confirmed_at', v_head.confirmed_at,
      'screenshots', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'position', s.position, 'sha256', s.sha256,
                                                                   'file_deleted', s.file_deleted_at is not null) order by s.position)
                               from public.case_screenshots s where s.case_id = p_case_id), '[]'::jsonb)));
end $$;

create or replace function public.founder_start_analysis(p_case_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.founder_case_for_update(p_case_id);
  v_version integer;
  v_manifest jsonb;
  v_id uuid;
begin
  if v_case.workflow_state not in ('SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING') then
    perform private.fail('INVALID_STATE', 'case is not waiting for analysis');
  end if;
  if not private.processor_allowed(v_case.business_id, 'ANALYSIS') then
    perform private.fail('PROCESSOR_NOT_APPROVED', 'this business is not cleared for processing by the AI provider');
  end if;
  v_manifest := private.evidence_manifest(v_case.id, v_case.evidence_version);
  if jsonb_array_length(v_manifest -> 'messages') + jsonb_array_length(v_manifest -> 'screenshots') = 0 then
    perform private.fail('INSUFFICIENT_EVIDENCE',
      format('no usable evidence: no messages and no stored screenshots (%s deleted under retention)',
             jsonb_array_length(v_manifest -> 'excluded_screenshots')));
  end if;
  if v_case.conversation_source = 'SCREENSHOTS' and not exists (select 1 from public.case_transcript_heads where case_id = v_case.id) then
    perform private.fail('TRANSCRIPT_NOT_CONFIRMED', 'screenshots are analysed only through a transcript the business has confirmed');
  end if;
  select coalesce(max(version), 0) + 1 into v_version from public.analyses where case_id = v_case.id;

  insert into public.analyses (case_id, business_id, version, evidence_version, evidence_manifest, prior_state, requested_by)
  values (v_case.id, v_case.business_id, v_version, v_case.evidence_version, v_manifest, v_case.workflow_state, (select auth.uid()))
  returning id into v_id;
  update public.cases set workflow_state = 'ANALYZING' where id = v_case.id;
  perform private.audit('ANALYSIS_STARTED', v_case.id, v_case.business_id, 'FOUNDER', null,
    jsonb_build_object('analysis_id', v_id, 'version', v_version, 'evidence_version', v_case.evidence_version,
                       'manifest_version', (v_manifest ->> 'manifest_version')::integer,
                       'excluded_screenshots', jsonb_array_length(v_manifest -> 'excluded_screenshots')));
  return v_id;
end $$;


-- ================================================================ 9b. spending reservation accepts manifest v3
-- Verbatim copy of public.internal_reserve_ai_spend (Stage 2A-5d-3a) with ONE change: the evidence snapshot may be
-- manifest v2 or v3 (v3 = a confirmed transcript; it is measured exactly like v2: its messages' bytes, and its
-- screenshots list, which is empty for v3). No amount, limit, rate limit or check is changed.
create or replace function public.internal_reserve_ai_spend(p_analysis_id uuid, p_analyst_model text, p_reviewer_model text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.analyses;
  v_cfg private.ai_spend_config;
  v_am private.ai_model_prices;
  v_rm private.ai_model_prices;
  v_m jsonb;
  v_ids text[];
  v_bytes bigint;
  v_found integer;
  v_shots integer;
  v_est jsonb;
  v_res numeric;
  v_committed numeric;
begin
  if coalesce((select auth.jwt()) ->> 'role', '') <> 'service_role' then
    perform private.fail('FORBIDDEN', 'server-side only');
  end if;
  select * into v_a from public.analyses where id = p_analysis_id for update;
  if not found then
    perform private.fail('NOT_FOUND', 'analysis not found');
  end if;
  if v_a.status <> 'PENDING' then
    perform private.fail('INVALID_STATE', 'analysis is not in progress');
  end if;
  if v_a.requested_by is null then
    perform private.fail('VALIDATION', 'analysis has no requesting founder');
  end if;
  if exists (select 1 from private.ai_spend_ledger where analysis_id = p_analysis_id) then
    perform private.fail('INVALID_STATE', 'spending already reserved for this analysis');
  end if;

  -- One reservation at a time, project-wide: the budget check and the insert are atomic.
  select * into v_cfg from private.ai_spend_config where id for update;
  if not found or not v_cfg.enabled then
    perform private.fail('SPENDING_DISABLED', 'AI spending is disabled');
  end if;
  select * into v_am from private.ai_model_prices where model = p_analyst_model and active;
  if not found then
    perform private.fail('MODEL_NOT_PRICED', 'analyst model has no active price');
  end if;
  select * into v_rm from private.ai_model_prices where model = p_reviewer_model and active;
  if not found then
    perform private.fail('MODEL_NOT_PRICED', 'reviewer model has no active price');
  end if;

  -- Measure the frozen evidence snapshot; anything unmeasurable refuses.
  v_m := v_a.evidence_manifest;
  if jsonb_typeof(v_m) is distinct from 'object' or v_m ->> 'manifest_version' not in ('2', '3')
     or jsonb_typeof(v_m -> 'messages') is distinct from 'array' or jsonb_typeof(v_m -> 'screenshots') is distinct from 'array' then
    perform private.fail('VALIDATION', 'evidence snapshot cannot be measured');
  end if;
  select coalesce(array_agg(e ->> 'id'), '{}') into v_ids from jsonb_array_elements(v_m -> 'messages') e;
  select coalesce(sum(octet_length(m.body)), 0), count(*) into v_bytes, v_found
  from public.case_messages m where m.case_id = v_a.case_id and m.id::text = any (v_ids);
  if v_found <> cardinality(v_ids) then
    perform private.fail('VALIDATION', 'evidence snapshot cannot be measured');
  end if;
  v_shots := jsonb_array_length(v_m -> 'screenshots');

  -- Rate limits (attempts = reservations).
  if (select count(*) from private.ai_spend_ledger where founder_id = v_a.requested_by and created_at > now() - interval '24 hours')
     >= v_cfg.founder_attempts_24h then
    perform private.fail('RATE_LIMITED', format('founder analysis limit reached (%s per 24 hours)', v_cfg.founder_attempts_24h));
  end if;
  if (select count(*) from private.ai_spend_ledger where case_id = v_a.case_id and created_at > now() - interval '24 hours')
     >= v_cfg.case_attempts_24h then
    perform private.fail('RATE_LIMITED', format('case analysis limit reached (%s per 24 hours)', v_cfg.case_attempts_24h));
  end if;
  if (select count(*) from private.ai_spend_ledger where case_id = v_a.case_id) >= v_cfg.case_attempts_total then
    perform private.fail('RATE_LIMITED', format('case analysis limit reached (%s in total)', v_cfg.case_attempts_total));
  end if;

  v_est := private.ai_estimate_usd(v_bytes, cardinality(v_ids), v_shots, v_am, v_rm, v_cfg);
  v_res := (v_est ->> 'usd')::numeric;
  if v_res > v_cfg.max_reservation_usd then
    perform private.fail('RESERVATION_TOO_LARGE', format('this analysis could cost up to %s USD (limit %s)', v_res, v_cfg.max_reservation_usd));
  end if;
  v_committed := private.ai_committed_usd();
  if v_committed + v_res > v_cfg.stop_at_usd then
    perform private.fail('BUDGET_EXCEEDED', 'the spending budget does not allow another analysis');
  end if;

  insert into private.ai_spend_ledger (analysis_id, case_id, business_id, founder_id, analyst_model, reviewer_model,
    analyst_input_bound, analyst_max_output, reviewer_input_bound, reviewer_max_output,
    analyst_in_price, analyst_out_price, reviewer_in_price, reviewer_out_price, reserved_usd)
  values (v_a.id, v_a.case_id, v_a.business_id, v_a.requested_by, v_am.model, v_rm.model,
    (v_est ->> 'analyst_input_bound')::integer, v_am.max_output_tokens, (v_est ->> 'reviewer_input_bound')::integer, v_rm.max_output_tokens,
    v_am.input_usd_per_mtok, v_am.output_usd_per_mtok, v_rm.input_usd_per_mtok, v_rm.output_usd_per_mtok, v_res);
  perform private.audit('AI_SPEND_RESERVED', v_a.case_id, v_a.business_id, 'SERVICE', null,
    jsonb_build_object('analysis_id', v_a.id, 'reserved_usd', v_res, 'analyst_model', v_am.model, 'reviewer_model', v_rm.model));
  return jsonb_build_object('reserved_usd', v_res,
    'analyst', jsonb_build_object('model', v_am.model, 'max_output_tokens', v_am.max_output_tokens),
    'reviewer', jsonb_build_object('model', v_rm.model, 'max_output_tokens', v_rm.max_output_tokens));
end $$;

-- ================================================================ 9c. evidence freshness (load time and before each paid request)
-- True only while the analysis is in progress, the case's evidence version is the one snapshotted, and — for a
-- confirmed-transcript snapshot (manifest v3) — the case's head is still that transcript and message.
create function public.internal_analysis_evidence_current(p_analysis_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_a public.analyses;
  v_case public.cases;
  v_head public.case_transcript_heads;
begin
  perform private.require_service();
  select * into v_a from public.analyses where id = p_analysis_id;
  if not found then
    return jsonb_build_object('current', false, 'reason', 'ANALYSIS_NOT_FOUND');
  end if;
  if v_a.status <> 'PENDING' then
    return jsonb_build_object('current', false, 'reason', 'ANALYSIS_NOT_PENDING');
  end if;
  select * into v_case from public.cases where id = v_a.case_id;
  if v_case.evidence_version <> v_a.evidence_version then
    return jsonb_build_object('current', false, 'reason', 'EVIDENCE_VERSION_CHANGED');
  end if;
  if v_a.evidence_manifest ->> 'manifest_version' = '3' then
    select * into v_head from public.case_transcript_heads where case_id = v_a.case_id;
    if v_head.case_id is null
       or v_head.message_id::text is distinct from v_a.evidence_manifest -> 'provenance' ->> 'transcript_message_id'
       or v_head.transcript_id::text is distinct from v_a.evidence_manifest -> 'provenance' ->> 'transcript_id' then
      return jsonb_build_object('current', false, 'reason', 'TRANSCRIPT_HEAD_CHANGED');
    end if;
  end if;
  return jsonb_build_object('current', true, 'reason', null);
end $$;

-- ================================================================ 9d. raw-answer retention (30 days after confirmation)
-- Deletes the raw model answer TEXT of a case 30 days after its transcript was confirmed. Keeps every transcript
-- version and head, every message, every analysis and manifest, every image row (cost, usage, request id, and the
-- answer's SHA-256 as provenance) and the audit trail. Dry run by default. Run by the founder (RPC) or by the owner
-- in the SQL Editor (supabase/admin/raw_answer_retention.sql). Raw answers of cases never confirmed are kept until the
-- case is deleted (they are founder-only).
create function private.purge_expired_raw_answers(p_dry_run boolean, p_older_than interval default interval '30 days')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_eligible integer;
  v_deleted integer := 0;
begin
  if p_older_than < interval '30 days' then
    perform private.fail('VALIDATION', 'the approved retention period is 30 days');
  end if;
  select count(*) into v_eligible
  from private.screenshot_extraction_raw r
  join public.screenshot_extraction_images i on i.id = r.image_id
  join public.case_transcript_heads h on h.case_id = i.case_id
  where h.confirmed_at < now() - p_older_than;
  if not p_dry_run and v_eligible > 0 then
    delete from private.screenshot_extraction_raw r
    using public.screenshot_extraction_images i, public.case_transcript_heads h
    where i.id = r.image_id and h.case_id = i.case_id and h.confirmed_at < now() - p_older_than;
    get diagnostics v_deleted = row_count;
    perform private.audit('RAW_ANSWERS_PURGED', null, null, 'SYSTEM', null,
      jsonb_build_object('deleted', v_deleted, 'older_than', p_older_than::text));
  end if;
  return jsonb_build_object('dry_run', p_dry_run, 'eligible', v_eligible, 'deleted', v_deleted);
end $$;

create function public.founder_purge_expired_raw_answers(p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_founder();
  return private.purge_expired_raw_answers(p_dry_run);
end $$;

-- ================================================================ 10. privileges and row security
alter table public.screenshot_extraction_jobs enable row level security;
alter table public.screenshot_extraction_images enable row level security;
alter table public.case_transcripts enable row level security;
alter table public.case_transcript_heads enable row level security;
alter table private.processor_approvals enable row level security;
alter table private.extraction_spend_config enable row level security;
alter table private.screenshot_extraction_raw enable row level security;
alter table private.provider_capacity enable row level security;
alter table private.provider_request_log enable row level security;

revoke all on public.screenshot_extraction_jobs, public.screenshot_extraction_images, public.case_transcripts,
  public.case_transcript_heads from anon, authenticated;
revoke all on private.processor_approvals, private.extraction_spend_config, private.screenshot_extraction_raw,
  private.provider_capacity, private.provider_request_log from public, anon, authenticated, service_role;
grant select on public.case_transcripts, public.case_transcript_heads, public.screenshot_extraction_jobs,
  public.screenshot_extraction_images to authenticated;
create policy case_transcripts_select on public.case_transcripts for select to authenticated
  using ((select private.is_founder()) or (select private.is_member(business_id)));
create policy case_transcript_heads_select on public.case_transcript_heads for select to authenticated
  using ((select private.is_founder()) or (select private.is_member(business_id)));
create policy screenshot_extraction_jobs_select on public.screenshot_extraction_jobs for select to authenticated
  using ((select private.is_founder()));
create policy screenshot_extraction_images_select on public.screenshot_extraction_images for select to authenticated
  using ((select private.is_founder()));

revoke all on function private.processor_allowed(uuid, text), private.extraction_committed_usd(timestamptz, uuid),
  private.extraction_image_reservation(integer), private.require_service(), private.extraction_finish_job_if_done(uuid),
  private.extraction_claimed_image(uuid, text), private.transcript_problems(jsonb), private.render_transcript(jsonb, integer, integer, timestamptz),
  private.case_for_transcript(uuid), private.evidence_manifest(uuid, integer), private.purge_expired_raw_answers(boolean, interval)
  from public, anon, authenticated, service_role;

revoke all on function
  public.founder_set_business_data_class(uuid, text), public.client_set_screenshot_owner_role(uuid, text),
  public.founder_request_extraction(uuid, uuid), public.founder_retry_extraction_image(uuid),
  public.founder_reconcile_extraction_image(uuid, numeric, text), public.founder_extraction_spend_summary(),
  public.client_save_transcript_version(uuid, integer, jsonb, text), public.client_confirm_transcript(uuid, integer, text),
  public.client_transcript_state(uuid), public.client_authorize_screenshot_view(uuid),
  public.internal_acquire_provider_owner(text, text, text, integer), public.internal_release_provider_owner(text, text),
  public.internal_schedule_provider_request(text, text, text), public.internal_claim_extraction_image(uuid, text),
  public.internal_reserve_extraction_image(uuid, text, integer),
  public.internal_record_extraction_image(uuid, text, boolean, boolean, text, integer, integer, integer, text, text),
  public.internal_extraction_results(uuid), public.internal_save_extraction_transcript(uuid, jsonb),
  public.internal_mark_extraction_dispatched(uuid, text), public.internal_release_extraction_image(uuid, text, text),
  public.internal_analysis_evidence_current(uuid), public.founder_purge_expired_raw_answers(boolean),
  public.client_request_transcript_reorder(uuid, integer[], integer),
  public.internal_save_reordered_transcript(uuid, uuid, integer[], integer, jsonb, uuid),
  public.internal_job_estimate_targets(uuid), public.internal_record_preflight_estimate(uuid, integer), public.internal_check_job_budget(uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  public.founder_set_business_data_class(uuid, text), public.client_set_screenshot_owner_role(uuid, text),
  public.founder_request_extraction(uuid, uuid), public.founder_retry_extraction_image(uuid),
  public.founder_reconcile_extraction_image(uuid, numeric, text), public.founder_extraction_spend_summary(),
  public.client_save_transcript_version(uuid, integer, jsonb, text), public.client_confirm_transcript(uuid, integer, text),
  public.client_transcript_state(uuid), public.client_authorize_screenshot_view(uuid), public.founder_purge_expired_raw_answers(boolean),
  public.client_request_transcript_reorder(uuid, integer[], integer)
  to authenticated;
grant execute on function
  public.internal_acquire_provider_owner(text, text, text, integer), public.internal_release_provider_owner(text, text),
  public.internal_schedule_provider_request(text, text, text), public.internal_claim_extraction_image(uuid, text),
  public.internal_reserve_extraction_image(uuid, text, integer),
  public.internal_record_extraction_image(uuid, text, boolean, boolean, text, integer, integer, integer, text, text),
  public.internal_extraction_results(uuid), public.internal_save_extraction_transcript(uuid, jsonb),
  public.internal_mark_extraction_dispatched(uuid, text), public.internal_release_extraction_image(uuid, text, text),
  public.internal_analysis_evidence_current(uuid), public.internal_save_reordered_transcript(uuid, uuid, integer[], integer, jsonb, uuid),
  public.internal_job_estimate_targets(uuid), public.internal_record_preflight_estimate(uuid, integer), public.internal_check_job_budget(uuid)
  to service_role;
-- <<<<<<<<<<<<<<<<<<<< END MIGRATION 20261202120000_stage3a_screenshot_extraction.sql <<<<<<<<<<<<<<<<<<<<

-- ===================================================================
-- POST-INSTALL SELF-CHECK — still inside the transaction; any problem rolls everything back.
-- Proves: every Stage 3A object exists with RLS; screenshot extraction is OFF with a USD 0 allowance; no processor
-- is approved for real data; every existing business is UNCLASSIFIED (the founder classifies the synthetic ones);
-- existing messages are BUSINESS-origin; the provider limit is the verified 3 per 60 s; the analysis start refuses
-- unconfirmed screenshot cases and unapproved processing; internal functions are service-only; and no existing
-- record was added or removed.
-- ===================================================================
do $postcheck$
declare
  v_problems text[] := '{}';
  v_after text;
begin
  if to_regclass('public.case_transcripts') is null or to_regclass('public.case_transcript_heads') is null
     or to_regclass('public.screenshot_extraction_jobs') is null or to_regclass('public.screenshot_extraction_images') is null
     or to_regclass('private.screenshot_extraction_raw') is null or to_regclass('private.provider_capacity') is null
     or to_regclass('private.provider_request_log') is null or to_regclass('private.processor_approvals') is null
     or to_regclass('private.extraction_spend_config') is null then
    v_problems := array_append(v_problems, 'a Stage 3A table is missing');
  end if;
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where (n.nspname, c.relname) in (('public', 'case_transcripts'), ('public', 'case_transcript_heads'), ('public', 'screenshot_extraction_jobs'),
                    ('public', 'screenshot_extraction_images'), ('private', 'screenshot_extraction_raw'), ('private', 'provider_capacity'),
                    ('private', 'provider_request_log'), ('private', 'processor_approvals'), ('private', 'extraction_spend_config'))
               and not c.relrowsecurity) then
    v_problems := array_append(v_problems, 'row security is not enabled on every Stage 3A table');
  end if;
  if (select enabled or monthly_allowance_usd <> 0 from private.extraction_spend_config where id = 1) then
    v_problems := array_append(v_problems, 'screenshot extraction must start switched OFF with a USD 0 allowance');
  end if;
  if exists (select 1 from private.processor_approvals where real_data_approved) or (select count(*) from private.processor_approvals) <> 2 then
    v_problems := array_append(v_problems, 'no processor may be approved for real data');
  end if;
  if exists (select 1 from public.businesses where data_class <> 'UNCLASSIFIED') then
    v_problems := array_append(v_problems, 'existing businesses must start UNCLASSIFIED');
  end if;
  if exists (select 1 from public.case_messages where origin <> 'BUSINESS' or transcript_id is not null) then
    v_problems := array_append(v_problems, 'existing messages must stay BUSINESS-origin');
  end if;
  if (select rpm <> 3 or window_seconds <> 60 or holder_id is not null from private.provider_capacity where provider = 'kimi') then
    v_problems := array_append(v_problems, 'the provider limit must be the verified 3 starts per 60 s, with no holder');
  end if;
  if position('TRANSCRIPT_NOT_CONFIRMED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) = 0
     or position('PROCESSOR_NOT_APPROVED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) = 0 then
    v_problems := array_append(v_problems, 'founder_start_analysis lacks a Stage 3A refusal');
  end if;
  if has_function_privilege('authenticated', 'public.internal_claim_extraction_image(uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.internal_schedule_provider_request(text, text, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.client_confirm_transcript(uuid, integer, text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.internal_acquire_provider_owner(text, text, text, integer)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.client_confirm_transcript(uuid, integer, text)', 'EXECUTE') then
    v_problems := array_append(v_problems, 'function privileges are not the reviewed ones');
  end if;
  select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text,
      ';' order by t.table_schema, t.table_name)
    into v_after
  from information_schema.tables t
  where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'
    and (t.table_schema, t.table_name) not in (('public', 'case_transcripts'), ('public', 'case_transcript_heads'), ('public', 'screenshot_extraction_jobs'),
         ('public', 'screenshot_extraction_images'), ('private', 'screenshot_extraction_raw'), ('private', 'provider_capacity'),
         ('private', 'provider_request_log'), ('private', 'processor_approvals'), ('private', 'extraction_spend_config'));
  if v_after is distinct from current_setting('rre.counts_before', true) then
    v_problems := array_append(v_problems, 'an existing record was added or removed');
  end if;
  if cardinality(v_problems) > 0 then
    raise exception 'DEPLOYMENT ROLLED BACK (nothing changed): %', array_to_string(v_problems, '; ');
  end if;
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '3A', 'migrations', jsonb_build_array(
  jsonb_build_object('file', '20261202120000_stage3a_screenshot_extraction.sql', 'sha256', '346af766a38a3895e4911d364634db929b98ebb0ce371e4d7aca76701958417b'))));

commit;
-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run.
