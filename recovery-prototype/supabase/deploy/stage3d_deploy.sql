-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3D DEPLOYMENT (single transaction): commercial decision delivery
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query (needs approval). Requires Stage 3C.
-- Adds output contract rre-analysis/4 (WAIT = a prepared follow-up message with grounded timing; STOP never a message;
-- no unauthorised commercial terms), founder approval of message AND timing (date, optional time, or an event-based
-- condition, in the business time zone), the business view of the approved message and its timing, the prospect's reply
-- before the scheduled time, and stale-recommendation protection. Earlier contracts (/1-/3) are judged exactly as before.
-- Changes no existing row (new columns are nullable; businesses get time zone Africa/Lagos by default). All-or-nothing;
-- self-check; contains no credentials. Check afterwards: deploy/stage3d_verify.sql. Undo: deploy/stage3d_rollback.sql.
--
-- Source migration (sha256):
--   20261206120000_stage3d_commercial_decision_delivery.sql  cc60e33ab0555d8c3bca1957bf86d4acb307c52e73807717dccf4b3ee477ab90
-- ===================================================================

begin;

do $preflight$
begin
  if to_regclass('private.analysis_jobs') is null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3C is not installed';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'businesses' and column_name = 'time_zone') then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3D is already installed';
  end if;
  if exists (select 1 from public.analyses where status = 'PENDING')
     or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.ai_spend_ledger where status = 'RESERVED')
     or exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): an analysis is in progress (PENDING analysis, ANALYZING case, RESERVED reservation, or a queued/running stage)';
  end if;
  if (select enabled from private.ai_spend_config where id) or (select enabled from private.extraction_spend_config where id = 1) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): spending is ON; switch it off first';
  end if;
end
$preflight$;

-- data fingerprint before the change (dropped at commit): rows hashed as JSON without the new columns, so the self-check
-- proves every existing row (approvals, recommendations, analyses incl. V1-V4, spending, jobs, checkpoints) is unchanged.
create temp table rre_3d_before on commit drop as
select t, n, h from (
  select 'businesses' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.businesses x
  union all select 'approvals' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.approvals x
  union all select 'client_recommendations' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.client_recommendations x
  union all select 'case_transcripts' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.case_transcripts x
  union all select 'case_messages' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.case_messages x
  union all select 'analyses' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.analyses x
  union all select 'cases' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.cases x
  union all select 'ai_spend_ledger' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.ai_spend_ledger x
  union all select 'ai_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.ai_spend_config x
  union all select 'extraction_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.extraction_spend_config x
  union all select 'analysis_jobs' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.analysis_jobs x
  union all select 'analysis_checkpoints' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.analysis_checkpoints x
  union all select 'contact_restrictions' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.contact_restrictions x
  union all select 'outcomes' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.outcomes x
) f;

-- Stage 3D — commercial decision delivery: WAIT means "wait, then send this prepared message".
--
-- 1. Output contract rre-analysis/4 (written by analyst v10 + reviewer v9). It is the /3 shape plus
--    recommendation.follow_up, required for MOVE: WAIT (status COMPLETE, review not rejecting) and forbidden otherwise
--    (STOP never carries a message). follow_up = { message, send_date, send_time, condition, timing_basis, timing_quote,
--    timing_status }:
--      * message: one prepared follow-up (at most one question), stored as the analysis's proposed message;
--      * timing_status GROUNDED: a date and/or an event-based condition, with timing_quote copied verbatim from the
--        conversation; the date is never before the analysis's local date (business time zone);
--      * timing_status FOUNDER_CONFIRM: the conversation does not fix the time — no date or time (never guessed); an
--        event-based condition may still be proposed; the founder decides.
--    Every outgoing message under /4 (follow-up or SEND_MESSAGE/question) may not offer a discount, refund, guarantee,
--    deposit concession or similar term that the seller never stated in the evidence.
--    /1, /2 and /3 are judged exactly as before. For /4 the existing rules run unchanged on the /3 form (follow_up
--    removed; the WAIT follow-up is not a SEND_MESSAGE draft), then the /4 rules are added.
-- 2. Founder approval carries the timing: founder_approve gains send date, optional time and condition (the business's
--    time zone is recorded with them). A WAIT recommendation cannot be approved without a date or an event-based
--    condition; a RED decision carries none; a date is never in the past.
-- 3. The business sees only the approved message, its sending date/time/condition, and may submit the prospect's
--    reply at any time before sending (CLIENT_ACTION_REQUIRED), which makes the recommendation stale. A recommendation
--    whose evidence changed after approval is never actionable (hidden, and "I sent it" is refused).
-- 4. businesses.time_zone (default Africa/Lagos for the Nigerian pilot; any valid IANA zone).
-- No existing row changes (new columns are nullable or defaulted). Rollback: deploy/stage3d_rollback.sql.

