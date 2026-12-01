-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3A-1 DEPLOYMENT (single transaction): founder-only transcript review
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query (needs approval).
-- Requires Stage 3A installed. Replaces seven functions (same names and signatures, so grants and the deployed Edge
-- Functions are unchanged) and two read policies so that only the founder can read, edit, reorder or confirm an
-- extracted transcript or view the screenshots. Changes no data, spending value, prompt, extraction or analysis
-- logic; existing jobs, checkpoints and transcript versions are kept. All-or-nothing. Contains no credentials.
-- Check afterwards: deploy/stage3a1_verify.sql.
--
-- Source migration (sha256):
--   20261203120000_stage3a1_founder_review.sql  0b653779478121b91155584cfa44dc28eb789dd66c6eae285cabd80f855a364d
-- ===================================================================

begin;

do $preflight$
begin
  if to_regclass('public.case_transcripts') is null or to_regprocedure('public.client_confirm_transcript(uuid, integer, text)') is null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3A is not installed';
  end if;
end
$preflight$;

-- Stage 3A-1 — founder-only transcript review (architectural correction, 2 Dec 2026).
-- Screenshot intelligence is only another way to SUBMIT a conversation; the commercial workflow is unchanged. The
-- business submits and later receives only the founder-approved suggestion. Everything between — the extracted
-- transcript, duplicate and conflict resolution, corrections, screenshot order, confirmation, viewing the screenshots —
-- is founder-only, enforced here in the database (and therefore for every API path and Edge Function that calls these).
--   * client_transcript_state, client_save_transcript_version, client_confirm_transcript,
--     client_request_transcript_reorder, client_authorize_screenshot_view: founder only (a business member gets
--     NOT_FOUND or FORBIDDEN). Names unchanged so the deployed Edge Functions keep working without redeployment.
--   * internal_save_reordered_transcript: the requester must be the founder.
--   * case_transcripts and case_transcript_heads rows: founder only (extraction jobs and images already were).
--   * the business's case history (client_get_case) no longer lists internal transcript steps (drafted, edited,
--     reordered, confirmed), including rows written before this change; those audit events carry no client label now.
-- Unchanged: extraction, budget gates, analysis, prompts, spending, the business's submission and recommendation
-- permissions, tenant isolation. Existing transcripts, jobs and checkpoints are kept as they are (no data change).

create or replace function public.client_transcript_state(p_case_id uuid) returns jsonb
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
  if not found or not private.is_founder() then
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

create or replace function public.client_save_transcript_version(p_case_id uuid, p_based_on_version integer, p_transcript jsonb, p_edit_summary text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.case_for_transcript(p_case_id);
  v_latest integer;
  v_problems text[];
  v_id uuid;
begin
  if not private.is_founder() then
    perform private.fail('FORBIDDEN', 'only the founder edits the transcript');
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
  perform private.audit('TRANSCRIPT_VERSION_SAVED', v_case.id, v_case.business_id, 'FOUNDER', null,
    jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1));
  return jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1,
                            'sha256', (select sha256 from public.case_transcripts where id = v_id));
end $$;

create or replace function public.client_confirm_transcript(p_case_id uuid, p_version integer, p_sha256 text) returns jsonb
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
  if not private.is_founder() then
    perform private.fail('FORBIDDEN', 'only the founder confirms the transcript');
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
  -- analysis, until the founder resolves each one. Every group found by the reading itself (the latest draft written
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
  -- confirmation until the founder rebuilds the transcript in the right order or states that the order is right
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
  values (v_case.id, v_case.business_id, v_latest + 1, 'CONFIRMED', v_draft.transcript, v_draft.sha256, v_draft.version, 'Confirmed by the founder', (select auth.uid()))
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
  perform private.audit('TRANSCRIPT_CONFIRMED', v_case.id, v_case.business_id, 'FOUNDER', null,
    jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1, 'sha256', v_draft.sha256, 'message_id', v_msg,
                       'superseded_transcript_id', v_old.transcript_id));
  return jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1, 'message_id', v_msg);
end $$;

create or replace function public.client_request_transcript_reorder(p_case_id uuid, p_order integer[], p_based_on_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.case_for_transcript(p_case_id);
  v_latest public.case_transcripts;
  v_job uuid;
  v_positions integer[];
begin
  if not private.is_founder() then
    perform private.fail('FORBIDDEN', 'only the founder changes the order of the screenshots');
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

create or replace function public.internal_save_reordered_transcript(p_case_id uuid, p_job_id uuid, p_order integer[], p_based_on_version integer,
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
  if not exists (select 1 from public.founders where user_id = p_requested_by) then
    perform private.fail('FORBIDDEN', 'the order can only be changed by the founder');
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
          p_job_id, format('Rebuilt from the stored readings in the order chosen by the founder: %s', array_to_string(p_order, ', ')), p_requested_by)
  returning id into v_id;
  perform private.audit('TRANSCRIPT_REORDERED', p_case_id, v_case.business_id, 'FOUNDER', null,
    jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1, 'job_id', p_job_id, 'requested_by', p_requested_by,
                       'upload_order', to_jsonb(v_positions), 'from_order', coalesce(v_previous, to_jsonb(v_positions)), 'to_order', to_jsonb(p_order)));
  return jsonb_build_object('transcript_id', v_id, 'version', v_latest + 1);
