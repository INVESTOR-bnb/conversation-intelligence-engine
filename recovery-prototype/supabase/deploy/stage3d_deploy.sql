-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3D DEPLOYMENT (single transaction): commercial decision delivery
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query (needs approval). Requires Stage 3C.
-- Adds output contract rre-analysis/4 (WAIT = a prepared follow-up message with grounded timing; STOP never a message;
-- commercial terms declared with their authority: request, discussion, pending approval or explicit seller
-- authorisation, and only the last can support a commitment; a relative date resolved only from a reliable written date), founder approval of message AND timing (date, optional time, or an event-based
-- condition, in the business time zone), the business view of the approved message and its timing, the prospect's reply
-- before the scheduled time, and stale-recommendation protection. Earlier contracts (/1-/3) are judged exactly as before.
-- Changes no existing row (new columns are nullable; businesses get time zone Africa/Lagos by default). All-or-nothing;
-- self-check; contains no credentials. Check afterwards: deploy/stage3d_verify.sql. Undo: deploy/stage3d_rollback.sql.
--
-- Source migration (sha256):
--   20261206120000_stage3d_commercial_decision_delivery.sql  b21920d9aa73620648952125f0a319282500b50deef0481889c81347f268594c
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

-- ---------------------------------------------------------------- 3D-2: commercial authority and timing (deterministic part)
-- Mirrors supabase/functions/_shared/analysis-pipeline/deliveryRules.ts (same rules, same wording). The pattern
-- functions below are GENERATED from TERM_PATTERNS, DAY_PATTERNS, TENTATIVE and CONDITIONAL_MARK there (JavaScript \b
-- written \y); tests/unit/commercialAuthority.spec.ts fails if the copies differ. These rules refuse what is certainly
-- wrong; they are not semantic safety (paraphrases outside the lexicon are left to the reviewer and the founder).
create function private.cd_term_patterns() returns jsonb
language sql immutable set search_path = '' as $f$ select $j$[["PRICE","\\ydiscount"],["PRICE","\\y[0-9]+ ?(%|percent) off\\y"],["PRICE","\\y(knock|take|shave|slash)(ing)? [a-z0-9 ,%]{0,24}\\yoff\\y"],["PRICE","\\y(reduce|reduced|lower|lowered|drop|dropped|cut|bring down|come down on) (the |your |our |its )?price"],["PRICE","\\yprice (reduction|cut|drop|match|freeze)"],["PRICE","\\y(special|best|final|reduced|better|lower|discounted) price\\y"],["PRICE","\\y(hold|keep|freeze|lock) (the |your |this |that )?price\\y"],["PRICE","\\ycheaper\\y"],["PRICE","\\y(free of charge|for free|complimentary|at no (extra |additional )?cost|on the house|on us)\\y"],["PRICE","\\ycash ?back\\y"],["PRICE","\\yfree (delivery|shipping|transport|installation|setup|survey|inspection|service|servicing|maintenance|upgrade|gift|extras?|month|months|trial|session|consultation)\\y"],["DEPOSIT","\\yno deposit\\y"],["DEPOSIT","\\ywithout (a |any |the )?deposit\\y"],["DEPOSIT","\\y(waive|waived|waiving|skip|skipped|reduce|reduced|lower|lowered|smaller|halve|half)( the| your| a| that)? deposit\\y"],["DEPOSIT","\\ydeposit (is |can be |will be )?(waived|not needed|not required|refundable|reduced|optional)\\y"],["DEPOSIT","\\yno need (for|to pay) (a |the |any )?deposit\\y"],["REFUND","\\yrefund"],["REFUND","\\ymoney back\\y"],["REFUND","\\yreimburs"],["GUARANTEE","\\yguarant"],["GUARANTEE","\\ywarrant(y|ies)\\y"],["GUARANTEE","\\y(i|we) promise\\y"],["GUARANTEE","\\y(i|we) assure you\\y"],["AVAILABILITY","\\y(still|is|are|it's|it is|now|currently|definitely) available\\y"],["AVAILABILITY","\\yin stock\\y"],["AVAILABILITY","\\y(still|we) (have|got) (it|one|them)\\y"],["AVAILABILITY","\\y(hold|keep|reserve|set aside|save)(d)? (it|one|them|the [a-z]+|this [a-z]+) (for you|for your)"],["AVAILABILITY","\\yreserve it\\y"],["PAYMENT_TERMS","\\yinstal(l)?ments?\\y"],["PAYMENT_TERMS","\\ypayment plan"],["PAYMENT_TERMS","\\ypay (in )?(half|part|parts|bits|stages|small small)\\y"],["PAYMENT_TERMS","\\ysplit (the |your )?(payment|cost|price|amount)\\y"],["PAYMENT_TERMS","\\ybalance (later|after|on delivery|when)\\y"],["PAYMENT_TERMS","\\ypay (on|after) delivery\\y"],["PAYMENT_TERMS","\\ypay later\\y"],["PAYMENT_TERMS","\\yspread (the )?(payment|cost)"]]$j$::jsonb $f$;
create function private.cd_day_patterns() returns jsonb
language sql immutable set search_path = '' as $f$ select $j$[["ISO","([0-9]{4})-([0-9]{2})-([0-9]{2})(?![0-9])"],["NUMERIC","(?<![0-9/])([0-9]{1,2})/([0-9]{1,2})(/([0-9]{2,4}))?(?![0-9/])"],["DAY_MONTH","\\y([0-9]{1,2})(st|nd|rd|th)? (of )?(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\y(,? ([0-9]{4}))?"],["MONTH_DAY","\\y(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\y ([0-9]{1,2})(st|nd|rd|th)?\\y(,? ([0-9]{4}))?"],["ORDINAL","\\y(the )?([0-9]{1,2})(st|nd|rd|th)\\y"],["NEXT_TOMORROW","\\ynext tomorrow\\y"],["DAY_AFTER","\\y(the )?day after tomorrow\\y"],["TOMORROW","\\y(tomorrow|tmrw|tmr|tomoro|tomorow)\\y"],["TODAY","\\y(today|tonight|this (morning|afternoon|evening)|later today)\\y"],["IN_N","\\yin ([0-9]{1,2}|a|an|one|two|three|four|five|six|seven|ten|fourteen) (day|days|week|weeks)\\y"],["WEEKDAY","\\y(next |this |coming |on )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\\y"],["RANGE","\\y(next week|this week|weekend|next month|this month|end of (the )?(week|month)|month end|month-end|payday|pay day|salary|few days|couple of days|few weeks|soon|later)\\y"]]$j$::jsonb $f$;
create function private.cd_tentative_re() returns text
language sql immutable set search_path = '' as $f$ select $r$\y(can't|cannot|can not|won't|will not|unable|not able|not possible|impossible|no way|maybe|might|may be|perhaps|possibly|probably|not sure|let me (check|ask|see|confirm)|i('ll| will) (check|ask|see|confirm|try)|(ask|check with|confirm with) (my |the |our )?(manager|boss|oga|owner|management|office|accounts?)|management|approval|approve|see if|try to|could be|can't promise|cannot promise|subject to)\y$r$::text $f$;
create function private.cd_conditional_re() returns text
language sql immutable set search_path = '' as $f$ select $r$\?|\y(if|whether|check|confirm|ask|find out|let you know|see if|possible|subject to|depends|depending)\y$r$::text $f$;

/** {category, match} for every commercial term in a message (first match per pattern, in pattern order). */
create function private.cd_term_hits(p_text text) returns jsonb
language plpgsql immutable security definer set search_path = '' as $$
declare
  v_t text := lower(private.ac_norm(p_text));
  v_out jsonb := '[]'::jsonb;
  v_e record;
  v_m text[];
begin
  for v_e in select e ->> 0 as category, e ->> 1 as pattern from jsonb_array_elements(private.cd_term_patterns()) with ordinality u(e, i) order by i loop
    v_m := regexp_match(v_t, '(' || v_e.pattern || ')');
    if v_m is not null then
      v_out := v_out || jsonb_build_array(jsonb_build_object('category', v_e.category, 'match', v_m[1]));
    end if;
  end loop;
  return v_out;
end $$;

create function private.cd_ymd(p_y integer, p_m integer, p_d integer) returns date
language plpgsql immutable set search_path = '' as $$
begin
  return make_date(p_y, p_m, p_d);
exception when others then
  return null;
end $$;

create function private.cd_month(p text) returns integer
language sql immutable set search_path = '' as $$
  select (strpos('janfebmaraprmayjunjulaugsepoctnovdec', left(lower(p), 3)) + 2) / 3
$$;

/** day/month of a numeric date: {day, month}; {0, 0} = ambiguous (both ≤ 12 and different); null = impossible. */
create function private.cd_numeric(p_a integer, p_b integer) returns integer[]
language sql immutable set search_path = '' as $$
  select case
    when p_a < 1 or p_b < 1 or p_a > 31 or p_b > 31 then null
    when p_a > 12 and p_b <= 12 then array[p_a, p_b]
    when p_b > 12 and p_a <= 12 then array[p_b, p_a]
    when p_a > 12 and p_b > 12 then null
    when p_a = p_b then array[p_a, p_a]
    else array[0, 0] end
$$;

/** The full calendar date at the START of a chat date label or timestamp line, else null (deliveryRules.fullDate). */
create function private.cd_full_date(p text) returns date
language plpgsql immutable security definer set search_path = '' as $$
declare
  v_s text := lower(private.ac_norm(p));
  v_m text[];
  v_n integer[];
  v_month constant text := '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
begin
  if p is null then return null; end if;
  v_s := regexp_replace(v_s, '^\[', '');
  v_s := regexp_replace(v_s, '^(sunday|monday|tuesday|wednesday|thursday|friday|saturday),? ', '');
  v_m := regexp_match(v_s, '^([0-9]{4})-([0-9]{2})-([0-9]{2})(?![0-9])');
  if v_m is not null then return private.cd_ymd(v_m[1]::integer, v_m[2]::integer, v_m[3]::integer); end if;
  v_m := regexp_match(v_s, '^([0-9]{1,2})(st|nd|rd|th)? (of )?' || v_month || '\y,? ([0-9]{4})(?![0-9])');
  if v_m is not null then return private.cd_ymd(v_m[5]::integer, private.cd_month(v_m[4]), v_m[1]::integer); end if;
  v_m := regexp_match(v_s, '^' || v_month || '\y ([0-9]{1,2})(st|nd|rd|th)?,? ([0-9]{4})(?![0-9])');
  if v_m is not null then return private.cd_ymd(v_m[4]::integer, private.cd_month(v_m[1]), v_m[2]::integer); end if;
  v_m := regexp_match(v_s, '^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})(?![0-9])');
  if v_m is not null then
    v_n := private.cd_numeric(v_m[1]::integer, v_m[2]::integer);
    if v_n is null or v_n[1] = 0 then return null; end if;
    return private.cd_ymd(v_m[3]::integer, v_n[2], v_n[1]);
  end if;
  return null;
end $$;

/** Every day expression of a timing quote (deliveryRules.dayExpressions): [{kind, text, day, month, year, days, weekday}]. */
create function private.cd_day_exprs(p_quote text) returns jsonb
language plpgsql immutable security definer set search_path = '' as $$
declare
  v_s text := ' ' || lower(private.ac_norm(p_quote)) || ' ';
  v_out jsonb := '[]'::jsonb;
  v_e record;
  v_m text[];
  v_n integer[];
  v_x jsonb;
  v_k integer;
begin
  for v_e in select e ->> 0 as id, e ->> 1 as pattern from jsonb_array_elements(private.cd_day_patterns()) with ordinality u(e, i) order by i loop
    loop
      v_m := regexp_match(v_s, '(' || v_e.pattern || ')');
      exit when v_m is null;
      v_x := case v_e.id
        when 'ISO' then jsonb_build_object('kind', 'DATE', 'day', v_m[4]::integer, 'month', v_m[3]::integer, 'year', v_m[2]::integer)
        when 'DAY_MONTH' then jsonb_build_object('kind', 'DATE', 'day', v_m[2]::integer, 'month', private.cd_month(v_m[5]), 'year', v_m[7]::integer)
        when 'MONTH_DAY' then jsonb_build_object('kind', 'DATE', 'day', v_m[3]::integer, 'month', private.cd_month(v_m[2]), 'year', v_m[6]::integer)
        when 'ORDINAL' then jsonb_build_object('kind', 'DATE', 'day', v_m[3]::integer, 'month', null, 'year', null)
        when 'DAY_AFTER' then jsonb_build_object('kind', 'OFFSET', 'days', 2)
        when 'TOMORROW' then jsonb_build_object('kind', 'OFFSET', 'days', 1)
        when 'TODAY' then jsonb_build_object('kind', 'OFFSET', 'days', 0)
        when 'WEEKDAY' then case when v_m[2] = 'next ' then jsonb_build_object('kind', 'UNRESOLVABLE')
          else jsonb_build_object('kind', 'WEEKDAY', 'weekday', array_position(array['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'], v_m[3]) - 1) end
        else jsonb_build_object('kind', 'UNRESOLVABLE') end;
      if v_e.id = 'NUMERIC' then
        v_n := private.cd_numeric(v_m[2]::integer, v_m[3]::integer);
        v_x := case when v_n is null or v_n[1] = 0 then jsonb_build_object('kind', 'UNRESOLVABLE')
          else jsonb_build_object('kind', 'DATE', 'day', v_n[1], 'month', v_n[2],
                 'year', case when v_m[5] is null then null when length(v_m[5]) = 2 then 2000 + v_m[5]::integer else v_m[5]::integer end) end;
      elsif v_e.id = 'IN_N' then
        v_k := case when v_m[2] ~ '^[0-9]+$' then v_m[2]::integer
          else (jsonb_build_object('a', 1, 'an', 1, 'one', 1, 'two', 2, 'three', 3, 'four', 4, 'five', 5, 'six', 6, 'seven', 7, 'ten', 10, 'fourteen', 14) ->> v_m[2])::integer end;
        v_x := jsonb_build_object('kind', 'OFFSET', 'days', case when v_m[3] like 'week%' then 7 * v_k else v_k end);
      end if;
      v_out := v_out || jsonb_build_array(v_x || jsonb_build_object('text', btrim(v_m[1])));
      v_s := regexp_replace(v_s, v_e.pattern, ' # ');
    end loop;
  end loop;
  return v_out;
end $$;

/** deliveryRules.timingQuoteProblems: a GROUNDED date must be the one the quoted words fix, from the day they were written. */
create function private.cd_timing_quote_problems(p_quote text, p_date date, p_written date) returns text[]
language plpgsql immutable security definer set search_path = '' as $$
declare
  w constant text := 'recommendation.follow_up.send_date';
  v_days constant text[] := array['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  v_ex jsonb := private.cd_day_exprs(p_quote);
  v_p text[] := '{}';
  v_e jsonb;
  v_has_month boolean;
  v_fixed boolean := false;
  v_rel jsonb := '[]'::jsonb;
  v_expected date;
  v_delta integer;
  v_no_day constant text := ': timing_quote states no day or date; a date the conversation does not state is not GROUNDED (use FOUNDER_CONFIRM or an event condition)';
begin
  if jsonb_array_length(v_ex) = 0 then
    return array[w || v_no_day];
  end if;
  select e into v_e from jsonb_array_elements(v_ex) with ordinality u(e, i) where e ->> 'kind' = 'UNRESOLVABLE' order by i limit 1;
  if v_e is not null then
    return array[format('%s: "%s" in timing_quote does not fix one day (ambiguous or a range); use FOUNDER_CONFIRM', w, v_e ->> 'text')];
  end if;
  v_has_month := exists (select 1 from jsonb_array_elements(v_ex) e where e ->> 'kind' = 'DATE' and e ->> 'month' is not null);
  for v_e in select e from jsonb_array_elements(v_ex) with ordinality u(e, i) order by i loop
    if v_e ->> 'kind' = 'DATE' then
      v_fixed := true;
      if (v_e ->> 'day')::integer <> extract(day from p_date)
         or (v_e ->> 'month' is not null and (v_e ->> 'month')::integer <> extract(month from p_date))
         or (v_e ->> 'year' is not null and (v_e ->> 'year')::integer <> extract(year from p_date)) then
        v_p := v_p || format('%s %s does not match the date "%s" stated in timing_quote', w, p_date, v_e ->> 'text');
      end if;
    elsif v_e ->> 'kind' = 'WEEKDAY' and v_has_month then
      if extract(dow from p_date)::integer <> (v_e ->> 'weekday')::integer then
        v_p := v_p || format('%s %s is not a %s ("%s")', w, p_date, v_days[(v_e ->> 'weekday')::integer + 1], v_e ->> 'text');
      end if;
    end if;
    if v_e ->> 'kind' = 'OFFSET' or (v_e ->> 'kind' = 'WEEKDAY' and not v_has_month) then
      v_rel := v_rel || jsonb_build_array(v_e);
    end if;
  end loop;
  if jsonb_array_length(v_rel) > 0 then
    if p_written is null then
      return array[format('%s: "%s" is relative and the day it was written is not reliably known (no full chat date for that message); the date cannot be resolved: use FOUNDER_CONFIRM', w, v_rel -> 0 ->> 'text')];
    end if;
    for v_e in select e from jsonb_array_elements(v_rel) with ordinality u(e, i) order by i loop
      v_expected := null;
      if v_e ->> 'kind' = 'OFFSET' then
        v_expected := p_written + (v_e ->> 'days')::integer;
      else
        v_delta := ((v_e ->> 'weekday')::integer - extract(dow from p_written)::integer + 7) % 7;
        if v_delta = 0 then
          v_p := v_p || format('%s: "%s" was written on a %s (%s): today or a week later is ambiguous; use FOUNDER_CONFIRM', w, v_e ->> 'text', v_days[(v_e ->> 'weekday')::integer + 1], p_written);
          continue;
        end if;
        v_expected := p_written + v_delta;
      end if;
      if v_expected is distinct from p_date then
        v_p := v_p || format('%s %s does not match "%s" written on %s (expected %s)', w, p_date, v_e ->> 'text', p_written, v_expected);
      end if;
    end loop;
    v_fixed := true;
  end if;
  if not v_fixed then
    v_p := v_p || (w || v_no_day);
  end if;
  return v_p;
end $$;

/** The snapshot's evidence messages of an analysis. */
create function private.cd_evidence(p_analysis public.analyses) returns setof public.case_messages
language sql stable security definer set search_path = '' as $$
  select m.* from public.case_messages m
  where m.case_id = p_analysis.case_id
    and m.id::text in (select e ->> 'id' from jsonb_array_elements(coalesce(p_analysis.evidence_manifest -> 'messages', '[]'::jsonb)) e)
$$;

/** Who wrote the evidence that contains the quote (normalised whitespace, case-sensitive): SELLER, PROSPECT, OTHER, UNKNOWN. */
create function private.cd_quote_speakers(p_analysis public.analyses, p_quote text) returns text[]
language sql stable security definer set search_path = '' as $$
  with ev as (select * from private.cd_evidence(p_analysis) m
              where length(private.ac_norm(p_quote)) > 0 and strpos(private.ac_norm(m.body), private.ac_norm(p_quote)) > 0)
  select coalesce(array_agg(distinct s order by s), '{}') from (
    select case tm ->> 'speaker' when 'SELLER' then 'SELLER' when 'PROSPECT' then 'PROSPECT' else 'OTHER' end as s
    from ev join public.case_transcripts t on t.id = ev.transcript_id
    cross join lateral jsonb_array_elements(t.transcript -> 'messages') tm
    where ev.origin = 'CONFIRMED_TRANSCRIPT' and strpos(private.ac_norm(tm ->> 'text'), private.ac_norm(p_quote)) > 0
    union all
    select case ev.kind when 'RECOVERY_SENT' then 'SELLER' when 'PROSPECT_RESPONSE' then 'PROSPECT' else 'UNKNOWN' end
    from ev where ev.origin is distinct from 'CONFIRMED_TRANSCRIPT') x
$$;

/**
 * The day the quoted words were written: only when every occurrence carries the same full chat date (a confirmed
 * transcript's date label, or the timestamp starting the line of a pasted chat). Otherwise null (deliveryRules/writtenDate).
 */
create function private.cd_written_date(p_analysis public.analyses, p_quote text) returns date
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := lower(private.ac_norm(p_quote));
  v_dates date[] := '{}';
  v_unknown boolean := false;
  v_m public.case_messages;
  v_hits integer;
  v_d date;
  v_line text;
  v_tm jsonb;
begin
  for v_m in select * from private.cd_evidence(p_analysis) loop
    continue when position(v_q in lower(private.ac_norm(v_m.body))) = 0;
    v_hits := 0;
    if v_m.origin = 'CONFIRMED_TRANSCRIPT' then
      for v_tm in select tm from public.case_transcripts t cross join lateral jsonb_array_elements(t.transcript -> 'messages') tm
                  where t.id = v_m.transcript_id loop
        continue when position(v_q in lower(private.ac_norm(v_tm ->> 'text'))) = 0;
        v_hits := v_hits + 1;
        v_d := private.cd_full_date(concat_ws(' ', nullif(v_tm ->> 'date_label', ''), nullif(v_tm ->> 'time_raw', '')));
        if v_d is null then v_unknown := true; else v_dates := v_dates || v_d; end if;
      end loop;
    elsif v_m.kind = 'PASTED_CONVERSATION' then
      for v_line in select regexp_split_to_table(v_m.body, E'\n') loop
        continue when position(v_q in lower(private.ac_norm(v_line))) = 0;
        v_hits := v_hits + 1;
        v_d := private.cd_full_date(v_line);
        if v_d is null then v_unknown := true; else v_dates := v_dates || v_d; end if;
      end loop;
    else
      v_hits := 1;
      v_unknown := true;
    end if;
    if v_hits = 0 then v_unknown := true; end if;
  end loop;
  if v_unknown or cardinality(v_dates) = 0 or (select count(distinct d) from unnest(v_dates) d) <> 1 then
    return null;
  end if;
  return v_dates[1];
end $$;

/** deliveryRules.commercialProblems: every commercial term declared; a commitment only with verified seller authority. */
create function private.cd_commercial_problems(p_analysis public.analyses, p_terms jsonb, p_outgoing text) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  v_p text[] := '{}';
  v_t record;
  w text;
  v_cat text;
  v_auth text;
  v_use text;
  v_q text;
  v_sp text[];
  v_extra text;
  v_covered text[] := '{}';
  v_seen text[] := '{}';
  v_h jsonb;
  v_out text := lower(private.ac_norm(p_outgoing));
begin
  if p_terms is not null and jsonb_typeof(p_terms) not in ('array', 'null') then
    return array['recommendation.commercial_terms must be an array or null'];
  end if;
  for v_t in select e, i from jsonb_array_elements(case when jsonb_typeof(p_terms) = 'array' then p_terms else '[]'::jsonb end) with ordinality u(e, i) order by i loop
    w := format('recommendation.commercial_terms[%s]', v_t.i - 1);
    if jsonb_typeof(v_t.e) is distinct from 'object' then
      v_p := v_p || (w || ' must be an object');
      continue;
    end if;
    v_extra := private.ac_extra_keys(v_t.e, array['term', 'category', 'authority', 'quote', 'message_use']);
    if v_extra is not null then v_p := v_p || format('%s: unexpected keys %s', w, v_extra); end if;
    if jsonb_typeof(v_t.e -> 'term') is distinct from 'string' or private.ac_norm(v_t.e ->> 'term') = '' or char_length(v_t.e ->> 'term') > 200 then
      v_p := v_p || (w || '.term is required (1-200 characters)');
    end if;
    v_cat := v_t.e ->> 'category';
    v_auth := v_t.e ->> 'authority';
    v_use := v_t.e ->> 'message_use';
    if v_cat is null or v_cat not in ('PRICE', 'DEPOSIT', 'REFUND', 'GUARANTEE', 'AVAILABILITY', 'PAYMENT_TERMS', 'OTHER') then
      v_p := v_p || (w || '.category must be one of PRICE, DEPOSIT, REFUND, GUARANTEE, AVAILABILITY, PAYMENT_TERMS, OTHER');
    end if;
    if v_auth is null or v_auth not in ('PROSPECT_REQUEST', 'SELLER_DISCUSSED', 'PENDING_APPROVAL', 'SELLER_AUTHORIZED') then
      v_p := v_p || (w || '.authority must be one of PROSPECT_REQUEST, SELLER_DISCUSSED, PENDING_APPROVAL, SELLER_AUTHORIZED');
    end if;
    if v_use is null or v_use not in ('NONE', 'CONDITIONAL', 'COMMITS') then
      v_p := v_p || (w || '.message_use must be NONE, CONDITIONAL or COMMITS');
    end if;
    v_q := case when jsonb_typeof(v_t.e -> 'quote') = 'string' then v_t.e ->> 'quote' else '' end;
    if private.ac_norm(v_q) = '' or char_length(v_q) > 500 then
      v_p := v_p || (w || '.quote is required: the words in the conversation (1-500 characters)');
      continue;
    end if;
    if not exists (select 1 from private.cd_evidence(p_analysis) m where strpos(private.ac_norm(m.body), private.ac_norm(v_q)) > 0) then
      v_p := v_p || (w || '.quote does not appear in the conversation');
      continue;
    end if;
    v_sp := private.cd_quote_speakers(p_analysis, v_q);
    if v_auth = 'SELLER_AUTHORIZED' then
      if not ('SELLER' = any (v_sp)) then
        v_p := v_p || (w || ': SELLER_AUTHORIZED needs the seller''s own words (a BUSINESS line of a confirmed transcript or a message the business sent); the speaker of this quote cannot be verified');
      elsif cardinality(v_sp) > 1 then
        v_p := v_p || (w || ': the quote also appears in words not written by the seller; quote enough of the seller''s message to be unambiguous');
      elsif lower(private.ac_norm(v_q)) ~ private.cd_tentative_re() then
        v_p := v_p || (w || ': the seller''s words are tentative, refused or await approval; label it SELLER_DISCUSSED or PENDING_APPROVAL, never SELLER_AUTHORIZED');
      end if;
    elsif v_auth in ('SELLER_DISCUSSED', 'PENDING_APPROVAL') and not ('SELLER' = any (v_sp)) and not ('UNKNOWN' = any (v_sp)) then
      v_p := v_p || format('%s: %s needs words written by the seller', w, v_auth);
    elsif v_auth = 'PROSPECT_REQUEST' and not ('PROSPECT' = any (v_sp)) and not ('UNKNOWN' = any (v_sp)) then
      v_p := v_p || (w || ': PROSPECT_REQUEST needs words written by the prospect');
    end if;
    if v_use = 'COMMITS' and v_auth is distinct from 'SELLER_AUTHORIZED' then
      v_p := v_p || format('%s: a message may commit to a term only when the seller explicitly authorised it (authority %s); write a clarifying or conditional message instead', w, coalesce(v_auth, 'undefined'));
    end if;
    if v_use = 'CONDITIONAL' and v_out !~ private.cd_conditional_re() then
      v_p := v_p || (w || ': message_use CONDITIONAL, but the message neither asks nor makes the term conditional');
    end if;
    if v_use in ('CONDITIONAL', 'COMMITS') then v_covered := v_covered || v_cat; end if;
  end loop;
  for v_h in select h from jsonb_array_elements(private.cd_term_hits(p_outgoing)) with ordinality u(h, i) order by i loop
    continue when (v_h ->> 'category') = any (v_covered) or (v_h ->> 'category') = any (v_seen);
    v_seen := v_seen || (v_h ->> 'category');
    v_p := v_p || format('the message mentions a %s term ("%s") that recommendation.commercial_terms does not declare (unauthorised commercial term)', v_h ->> 'category', v_h ->> 'match');
  end loop;
  return v_p;
end $$;

/** The date the analyst wrote its answer: a reviewer-only recovery reuses the original analyst (its analysis's day). */
create function private.cd_reference_at(p_analysis public.analyses) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce((select o.created_at from private.ai_spend_ledger l join public.analyses o on o.id = l.analyst_reused_from
                   where l.analysis_id = p_analysis.id), p_analysis.created_at)
$$;

/**
 * Does this analysis wait (MOVE: WAIT, or a prepared follow-up)? Its message is released only with a time. A recommendation
 * the review rejected is not a WAIT (its stored "WAIT" only withholds the draft; the founder decides freely).
 */
create function private.cd_waits(p_output jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce((p_output #>> '{recommendation,next_action,type}' = 'WAIT'
                   or jsonb_typeof(p_output #> '{recommendation,follow_up}') = 'object')
                  and p_output #>> '{adversarial_review,verdict}' is distinct from 'REJECT_RECOMMENDATION', false)
$$;

/**
 * A released recommendation that would mislead the business: an earlier WAIT approved with a message but no date or
 * condition (possible before Stage 3D). Kept as recorded, but never shown as actionable; the founder re-approves it
 * with a time.
 */
create function private.cd_held(p_case_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.client_recommendations r
    join public.approvals a on a.id = r.approval_id
    join public.analyses an on an.id = a.analysis_id
    where r.case_id = p_case_id and r.classification <> 'RED' and r.approved_message is not null
      and r.send_date is null and r.send_condition is null and private.cd_waits(an.output))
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
      elsif v_date is not null then
        -- 3D-2: the date the quoted words fix, counted from the day they were written (never the analysis date)
        v_p := v_p || private.cd_timing_quote_problems(v_fu ->> 'timing_quote', v_date, private.cd_written_date(p_analysis, v_fu ->> 'timing_quote'));
      end if;
      if v_date is not null then
        select time_zone into v_tz from public.businesses where id = p_analysis.business_id;
        -- the analyst's own day (a reviewer-only recovery keeps the original analyst's day; an expired date is then
        -- reconfirmed by the founder at approval, never moved silently)
        if v_date < (private.cd_reference_at(p_analysis) at time zone coalesce(v_tz, 'Africa/Lagos'))::date then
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

  -- commercial authority: every term in an outgoing message declared; a commitment only with verified seller authority
  v_p := v_p || private.cd_commercial_problems(p_analysis, v_rec -> 'commercial_terms',
    coalesce(case when v_has_fu then v_fu ->> 'message' end, '') || ' '
    || coalesce(case when v_na_type in ('SEND_MESSAGE', 'ASK_DIAGNOSTIC_QUESTION') then v_rec #>> '{next_action,text}' end, ''));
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
      v_o := jsonb_set(v_o, '{recommendation}', (v_o -> 'recommendation') - 'follow_up' - 'commercial_terms');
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
  -- 3D-2: a held earlier WAIT (released without a time) is re-approved from CLIENT_ACTION_REQUIRED
  if v_case.workflow_state <> 'AWAITING_ADMIN_REVIEW'
     and not (v_case.workflow_state = 'CLIENT_ACTION_REQUIRED' and private.cd_held(v_case.id)) then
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
  v_waits := private.cd_waits(v_analysis.output); -- any WAIT, of any contract (a /3 WAIT too), or a prepared follow-up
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
      when c.workflow_state = 'CLIENT_ACTION_REQUIRED' and private.cd_held(c.id) then 'UNDER_REVIEW'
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
  cross join lateral (select c.workflow_state = 'CLIENT_ACTION_REQUIRED' and a.evidence_version is not distinct from c.evidence_version
                             and not private.cd_held(c.id) as actionable) x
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
  if private.cd_held(v_case.id) then
    perform private.fail('STALE_RECOMMENDATION', 'this recommendation is being reviewed again before it can be sent');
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

-- The founder's list of held earlier WAIT recommendations (each needs a re-approval with a time).
create function public.founder_held_recommendations() returns table (case_id uuid)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_founder() then
    perform private.fail('FORBIDDEN', 'founder only');
  end if;
  return query select c.id from public.cases c where c.workflow_state = 'CLIENT_ACTION_REQUIRED' and private.cd_held(c.id);
end $$;

-- ================================================================ 6. privileges
revoke all on function private.valid_time_zone(text), private.cd_date(text),
  private.cd_term_patterns(), private.cd_day_patterns(), private.cd_tentative_re(), private.cd_conditional_re(),
  private.cd_term_hits(text), private.cd_ymd(integer, integer, integer), private.cd_month(text), private.cd_numeric(integer, integer),
  private.cd_full_date(text), private.cd_day_exprs(text), private.cd_timing_quote_problems(text, date, date),
  private.cd_evidence(public.analyses), private.cd_quote_speakers(public.analyses, text), private.cd_written_date(public.analyses, text),
  private.cd_commercial_problems(public.analyses, jsonb, text), private.cd_reference_at(public.analyses), private.cd_waits(jsonb),
  private.cd_held(uuid), private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function public.founder_held_recommendations() from public, anon, authenticated, service_role;
grant execute on function public.founder_held_recommendations() to authenticated;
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
  if position('cd_commercial_problems' in pg_get_functiondef('private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)'::regprocedure)) = 0
     or position('cd_timing_quote_problems' in pg_get_functiondef('private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)'::regprocedure)) = 0
     or private.cd_timing_quote_problems('back on Friday', '2026-12-11', '2026-12-07') <> '{}'::text[]
     or cardinality(private.cd_timing_quote_problems('back on Friday', '2026-12-11', null)) <> 1
     or jsonb_array_length(private.cd_term_hits('we can knock 10% off and waive the deposit')) <> 3 then
    v_problems := v_problems || 'the 3D-2 commercial-authority and timing rules are not active'::text;
  end if;
  if has_function_privilege('anon', 'public.founder_held_recommendations()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.founder_held_recommendations()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.cd_commercial_problems(public.analyses, jsonb, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.cd_held(uuid)', 'EXECUTE') then
    v_problems := v_problems || 'privileges (3D-2)'::text;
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
  raise notice 'Self-check passed: rre-analysis/4 (earlier contracts unchanged), founder approval of message and timing, business view of the approved timing, reply before sending, stale protection, commercial authority and deterministic timing, earlier WAITs without a time held; spending OFF; every existing row unchanged.';
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '3D', 'migrations', jsonb_build_array(
  jsonb_build_object('file', '20261206120000_stage3d_commercial_decision_delivery.sql', 'sha256', 'b21920d9aa73620648952125f0a319282500b50deef0481889c81347f268594c'))));

commit;
