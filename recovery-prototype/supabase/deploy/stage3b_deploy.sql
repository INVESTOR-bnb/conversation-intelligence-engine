-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3B DEPLOYMENT (single transaction): Buyer Decision Intelligence contract
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query (needs approval).
-- Requires Stage 3A-1. Adds stricter analysis-contract rules (transcript quote attribution; prospect statements vs
-- events; one MOVE for rre-analysis/3) by renaming the existing contract function and wrapping it, so every existing
-- rule runs unchanged. Corrects the header of FUTURE transcript confirmations. Changes no table, data, policy,
-- client grant, spending value or prompt. All-or-nothing; self-check; contains no credentials.
-- Check afterwards: deploy/stage3b_verify.sql. Undo: deploy/stage3b_rollback.sql.
--
-- Source migration (sha256):
--   20261204120000_stage3b_buyer_decision_intelligence.sql  3cf1e1e55e196a72480a07165fa4f43bca965bdf227505b0d7cf1a0c1df7df01
-- ===================================================================

begin;

do $preflight$
begin
  if to_regprocedure('public.client_get_case(uuid)') is null
     or position('TRANSCRIPT_CONFIRMED' in pg_get_functiondef('public.client_get_case(uuid)'::regprocedure)) = 0 then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3A-1 is not installed';
  end if;
  if to_regprocedure('private.analysis_output_problems_2a(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)') is not null then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): Stage 3B is already installed';
  end if;
  if exists (select 1 from public.analyses where status = 'PENDING')
     or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): an analysis is in progress (PENDING analysis, ANALYZING case, or a RESERVED/HELD reservation)';
  end if;
  if (select enabled from private.ai_spend_config where id) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): analysis spending is ON; switch it off first';
  end if;
  if (select enabled from private.extraction_spend_config where id = 1) then
    raise exception 'DEPLOYMENT REFUSED (nothing changed): screenshot extraction spending is ON; switch it off first';
  end if;
end
$preflight$;

-- data fingerprint before the change (dropped at commit): the self-check proves no existing row changed
create temp table rre_3b_before on commit drop as
select t, n, h from (
  select 'case_transcripts' t, count(*) n, md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) h from public.case_transcripts x
  union all select 'case_transcript_heads', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.case_transcript_heads x
  union all select 'case_messages', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.case_messages x
  union all select 'analyses', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.analyses x
  union all select 'ai_spend_ledger', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from private.ai_spend_ledger x
  union all select 'ai_spend_config', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from private.ai_spend_config x
  union all select 'extraction_spend_config', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from private.extraction_spend_config x
  union all select 'screenshot_extraction_images', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.screenshot_extraction_images x
  union all select 'cases', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.cases x
) f;

-- Stage 3B — Buyer Decision Intelligence (five-book framework) + the hosted-baseline corrections (2 Dec 2026).
-- Contract changes are ADDITIVE: every existing rule is kept unchanged (the previous function is renamed and called
-- first); this migration only adds stricter rules. Nothing is relabelled automatically.
--   1. Transcript quote attribution (every contract version). When an observation cites the confirmed screenshot
--      transcript, its quote is matched against the STRUCTURED transcript (case_transcripts), not the rendered text:
--      actor PROSPECT needs the quote inside a PROSPECT (CUSTOMER) message, actor SELLER inside a SELLER (BUSINESS)
--      message. A quote found under both speakers (identical words) or spanning messages is refused as ambiguous.
--      SYSTEM, OTHER and UNCLEAR messages are never a prospect statement. Quoted reply previews belong to nobody.
--   2. A STATED_BY_PROSPECT hypothesis that rests on the transcript needs a prospect STATEMENT (a TEXT message):
--      a deleted message, a call or a shared file is an event, never a statement.
--   3. rre-analysis/3 (the Stage 3B pipeline): the strategy names exactly ONE move — DISCOVER, CLARIFY, RESOLVE,
--      ADVANCE, WAIT or STOP — consistent with pursue and next_action (STOP = DO_NOT_PURSUE + STOP_CONTACT; WAIT =
--      WAIT; DISCOVER/CLARIFY = one question; RESOLVE/ADVANCE = SEND_MESSAGE). /1 and /2 outputs are unaffected.
--   4. Future transcript confirmations say "confirmed by the founder" and name the speaker labels. Existing
--      transcript messages are immutable and unchanged.
-- No table, data, policy, grant to clients, spending value or prompt is changed here.