-- ================================================================ 1. time zone per business
create function private.valid_time_zone(p text) returns boolean
language plpgsql immutable set search_path = '' as $$
begin
  if p is null or char_length(p) > 64 then
    return false;
  end if;
  perform now() at time zone p;
  return true;
exception when others then
  return false;
end $$;

alter table public.businesses add column time_zone text not null default 'Africa/Lagos' check (private.valid_time_zone(time_zone));

-- ================================================================ 2. timing on approvals and on what the business sees
alter table public.approvals
  add column send_date date,
  add column send_time time,
  add column send_condition text,
  add column send_time_zone text;
alter table public.approvals
  add constraint approvals_send_timing check (
    (send_time is null or send_date is not null)
    and (send_condition is null or (char_length(btrim(send_condition)) between 1 and 300 and send_condition !~* '\[\s*SELLER\s*:'))
    and (classification <> 'RED' or (send_date is null and send_time is null and send_condition is null))
    and ((send_date is null and send_condition is null) or private.valid_time_zone(send_time_zone)));

alter table public.client_recommendations
  add column send_date date,
  add column send_time time,
  add column send_condition text,
  add column send_time_zone text;
alter table public.client_recommendations
  add constraint client_recommendations_send_timing check (
    (send_time is null or send_date is not null)
    and (send_condition is null or (char_length(btrim(send_condition)) between 1 and 300 and send_condition !~* '\[\s*SELLER\s*:'))
    and (classification <> 'RED' or (send_date is null and send_time is null and send_condition is null))
    and ((send_date is null and send_condition is null) or private.valid_time_zone(send_time_zone)));

