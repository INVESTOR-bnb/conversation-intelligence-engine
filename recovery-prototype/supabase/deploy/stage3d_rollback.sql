-- Stage 3D ROLLBACK (single transaction; needs approval). Restores the Stage 3B contract entry point (rre-analysis/1-/3),
-- the earlier founder_approve, founder_stop_contact, client_list_cases, client_record_sent and client_add_response, and
-- removes the timing columns and the business time zone. Refuses while an analysis is in progress or while an approved
-- recommendation with a sending time is open to a business (it would lose its timing), or while an earlier WAIT
-- recommendation is held (it would be shown as "send now" again). Stored analyses (including
-- rre-analysis/4 outputs) and every approval row are kept.
begin;
do $pre$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'businesses' and column_name = 'time_zone') then
    raise exception 'ROLLBACK REFUSED (nothing changed): Stage 3D is not installed';
  end if;
  if exists (select 1 from public.analyses where status = 'PENDING') or exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then
    raise exception 'ROLLBACK REFUSED (nothing changed): an analysis is in progress';
  end if;
  if exists (select 1 from public.client_recommendations r join public.cases c on c.id = r.case_id
             where c.workflow_state = 'CLIENT_ACTION_REQUIRED' and (r.send_date is not null or r.send_condition is not null)) then
    raise exception 'ROLLBACK REFUSED (nothing changed): a business has an open recommendation with an approved sending time';
  end if;
  if exists (select 1 from public.cases c where c.workflow_state = 'CLIENT_ACTION_REQUIRED' and private.cd_held(c.id)) then
    raise exception 'ROLLBACK REFUSED (nothing changed): an earlier WAIT recommendation is held (it would be shown to the business as "send now" again); re-approve it with a time or stop contact first';
  end if;
end
$pre$;

create or replace function private.analysis_output_problems(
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

drop function private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text);
drop function private.cd_date(text);