end $$;

create or replace function public.client_authorize_screenshot_view(p_case_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases;
begin
  if (select auth.uid()) is null then
    perform private.fail('FORBIDDEN', 'sign-in required');
  end if;
  select * into v_case from public.cases where id = p_case_id;
  if not found or not private.is_founder() then
    perform private.fail('NOT_FOUND', 'case not found');
  end if;
  if v_case.conversation_source <> 'SCREENSHOTS' then
    perform private.fail('VALIDATION', 'not a screenshot case');
  end if;
  if (select count(*) from public.audit_log where action = 'SCREENSHOTS_VIEWED' and actor = (select auth.uid())
        and at > now() - interval '1 hour') >= 30 then
    perform private.fail('RATE_LIMITED', 'too many screenshot views; try again later');
  end if;
  perform private.audit('SCREENSHOTS_VIEWED', v_case.id, v_case.business_id, 'FOUNDER',
    null, jsonb_build_object('positions', (select jsonb_agg(s.position order by s.position) from public.case_screenshots s
                                          where s.case_id = v_case.id and s.file_deleted_at is null)));
  return jsonb_build_object('expires_in_seconds', 300, 'screenshots',
    coalesce((select jsonb_agg(jsonb_build_object('position', s.position, 'storage_path', s.storage_path, 'sha256', s.sha256) order by s.position)
              from public.case_screenshots s where s.case_id = v_case.id and s.file_deleted_at is null), '[]'::jsonb));
end $$;

drop policy if exists case_transcripts_select on public.case_transcripts;
create policy case_transcripts_select on public.case_transcripts for select to authenticated
  using ((select private.is_founder()));
drop policy if exists case_transcript_heads_select on public.case_transcript_heads;
create policy case_transcript_heads_select on public.case_transcript_heads for select to authenticated
  using ((select private.is_founder()));

-- the business's case timeline: internal transcript steps are founder-side work and never shown to the business
create or replace function public.client_get_case(p_case_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  select to_jsonb(v) || jsonb_build_object('history', coalesce((
      select jsonb_agg(jsonb_build_object('at', a.at, 'label', a.client_label) order by a.at, a.id)
      from public.audit_log a where a.case_id = v.id and a.client_label is not null
        and a.action not in ('TRANSCRIPT_DRAFTED', 'TRANSCRIPT_VERSION_SAVED', 'TRANSCRIPT_REORDERED', 'TRANSCRIPT_CONFIRMED')), '[]'::jsonb))
    into v_result
  from public.client_list_cases() v
  where v.id = p_case_id;
  if v_result is null then
    perform private.fail('NOT_FOUND', 'case not found');
  end if;
  return v_result;
end $$;

do $postcheck$
declare
  v_problems text[] := array[]::text[];
  v_fn text;
begin
  foreach v_fn in array array['client_transcript_state(uuid)', 'client_save_transcript_version(uuid, integer, jsonb, text)',
    'client_confirm_transcript(uuid, integer, text)', 'client_request_transcript_reorder(uuid, integer[], integer)',
    'client_authorize_screenshot_view(uuid)'] loop
    if position('is_member' in pg_get_functiondef(('public.' || v_fn)::regprocedure)) > 0
       or position('is_founder()' in pg_get_functiondef(('public.' || v_fn)::regprocedure)) = 0 then
      v_problems := array_append(v_problems, v_fn);
    end if;
  end loop;
  if position('public.founders' in pg_get_functiondef('public.internal_save_reordered_transcript(uuid, uuid, integer[], integer, jsonb, uuid)'::regprocedure)) = 0 then
    v_problems := array_append(v_problems, 'internal_save_reordered_transcript');
  end if;
  if position('TRANSCRIPT_CONFIRMED' in pg_get_functiondef('public.client_get_case(uuid)'::regprocedure)) = 0 then
    v_problems := array_append(v_problems, 'client_get_case history filter');
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('case_transcripts', 'case_transcript_heads')
             and position('is_member' in coalesce(qual, '')) > 0) then
    v_problems := array_append(v_problems, 'transcript read policies');
  end if;
  if array_length(v_problems, 1) > 0 then
    raise exception 'DEPLOYMENT ROLLED BACK (nothing changed): not founder-only: %', array_to_string(v_problems, ', ');
  end if;
  raise notice 'Self-check passed: transcript review, confirmation, reordering, state and screenshot viewing are founder-only.';
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '3A-1', 'migrations', jsonb_build_array(
  jsonb_build_object('file', '20261203120000_stage3a1_founder_review.sql', 'sha256', '0b653779478121b91155584cfa44dc28eb789dd66c6eae285cabd80f855a364d'))));

commit;
-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run.