-- ================================================================ 3. the rre-analysis/4 rules
create function private.cd_date(p text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if p is null or p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return null;
  end if;
  return p::date;
exception when others then
  return null;
end $$;

/** Commercial terms a message may offer only if the seller already stated them in the evidence. */
create function private.cd_commitment_terms() returns text[]
language sql immutable set search_path = '' as $$
  select array['discount', 'refund', 'guarantee', 'warranty', 'waive', 'free of charge', 'for free', 'price reduction',
               'reduce the price', 'lower the price', 'hold the price', 'reserve it for you', 'instalment', 'installment',
               'payment plan', 'no deposit', 'without a deposit', 'cashback', 'cash back']
$$;

create function private.cd_output_problems(p_analysis public.analyses, p_status public.analysis_status, p_output jsonb,
  p_ai_proposed_message text) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  v_p text[] := '{}';
  v_rec jsonb := p_output -> 'recommendation';
  v_fu jsonb := p_output -> 'recommendation' -> 'follow_up';
  v_na_type text := p_output #>> '{recommendation,next_action,type}';
  v_verdict text := p_output #>> '{adversarial_review,verdict}';
  v_has_fu boolean := jsonb_typeof(p_output -> 'recommendation' -> 'follow_up') = 'object';
  v_wait boolean;
  v_msg text;
  v_ids text[];
  v_evidence text;
  v_tz text;
  v_status text;
  v_date date;
  v_term text;
  v_proposed text := nullif(btrim(coalesce(p_ai_proposed_message, '')), '');
begin
  if p_output ->> 'contract_version' is distinct from 'rre-analysis/4' then
    return v_p;
  end if;
  v_wait := p_status = 'COMPLETE' and v_na_type = 'WAIT' and v_verdict is distinct from 'REJECT_RECOMMENDATION';
  if jsonb_typeof(v_rec) = 'object' and v_rec ? 'follow_up' and jsonb_typeof(v_fu) not in ('object', 'null') then
    v_p := array_append(v_p, 'recommendation.follow_up must be an object or null');
  end if;
  if v_has_fu and not v_wait then
    v_p := array_append(v_p, 'recommendation.follow_up is only for MOVE: WAIT (a message prepared for later); STOP and every other move carry none');
  end if;
  if v_wait and not v_has_fu then
    v_p := array_append(v_p, 'MOVE: WAIT needs recommendation.follow_up: the prepared message and when to send it (date, or an event-based condition)');
  end if;

  -- the evidence text of this analysis's snapshot (for verbatim timing quotes and stated commercial terms)
  select coalesce(array_agg(e ->> 'id'), '{}') into v_ids from jsonb_array_elements(coalesce(p_analysis.evidence_manifest -> 'messages', '[]'::jsonb)) e;
  select coalesce(string_agg(lower(private.ac_norm(m.body)), ' '), '') into v_evidence
  from public.case_messages m where m.case_id = p_analysis.case_id and m.id::text = any (v_ids);

  if v_has_fu then
    if private.ac_extra_keys(v_fu, array['message', 'send_date', 'send_time', 'condition', 'timing_basis', 'timing_quote', 'timing_status']) is not null then
      v_p := array_append(v_p, 'recommendation.follow_up: unexpected keys ' || private.ac_extra_keys(v_fu, array['message', 'send_date', 'send_time', 'condition', 'timing_basis', 'timing_quote', 'timing_status']));
    end if;
    v_msg := v_fu ->> 'message';
    if not private.ac_text(v_fu -> 'message', 1000) or btrim(coalesce(v_msg, '')) = 'UNKNOWN' then
      v_p := array_append(v_p, 'recommendation.follow_up.message is required (1-1000 characters)');
    elsif char_length(v_msg) - char_length(replace(v_msg, '?', '')) > 1 then
      v_p := array_append(v_p, 'recommendation.follow_up.message asks more than one question');
    end if;
    v_status := v_fu ->> 'timing_status';
    if v_status is null or v_status not in ('GROUNDED', 'FOUNDER_CONFIRM') then
      v_p := array_append(v_p, 'recommendation.follow_up.timing_status must be GROUNDED or FOUNDER_CONFIRM');
    end if;
    if not private.ac_text(v_fu -> 'timing_basis', 500) then
      v_p := array_append(v_p, 'recommendation.follow_up.timing_basis is required: why this time, or what the founder must confirm (1-500 characters)');
    end if;
    if jsonb_typeof(v_fu -> 'send_date') = 'string' then
      v_date := private.cd_date(v_fu ->> 'send_date');
      if v_date is null then v_p := array_append(v_p, 'recommendation.follow_up.send_date must be a real date YYYY-MM-DD or null'); end if;
    elsif jsonb_typeof(v_fu -> 'send_date') is distinct from 'null' and v_fu ? 'send_date' then
      v_p := array_append(v_p, 'recommendation.follow_up.send_date must be a real date YYYY-MM-DD or null');
    end if;
    if jsonb_typeof(v_fu -> 'send_time') = 'string' then
      if v_fu ->> 'send_time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
        v_p := array_append(v_p, 'recommendation.follow_up.send_time must be HH:MM (24 h) or null');
      end if;
      if jsonb_typeof(v_fu -> 'send_date') is distinct from 'string' then
        v_p := array_append(v_p, 'recommendation.follow_up.send_time needs a send_date');
      end if;
    end if;
    if jsonb_typeof(v_fu -> 'condition') = 'string' and not private.ac_text(v_fu -> 'condition', 300) then
      v_p := array_append(v_p, 'recommendation.follow_up.condition must be 1-300 characters or null');
    end if;
    if v_status = 'FOUNDER_CONFIRM' and (jsonb_typeof(v_fu -> 'send_date') = 'string' or jsonb_typeof(v_fu -> 'send_time') = 'string') then
      v_p := array_append(v_p, 'a timing the conversation does not fix is never guessed: FOUNDER_CONFIRM leaves send_date and send_time empty');
    end if;
    if v_status = 'GROUNDED' then
      if jsonb_typeof(v_fu -> 'send_date') is distinct from 'string' and not private.ac_text(v_fu -> 'condition', 300) then
        v_p := array_append(v_p, 'GROUNDED timing needs a send_date or an event-based condition');
      end if;
      if not private.ac_text(v_fu -> 'timing_quote', 500) then
        v_p := array_append(v_p, 'GROUNDED timing needs timing_quote: the words in the conversation that fix the time');
      elsif position(lower(private.ac_norm(v_fu ->> 'timing_quote')) in v_evidence) = 0 then
        v_p := array_append(v_p, 'recommendation.follow_up.timing_quote does not appear in the conversation');
      end if;
      if v_date is not null then
        select time_zone into v_tz from public.businesses where id = p_analysis.business_id;
        if v_date < (p_analysis.created_at at time zone coalesce(v_tz, 'Africa/Lagos'))::date then
          v_p := array_append(v_p, format('recommendation.follow_up.send_date %s is before the analysis date in the business time zone (%s)', v_date, coalesce(v_tz, 'Africa/Lagos')));
        end if;
      end if;
    end if;
    if v_proposed is null or private.ac_norm(v_proposed) <> private.ac_norm(coalesce(v_msg, '')) then
      v_p := array_append(v_p, 'the proposed message must equal recommendation.follow_up.message');
    end if;
  elsif v_na_type = 'WAIT' and v_proposed is not null then
    v_p := array_append(v_p, 'a WAIT without a prepared follow-up carries no proposed message');
  end if;
  if v_verdict = 'REJECT_RECOMMENDATION' and v_proposed is not null then
    v_p := array_append(v_p, 'a recommendation rejected by the adversarial review allows no proposed message');
  end if;

  -- unauthorised commercial terms in anything meant for the prospect
  v_msg := lower(coalesce(case when v_has_fu then v_fu ->> 'message' end, '') || ' '
                 || coalesce(case when v_na_type in ('SEND_MESSAGE', 'ASK_DIAGNOSTIC_QUESTION') then v_rec #>> '{next_action,text}' end, ''));
  foreach v_term in array private.cd_commitment_terms() loop
    if position(v_term in v_msg) > 0 and position(v_term in v_evidence) = 0 then
      v_p := array_append(v_p, format('the message offers "%s", which the seller never stated (unauthorised commercial term)', v_term));
    end if;
  end loop;
  return v_p;
end $$;

-- The contract entry point: /1, /2, /3 exactly as before; /4 = the existing rules on its /3 form + the /4 rules.
create or replace function private.analysis_output_problems(
  p_analysis public.analyses, p_status public.analysis_status, p_output jsonb, p_ai_classification public.classification,
  p_ai_proposed_message text, p_detected_restrictions jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  v_o jsonb;
begin
  if p_output ->> 'contract_version' = 'rre-analysis/4' then
    v_o := jsonb_set(p_output, '{contract_version}', '"rre-analysis/3"');
    if jsonb_typeof(v_o -> 'recommendation') = 'object' then
      v_o := jsonb_set(v_o, '{recommendation}', (v_o -> 'recommendation') - 'follow_up');
    end if;
    return private.analysis_output_problems_2a(p_analysis, p_status, jsonb_set(v_o, '{contract_version}', '"rre-analysis/2"'), p_ai_classification,
             case when p_output #>> '{recommendation,next_action,type}' = 'WAIT' then null else p_ai_proposed_message end, p_detected_restrictions)
           || private.bdi_output_problems(p_analysis, p_status, v_o)
           || private.cd_output_problems(p_analysis, p_status, p_output, p_ai_proposed_message);
  end if;
  -- rre-analysis/3 has exactly the /2 shape: the existing rules judge it as /2
  return private.analysis_output_problems_2a(p_analysis, p_status,
           case when p_output ->> 'contract_version' = 'rre-analysis/3' then jsonb_set(p_output, '{contract_version}', '"rre-analysis/2"') else p_output end,
           p_ai_classification, p_ai_proposed_message, p_detected_restrictions)
         || private.bdi_output_problems(p_analysis, p_status, p_output);
end $$;

-- ================================================================ 4. founder approval with timing
drop function public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type);
create function public.founder_approve(
  p_case_id uuid,
  p_analysis_id uuid,
  p_expected_evidence_version integer,
  p_classification public.classification,
  p_deal_situation text,
  p_next_action text,
  p_approved_message text,
  p_approval_type public.approval_type,
  p_send_date date default null,
  p_send_time time default null,
  p_send_condition text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.founder_case_for_update(p_case_id);
  v_analysis public.analyses;
  v_latest integer;
  v_message text := nullif(btrim(coalesce(p_approved_message, '')), '');
  v_condition text := nullif(btrim(coalesce(p_send_condition, '')), '');
  v_tz text;
  v_waits boolean;
  v_timed boolean;
  v_id uuid;
begin
  if v_case.workflow_state <> 'AWAITING_ADMIN_REVIEW' then
    perform private.fail('INVALID_STATE', 'case is not awaiting review');
  end if;
  select * into v_analysis from public.analyses where id = p_analysis_id and case_id = v_case.id;
  if not found then
    perform private.fail('NOT_FOUND', 'analysis not found for this case');
  end if;
  select max(version) into v_latest from public.analyses where case_id = v_case.id and status <> 'ERROR';
  if v_analysis.status not in ('COMPLETE', 'INSUFFICIENT_EVIDENCE') or v_analysis.version <> v_latest
     or v_analysis.evidence_version <> v_case.evidence_version
     or p_expected_evidence_version is distinct from v_case.evidence_version then
    perform private.fail('STALE_ANALYSIS', 'evidence or analysis changed; review the latest analysis');
  end if;
  if p_classification is null then
    perform private.fail('VALIDATION', 'classification required');
  end if;
  if p_classification = 'RED' and v_message is not null then
    perform private.fail('VALIDATION', 'a RED decision never carries a message');
  end if;
  if p_classification <> 'RED' and v_message is null then
    perform private.fail('VALIDATION', 'an approved message is required for GREEN and YELLOW');
  end if;
  if p_classification <> 'RED' and private.has_active_restriction(v_case.id) then
    perform private.fail('CONTACT_RESTRICTED', 'contact is restricted; only a RED decision is possible');
  end if;
  if p_approval_type = 'UNCHANGED' and (p_classification is distinct from v_analysis.ai_classification
                                         or v_message is distinct from v_analysis.ai_proposed_message) then
    perform private.fail('VALIDATION', 'UNCHANGED approval must match the analysis proposal');
  end if;
  if p_approval_type = 'MARKED_RED' and p_classification <> 'RED' then
    perform private.fail('VALIDATION', 'MARKED_RED requires RED');
  end if;
  -- Stage 3D: the sending time (business time zone). A WAIT is released only with an approved date or condition.
  select time_zone into v_tz from public.businesses where id = v_case.business_id;
  v_waits := jsonb_typeof(v_analysis.output -> 'recommendation' -> 'follow_up') = 'object';
  v_timed := p_send_date is not null or v_condition is not null;
  if p_classification = 'RED' and (v_timed or p_send_time is not null) then
    perform private.fail('VALIDATION', 'a RED decision carries no sending time');
  end if;
  if v_waits and p_classification <> 'RED' and not v_timed then
    perform private.fail('VALIDATION', 'this recommendation waits: approve a sending date or an event-based condition');
  end if;
  if p_send_time is not null and p_send_date is null then
    perform private.fail('VALIDATION', 'a sending time needs a date');
  end if;
  if p_send_date is not null and p_send_date < (now() at time zone v_tz)::date then
    perform private.fail('VALIDATION', format('the sending date is in the past (%s)', v_tz));
  end if;
  if v_condition is not null and char_length(v_condition) > 300 then
    perform private.fail('VALIDATION', 'the sending condition must be at most 300 characters');
  end if;

  insert into public.approvals (case_id, business_id, analysis_id, founder_id, evidence_version, approval_type,
                                ai_classification, classification, ai_proposed_message, approved_message,
                                deal_situation, next_action, send_date, send_time, send_condition, send_time_zone)
  values (v_case.id, v_case.business_id, v_analysis.id, (select auth.uid()), v_case.evidence_version, p_approval_type,
          v_analysis.ai_classification, p_classification, v_analysis.ai_proposed_message, v_message,
          btrim(p_deal_situation), btrim(p_next_action), p_send_date, p_send_time, v_condition, case when v_timed then v_tz end)
  returning id into v_id;

  insert into public.client_recommendations (case_id, business_id, approval_id, classification, deal_situation, next_action, approved_message,
                                             send_date, send_time, send_condition, send_time_zone)
  values (v_case.id, v_case.business_id, v_id, p_classification, btrim(p_deal_situation), btrim(p_next_action), v_message,
          p_send_date, p_send_time, v_condition, case when v_timed then v_tz end)
  on conflict (case_id) do update set approval_id = excluded.approval_id, classification = excluded.classification,
    deal_situation = excluded.deal_situation, next_action = excluded.next_action,
    approved_message = excluded.approved_message, send_date = excluded.send_date, send_time = excluded.send_time,
    send_condition = excluded.send_condition, send_time_zone = excluded.send_time_zone, published_at = now();

  update public.cases set workflow_state = 'CLIENT_ACTION_REQUIRED', queued_at = null, review_reason = null
  where id = v_case.id;
  perform private.audit('APPROVED', v_case.id, v_case.business_id, 'FOUNDER', 'Recommendation ready',
    jsonb_build_object('approval_id', v_id, 'analysis_version', v_analysis.version, 'classification', p_classification,
                       'ai_classification', v_analysis.ai_classification, 'approval_type', p_approval_type,
                       'evidence_version', v_case.evidence_version, 'send_date', p_send_date, 'send_time', p_send_time,
                       'send_condition', v_condition is not null, 'time_zone', case when v_timed then v_tz end));
  return v_id;
end $$;

-- A RED stop clears any earlier sending time (as it clears the message).
create or replace function public.founder_stop_contact(
  p_case_id uuid,
  p_deal_situation text default 'This prospect is not currently recommended for further recovery attempts.',
  p_next_action text default 'No further contact is recommended.'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.founder_case_for_update(p_case_id);
  v_id uuid;
begin
  if v_case.workflow_state in ('DRAFT', 'ANALYZING') or private.is_terminal(v_case.workflow_state) then
    perform private.fail('INVALID_STATE', 'case cannot be stopped in its current state');
  end if;
  insert into public.approvals (case_id, business_id, analysis_id, founder_id, evidence_version, approval_type,
                                classification, approved_message, deal_situation, next_action)
  values (v_case.id, v_case.business_id, null, (select auth.uid()), v_case.evidence_version, 'MARKED_RED',
          'RED', null, btrim(p_deal_situation), btrim(p_next_action))
  returning id into v_id;
  insert into public.client_recommendations (case_id, business_id, approval_id, classification, deal_situation, next_action, approved_message)
  values (v_case.id, v_case.business_id, v_id, 'RED', btrim(p_deal_situation), btrim(p_next_action), null)
  on conflict (case_id) do update set approval_id = excluded.approval_id, classification = 'RED',
    deal_situation = excluded.deal_situation, next_action = excluded.next_action, approved_message = null,
    send_date = null, send_time = null, send_condition = null, send_time_zone = null, published_at = now();
  update public.cases set workflow_state = 'CLIENT_ACTION_REQUIRED', queued_at = null, review_reason = null
  where id = v_case.id;
  perform private.audit('STOP_CONTACT', v_case.id, v_case.business_id, 'FOUNDER', 'Recommendation ready',
    jsonb_build_object('approval_id', v_id));
  return v_id;
end $$;

-- ================================================================ 5. what the business sees
-- The client-safe projection, plus the approved sending date/time/condition. Recommendation fields appear only while
-- the case awaits client action AND the evidence is unchanged since the approval (a stale recommendation is shown as
-- under review, never as actionable). RED never carries a message or a time. No analysis, reasoning or review.
drop function public.client_list_cases();
create function public.client_list_cases()
returns table (
  id uuid, reference text, product_service text, status text,
  classification public.classification, deal_situation text, next_action text, approved_message text,
  recovery_attempts integer, last_sent_message text, responses_added integer,
  won_deal_value numeric, won_amount_paid numeric, won_payment_date date,
  closed_at timestamptz, updated_at timestamptz,
  send_date date, send_time time, send_condition text, send_time_zone text
)
language sql stable security definer set search_path = '' as $$
  select
    c.id, c.reference, c.product_service,
    case
      when c.workflow_state = 'DRAFT' then 'DRAFT'
      when c.workflow_state in ('SUBMITTED', 'ANALYZING', 'AWAITING_ADMIN_REVIEW', 'PROSPECT_REPLIED', 'REANALYZING') then 'UNDER_REVIEW'
      when c.workflow_state = 'CLIENT_ACTION_REQUIRED' and a.evidence_version is distinct from c.evidence_version then 'UNDER_REVIEW'
      when c.workflow_state = 'CLIENT_ACTION_REQUIRED' then 'ACTION_REQUIRED'
      when c.workflow_state = 'WAITING_FOR_PROSPECT' then 'WAITING'
      else c.workflow_state::text
    end,
    case when x.actionable then r.classification end,
    case when x.actionable then r.deal_situation end,
    case when x.actionable then r.next_action end,
    case when x.actionable and r.classification <> 'RED' then r.approved_message end,
    (select count(*)::integer from public.case_messages m where m.case_id = c.id and m.kind = 'RECOVERY_SENT'),
    (select m.body from public.case_messages m where m.case_id = c.id and m.kind = 'RECOVERY_SENT'
      order by m.attempt desc limit 1),
    (select count(*)::integer from public.case_messages m where m.case_id = c.id and m.kind = 'PROSPECT_RESPONSE'),
    case when o.state = 'WON' then o.deal_value end,
    case when o.state = 'WON' then o.amount_paid end,
    case when o.state = 'WON' then o.payment_date end,
    o.created_at,
    c.updated_at,
    case when x.actionable and r.classification <> 'RED' then r.send_date end,
    case when x.actionable and r.classification <> 'RED' then r.send_time end,
    case when x.actionable and r.classification <> 'RED' then r.send_condition end,
    case when x.actionable and r.classification <> 'RED' then r.send_time_zone end
  from public.cases c
  left join public.client_recommendations r on r.case_id = c.id
  left join public.approvals a on a.id = r.approval_id
  left join public.outcomes o on o.case_id = c.id
  cross join lateral (select c.workflow_state = 'CLIENT_ACTION_REQUIRED' and a.evidence_version is not distinct from c.evidence_version as actionable) x
  where c.business_id = (select private.my_business_id())
  order by c.created_at desc;
$$;

-- "I sent it": refused for a stale recommendation (evidence changed after the approval).
create or replace function public.client_record_sent(p_case_id uuid, p_actual_text text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.client_case_for_update(p_case_id);
  v_rec public.client_recommendations;
  v_actual text := nullif(btrim(coalesce(p_actual_text, '')), '');
  v_attempt integer;
begin
  if v_case.workflow_state <> 'CLIENT_ACTION_REQUIRED' then
    perform private.fail('INVALID_STATE', 'no recommendation is awaiting action');
  end if;
  select * into v_rec from public.client_recommendations where case_id = v_case.id;
  if not found or v_rec.classification = 'RED' or v_rec.approved_message is null then
    perform private.fail('INVALID_STATE', 'there is no approved message to send');
  end if;
  if (select evidence_version from public.approvals where id = v_rec.approval_id) is distinct from v_case.evidence_version then
    perform private.fail('STALE_RECOMMENDATION', 'the conversation changed after this recommendation; it is being reviewed again');
  end if;
  if private.has_active_restriction(v_case.id) then
    perform private.fail('CONTACT_RESTRICTED', 'contact with this prospect is restricted');
  end if;
  if p_actual_text is not null and v_actual is null then
    perform private.fail('VALIDATION', 'paste the exact message you sent');
  end if;

  select count(*) + 1 into v_attempt from public.case_messages where case_id = v_case.id and kind = 'RECOVERY_SENT';
  insert into public.case_messages (case_id, business_id, kind, body, attempt, approval_id, sent_exactly, created_by)
  values (v_case.id, v_case.business_id, 'RECOVERY_SENT', coalesce(v_actual, v_rec.approved_message), v_attempt,
          v_rec.approval_id, v_actual is null or v_actual = v_rec.approved_message, (select auth.uid()));
  update public.cases set workflow_state = 'WAITING_FOR_PROSPECT', evidence_version = evidence_version + 1
  where id = v_case.id;
  perform private.audit('MESSAGE_SENT', v_case.id, v_case.business_id, 'CLIENT', format('Message sent (attempt %s)', v_attempt),
    jsonb_build_object('attempt', v_attempt, 'sent_exactly', v_actual is null or v_actual = v_rec.approved_message));
end $$;

-- The prospect's reply can be submitted while waiting for it AND before the recommended message was sent (the prospect
-- replied before the scheduled time): either way the case goes back for review and the recommendation is stale.
create or replace function public.client_add_response(p_case_id uuid, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.client_case_for_update(p_case_id);
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
begin
  if v_case.workflow_state not in ('WAITING_FOR_PROSPECT', 'CLIENT_ACTION_REQUIRED') then
    perform private.fail('INVALID_STATE', 'responses can be added only while a recommendation is open or the prospect is awaited');
  end if;
  if v_text is null or char_length(v_text) > 5000 then
    perform private.fail('VALIDATION', 'response must be 1 to 5000 characters');
  end if;
  if (select count(*) from public.case_messages where case_id = v_case.id and kind = 'PROSPECT_RESPONSE'
        and created_at > now() - interval '1 day') >= 10 then
    perform private.fail('RATE_LIMITED', 'daily response limit reached for this case');
  end if;

  insert into public.case_messages (case_id, business_id, kind, body, created_by)
  values (v_case.id, v_case.business_id, 'PROSPECT_RESPONSE', v_text, (select auth.uid()));
  update public.cases set workflow_state = 'PROSPECT_REPLIED', evidence_version = evidence_version + 1,
    review_reason = 'PROSPECT_RESPONSE', queued_at = now()
  where id = v_case.id;
  perform private.audit('RESPONSE_ADDED', v_case.id, v_case.business_id, 'CLIENT', 'Prospect response added — under review');
end $$;

-- ================================================================ 6. privileges
revoke all on function private.valid_time_zone(text), private.cd_date(text), private.cd_commitment_terms(),
  private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text),
  public.client_list_cases() from public, anon, authenticated, service_role;
grant execute on function public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text),
  public.client_list_cases() to authenticated;

do $postcheck$
declare v_problems text[] := array[]::text[];
begin
  if position('cd_output_problems' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) = 0
     or position('analysis_output_problems_2a' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) = 0
     or position('bdi_output_problems' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) = 0 then
    v_problems := v_problems || 'the contract does not run the earlier rules and the /4 rules'::text;
  end if;
  if to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type)') is not null
     or to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text)') is null then
    v_problems := v_problems || 'founder_approve signature'::text;
  end if;
  if position('send_time_zone text' in pg_get_function_result('public.client_list_cases()'::regprocedure)) = 0 then
    v_problems := v_problems || 'client_list_cases columns'::text;
  end if;
  if has_function_privilege('anon', 'public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.client_list_cases()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.client_list_cases()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)', 'EXECUTE')
     or has_function_privilege('service_role', 'private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)', 'EXECUTE') then
    v_problems := v_problems || 'privileges'::text;
  end if;
  if exists (select 1 from public.businesses where time_zone is distinct from 'Africa/Lagos') then
    v_problems := v_problems || 'existing businesses must get Africa/Lagos'::text;
  end if;
  if (select enabled from private.ai_spend_config where id) or (select enabled from private.extraction_spend_config where id = 1) then
    v_problems := v_problems || 'spending must stay OFF'::text;
  end if;
  if exists (
       select 1 from rre_3d_before b join (
         select 'businesses' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.businesses x
         union all select 'approvals' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.approvals x
         union all select 'client_recommendations' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.client_recommendations x
         union all select 'case_transcripts' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.case_transcripts x
         union all select 'case_messages' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.case_messages x
         union all select 'analyses' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.analyses x
         union all select 'cases' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.cases x
         union all select 'ai_spend_ledger' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.ai_spend_ledger x
         union all select 'ai_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.ai_spend_config x
         union all select 'extraction_spend_config' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.extraction_spend_config x
         union all select 'analysis_jobs' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.analysis_jobs x
         union all select 'analysis_checkpoints' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from private.analysis_checkpoints x
         union all select 'contact_restrictions' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.contact_restrictions x
         union all select 'outcomes' t, count(*) n, md5(coalesce(string_agg(md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text), ',' order by md5((to_jsonb(x) - 'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone')::text)), '')) h from public.outcomes x
       ) a on a.t = b.t
       where a.n <> b.n or a.h <> b.h) then
    v_problems := v_problems || 'existing data changed'::text;
  end if;
  if array_length(v_problems, 1) > 0 then
    raise exception 'DEPLOYMENT ROLLED BACK (nothing changed): %', array_to_string(v_problems, '; ');
  end if;
  raise notice 'Self-check passed: rre-analysis/4 (earlier contracts unchanged), founder approval of message and timing, business view of the approved timing, reply before sending, stale protection; spending OFF; every existing row unchanged.';
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '3D', 'migrations', jsonb_build_array(
  jsonb_build_object('file', '20261206120000_stage3d_commercial_decision_delivery.sql', 'sha256', 'cc60e33ab0555d8c3bca1957bf86d4acb307c52e73807717dccf4b3ee477ab90'))));

commit;