drop function public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text);
create function public.founder_approve(
  p_case_id uuid,
  p_analysis_id uuid,
  p_expected_evidence_version integer,
  p_classification public.classification,
  p_deal_situation text,
  p_next_action text,
  p_approved_message text,
  p_approval_type public.approval_type
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.founder_case_for_update(p_case_id);
  v_analysis public.analyses;
  v_latest integer;
  v_message text := nullif(btrim(coalesce(p_approved_message, '')), '');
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

  insert into public.approvals (case_id, business_id, analysis_id, founder_id, evidence_version, approval_type,
                                ai_classification, classification, ai_proposed_message, approved_message,
                                deal_situation, next_action)
  values (v_case.id, v_case.business_id, v_analysis.id, (select auth.uid()), v_case.evidence_version, p_approval_type,
          v_analysis.ai_classification, p_classification, v_analysis.ai_proposed_message, v_message,
          btrim(p_deal_situation), btrim(p_next_action))
  returning id into v_id;

  insert into public.client_recommendations (case_id, business_id, approval_id, classification, deal_situation, next_action, approved_message)
  values (v_case.id, v_case.business_id, v_id, p_classification, btrim(p_deal_situation), btrim(p_next_action), v_message)
  on conflict (case_id) do update set approval_id = excluded.approval_id, classification = excluded.classification,
    deal_situation = excluded.deal_situation, next_action = excluded.next_action,
    approved_message = excluded.approved_message, published_at = now();

  update public.cases set workflow_state = 'CLIENT_ACTION_REQUIRED', queued_at = null, review_reason = null
  where id = v_case.id;
  perform private.audit('APPROVED', v_case.id, v_case.business_id, 'FOUNDER', 'Recommendation ready',
    jsonb_build_object('approval_id', v_id, 'analysis_version', v_analysis.version, 'classification', p_classification,
                       'ai_classification', v_analysis.ai_classification, 'approval_type', p_approval_type,
                       'evidence_version', v_case.evidence_version));
  return v_id;
end $$;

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
    deal_situation = excluded.deal_situation, next_action = excluded.next_action, approved_message = null, published_at = now();
  update public.cases set workflow_state = 'CLIENT_ACTION_REQUIRED', queued_at = null, review_reason = null
  where id = v_case.id;
  perform private.audit('STOP_CONTACT', v_case.id, v_case.business_id, 'FOUNDER', 'Recommendation ready',
    jsonb_build_object('approval_id', v_id));
  return v_id;
end $$;

drop function public.client_list_cases();
create function public.client_list_cases()
returns table (
  id uuid, reference text, product_service text, status text,
  classification public.classification, deal_situation text, next_action text, approved_message text,
  recovery_attempts integer, last_sent_message text, responses_added integer,
  won_deal_value numeric, won_amount_paid numeric, won_payment_date date,
  closed_at timestamptz, updated_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select
    c.id, c.reference, c.product_service,
    case
      when c.workflow_state = 'DRAFT' then 'DRAFT'
      when c.workflow_state in ('SUBMITTED', 'ANALYZING', 'AWAITING_ADMIN_REVIEW', 'PROSPECT_REPLIED', 'REANALYZING') then 'UNDER_REVIEW'
      when c.workflow_state = 'CLIENT_ACTION_REQUIRED' then 'ACTION_REQUIRED'
      when c.workflow_state = 'WAITING_FOR_PROSPECT' then 'WAITING'
      else c.workflow_state::text
    end,
    case when c.workflow_state = 'CLIENT_ACTION_REQUIRED' then r.classification end,
    case when c.workflow_state = 'CLIENT_ACTION_REQUIRED' then r.deal_situation end,
    case when c.workflow_state = 'CLIENT_ACTION_REQUIRED' then r.next_action end,
    case when c.workflow_state = 'CLIENT_ACTION_REQUIRED' and r.classification <> 'RED' then r.approved_message end,
    (select count(*)::integer from public.case_messages m where m.case_id = c.id and m.kind = 'RECOVERY_SENT'),
    (select m.body from public.case_messages m where m.case_id = c.id and m.kind = 'RECOVERY_SENT'
      order by m.attempt desc limit 1),
    (select count(*)::integer from public.case_messages m where m.case_id = c.id and m.kind = 'PROSPECT_RESPONSE'),
    case when o.state = 'WON' then o.deal_value end,
    case when o.state = 'WON' then o.amount_paid end,
    case when o.state = 'WON' then o.payment_date end,
    o.created_at,
    c.updated_at
  from public.cases c
  left join public.client_recommendations r on r.case_id = c.id
  left join public.outcomes o on o.case_id = c.id
  where c.business_id = (select private.my_business_id())
  order by c.created_at desc;
$$;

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

create or replace function public.client_add_response(p_case_id uuid, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_case public.cases := private.client_case_for_update(p_case_id);
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
begin
  if v_case.workflow_state <> 'WAITING_FOR_PROSPECT' then
    perform private.fail('INVALID_STATE', 'responses can be added only while waiting for the prospect');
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

alter table public.client_recommendations drop constraint client_recommendations_send_timing,
  drop column send_date, drop column send_time, drop column send_condition, drop column send_time_zone;
alter table public.approvals drop constraint approvals_send_timing,
  drop column send_date, drop column send_time, drop column send_condition, drop column send_time_zone;
alter table public.businesses drop column time_zone;
drop function public.founder_held_recommendations();
drop function private.cd_held(uuid);
drop function private.cd_waits(jsonb);
drop function private.cd_reference_at(public.analyses);
drop function private.cd_commercial_problems(public.analyses, jsonb, text);
drop function private.cd_written_date(public.analyses, text);
drop function private.cd_quote_speakers(public.analyses, text);
drop function private.cd_evidence(public.analyses);
drop function private.cd_timing_quote_problems(text, date, date);
drop function private.cd_day_exprs(text);
drop function private.cd_full_date(text);
drop function private.cd_numeric(integer, integer);
drop function private.cd_month(text);
drop function private.cd_ymd(integer, integer, integer);
drop function private.cd_term_hits(text);
drop function private.cd_conditional_re();
drop function private.cd_tentative_re();
drop function private.cd_day_patterns();
drop function private.cd_term_patterns();
drop function private.valid_time_zone(text);

revoke all on function public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type),
  public.client_list_cases() from public, anon, authenticated, service_role;
grant execute on function public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type),
  public.client_list_cases() to authenticated;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_ROLLED_BACK', jsonb_build_object('stage', '3D'));
commit;