create or replace function private.render_transcript(p_t jsonb, p_version integer, p_screenshots integer, p_at timestamptz) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_lines text[] := '{}';
  v_m jsonb;
  v_label text;
  v_line text;
  v_when text;
  v_flags jsonb;
begin
  v_lines := array_append(v_lines, format('RRE confirmed transcript v%s · %s messages · from %s screenshot(s) · confirmed by the founder %s · speakers: CUSTOMER = the prospect, BUSINESS = the seller',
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

-- which speakers' transcript messages contain this quote (normalised whitespace), as SPEAKER:KIND
create function private.ac_transcript_speakers(p_message_id uuid, p_quote text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct (tm ->> 'speaker') || ':' || (tm ->> 'kind')), '{}')
  from public.case_messages m
  join public.case_transcripts t on t.id = m.transcript_id
  cross join lateral jsonb_array_elements(t.transcript -> 'messages') tm
  where m.id = p_message_id and m.origin = 'CONFIRMED_TRANSCRIPT'
    and length(private.ac_norm(p_quote)) > 0
    and strpos(private.ac_norm(tm ->> 'text'), private.ac_norm(p_quote)) > 0
$$;

-- the Stage 3B additions; returns only NEW problems
create function private.bdi_output_problems(p_analysis public.analyses, p_status public.analysis_status, p_output jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  v_p text[] := '{}';
  v_o record;
  v_e record;
  v_h record;
  v_sp text[];
  v_transcript boolean;
  v_rec jsonb := p_output -> 'recommendation';
  v_strategy text := coalesce(p_output -> 'recommendation' ->> 'strategy', '');
  v_type text := p_output -> 'recommendation' -> 'next_action' ->> 'type';
  v_pursue text := p_output -> 'recommendation' ->> 'pursue';
  v_text text := coalesce(p_output -> 'recommendation' -> 'next_action' ->> 'text', '');
  v_moves text[];
  v_move text;
begin
  if jsonb_typeof(p_output) is distinct from 'object' then return v_p; end if;
  -- 1. attribution of transcript quotes
  for v_o in select o, i from jsonb_array_elements(private.ac_arr(p_output -> 'observations')) with ordinality as t(o, i) loop
    continue when v_o.o ->> 'actor' not in ('PROSPECT', 'SELLER');
    for v_e in select e, j from jsonb_array_elements(private.ac_arr(v_o.o -> 'evidence')) with ordinality as u(e, j) loop
      continue when v_e.e ->> 'type' is distinct from 'MESSAGE' or (v_e.e ->> 'message_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
      select exists (select 1 from public.case_messages m where m.id = (v_e.e ->> 'message_id')::uuid and m.case_id = p_analysis.case_id
                       and m.origin = 'CONFIRMED_TRANSCRIPT') into v_transcript;
      continue when not v_transcript;
      v_sp := private.ac_transcript_speakers((v_e.e ->> 'message_id')::uuid, v_e.e ->> 'quote');
      if not exists (select 1 from unnest(v_sp) s where split_part(s, ':', 1) = v_o.o ->> 'actor') then
        v_p := array_append(v_p, format('observations[%s].evidence[%s]: the quote is not inside one %s message of the transcript (actor %s)',
          v_o.i - 1, v_e.j - 1, case v_o.o ->> 'actor' when 'PROSPECT' then 'CUSTOMER' else 'BUSINESS' end, v_o.o ->> 'actor'));
      elsif exists (select 1 from unnest(v_sp) s where split_part(s, ':', 1) <> v_o.o ->> 'actor') then
        v_p := array_append(v_p, format('observations[%s].evidence[%s]: the quote also appears in a message of another speaker; quote enough of the %s message to be unambiguous',
          v_o.i - 1, v_e.j - 1, case v_o.o ->> 'actor' when 'PROSPECT' then 'CUSTOMER' else 'BUSINESS' end));
      end if;
    end loop;
  end loop;
  -- 2. a transcript-based "stated by the prospect" needs a prospect statement, not an event
  for v_h in select h, i from jsonb_array_elements(private.ac_arr(p_output -> 'hypotheses')) with ordinality as t(h, i) loop
    continue when v_h.h ->> 'basis' is distinct from 'STATED_BY_PROSPECT';
    if exists (select 1 from jsonb_array_elements_text(private.ac_arr(v_h.h -> 'supporting_observations')) s
               join jsonb_array_elements(private.ac_arr(p_output -> 'observations')) o on o ->> 'id' = s
               cross join lateral jsonb_array_elements(private.ac_arr(o -> 'evidence')) e
               join public.case_messages m on m.id::text = e ->> 'message_id' and m.case_id = p_analysis.case_id and m.origin = 'CONFIRMED_TRANSCRIPT'
               where o ->> 'actor' = 'PROSPECT')
       and not exists (select 1 from jsonb_array_elements_text(private.ac_arr(v_h.h -> 'supporting_observations')) s
               join jsonb_array_elements(private.ac_arr(p_output -> 'observations')) o on o ->> 'id' = s
               cross join lateral jsonb_array_elements(private.ac_arr(o -> 'evidence')) e
               where o ->> 'actor' = 'PROSPECT'
                 and ((e ->> 'type' = 'MESSAGE' and not exists (select 1 from public.case_messages m where m.id::text = e ->> 'message_id' and m.origin = 'CONFIRMED_TRANSCRIPT'))
                      or 'PROSPECT:TEXT' = any (private.ac_transcript_speakers(nullif(e ->> 'message_id', '')::uuid, e ->> 'quote')))) then
      v_p := array_append(v_p, format('hypotheses[%s] is not supported by a quoted prospect statement (a CUSTOMER text message of the transcript); label it HYPOTHESIS', v_h.i - 1));
    end if;
  end loop;
  -- 3. one move, consistent with the recommendation (rre-analysis/3 only)
  if p_output ->> 'contract_version' = 'rre-analysis/3' and p_status = 'COMPLETE' and v_strategy <> 'UNKNOWN' then
    select array_agg(x[1]) into v_moves from regexp_matches(v_strategy, '(?<!NEXT )\mMOVE:\s*([A-Z_]+)\M', 'g') as x;
    if coalesce(cardinality(v_moves), 0) <> 1 or v_moves[1] not in ('DISCOVER', 'CLARIFY', 'RESOLVE', 'ADVANCE', 'WAIT', 'STOP') then
      v_p := array_append(v_p, 'recommendation.strategy must name exactly one MOVE: DISCOVER, CLARIFY, RESOLVE, ADVANCE, WAIT or STOP');
    else
      v_move := v_moves[1];
      if v_move = 'STOP' and (v_pursue is distinct from 'DO_NOT_PURSUE' or v_type is distinct from 'STOP_CONTACT') then
        v_p := array_append(v_p, 'MOVE: STOP needs DO_NOT_PURSUE and STOP_CONTACT');
      elsif v_move = 'WAIT' and v_type is distinct from 'WAIT' then
        v_p := array_append(v_p, 'MOVE: WAIT needs WAIT as the next action');
      elsif v_move in ('DISCOVER', 'CLARIFY') and (v_type not in ('ASK_DIAGNOSTIC_QUESTION', 'SEND_MESSAGE') or strpos(v_text, '?') = 0) then
        v_p := array_append(v_p, format('MOVE: %s needs one question as the next action', v_move));
      elsif v_move in ('RESOLVE', 'ADVANCE') and v_type is distinct from 'SEND_MESSAGE' then
        v_p := array_append(v_p, format('MOVE: %s needs SEND_MESSAGE as the next action', v_move));
      end if;
      if v_type = 'STOP_CONTACT' and v_move <> 'STOP' then v_p := array_append(v_p, 'STOP_CONTACT needs MOVE: STOP'); end if;
      if v_type = 'WAIT' and v_move <> 'WAIT' then v_p := array_append(v_p, 'a WAIT next action needs MOVE: WAIT'); end if;
      if v_move in ('DISCOVER', 'CLARIFY', 'RESOLVE', 'ADVANCE')
         and (length(v_text) - length(replace(v_text, '?', ''))) > 1 then
        v_p := array_append(v_p, 'the message asks more than one question');
      end if;
    end if;
  end if;
  return v_p;
end $$;

-- the contract = every existing rule (unchanged, renamed) + the Stage 3B additions
alter function private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb) rename to analysis_output_problems_2a;
create function private.analysis_output_problems(
  p_analysis public.analyses, p_status public.analysis_status, p_output jsonb, p_ai_classification public.classification,
  p_ai_proposed_message text, p_detected_restrictions jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
begin
  -- rre-analysis/3 has exactly the /2 shape: the existing rules judge it as /2
  return private.analysis_output_problems_2a(p_analysis, p_status,
           case when p_output ->> 'contract_version' = 'rre-analysis/3' then jsonb_set(p_output, '{contract_version}', '"rre-analysis/2"') else p_output end,
           p_ai_classification, p_ai_proposed_message, p_detected_restrictions)
         || private.bdi_output_problems(p_analysis, p_status, p_output);
end $$;

revoke all on function private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb), private.bdi_output_problems(public.analyses, public.analysis_status, jsonb),
  private.ac_transcript_speakers(uuid, text) from public, anon, authenticated, service_role;

do $postcheck$
declare v_problems text[] := array[]::text[];
begin
  if to_regprocedure('private.analysis_output_problems_2a(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)') is null then v_problems := v_problems || 'the 2A contract was not kept'::text; end if;
  if position('analysis_output_problems_2a' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) = 0
     or position('bdi_output_problems' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) = 0 then
    v_problems := v_problems || 'the contract does not run both rule sets'::text;
  end if;
  if position('confirmed by the founder' in pg_get_functiondef('private.render_transcript(jsonb, integer, integer, timestamptz)'::regprocedure)) = 0 then
    v_problems := v_problems || 'transcript header'::text;
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'private' and p.proname in ('analysis_output_problems', 'analysis_output_problems_2a', 'bdi_output_problems', 'ac_transcript_speakers')
               and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or has_function_privilege('anon', p.oid, 'EXECUTE')
                    or has_function_privilege('service_role', p.oid, 'EXECUTE'))) then
    v_problems := v_problems || 'a contract function is callable by an API role'::text;
  end if;
  if exists (
       select 1 from rre_3b_before b join (
         select 'case_transcripts' t, count(*) n, md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) h from public.case_transcripts x
         union all select 'case_transcript_heads', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.case_transcript_heads x
         union all select 'case_messages', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.case_messages x
         union all select 'analyses', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.analyses x
         union all select 'ai_spend_ledger', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from private.ai_spend_ledger x
         union all select 'ai_spend_config', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from private.ai_spend_config x
         union all select 'extraction_spend_config', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from private.extraction_spend_config x
         union all select 'screenshot_extraction_images', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.screenshot_extraction_images x
         union all select 'cases', count(*), md5(coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '')) from public.cases x
       ) a on a.t = b.t
       where a.n <> b.n or a.h <> b.h) then
    v_problems := v_problems || 'existing data changed'::text;
  end if;
  if array_length(v_problems, 1) > 0 then
    raise exception 'DEPLOYMENT ROLLED BACK (nothing changed): %', array_to_string(v_problems, '; ');
  end if;
  raise notice 'Self-check passed: the 2A contract runs unchanged, the Stage 3B rules run after it, future headers corrected; transcripts, messages, analyses, spending records, cases and extraction checkpoints unchanged.';
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '3B', 'migrations', jsonb_build_array(
  jsonb_build_object('file', '20261204120000_stage3b_buyer_decision_intelligence.sql', 'sha256', '3cf1e1e55e196a72480a07165fa4f43bca965bdf227505b0d7cf1a0c1df7df01'))));

commit;
-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run.
