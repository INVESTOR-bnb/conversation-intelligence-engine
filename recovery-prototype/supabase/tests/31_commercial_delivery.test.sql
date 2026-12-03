-- Stage 3D — commercial decision delivery: rre-analysis/4 (WAIT = a prepared follow-up with grounded timing), founder
-- approval of message AND timing, the business view (approved message + time only), reply before the scheduled time,
-- stale recommendations, unauthorised commercial terms, STOP without a message, backward compatibility and isolation.
-- Synthetic data only; no AI.
begin;
select tests.as_owner();
select tests.seed();

-- a TEXT case: the prospect travels "tomorrow" and is back "on Tuesday" (no full chat date: relative), and later names
-- the exact day (an explicit date 7 days from now, which fixes the day without knowing when it was written)
select (now() at time zone 'Africa/Lagos')::date + 7 as d7, to_char((now() at time zone 'Africa/Lagos')::date + 7, 'FMDay FMDD FMMonth YYYY') as d7long \gset
insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
values (tests.biz_a(), 'CD-1', 'Synthetic terrace', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1) returning id as c \gset
insert into public.case_messages (case_id, business_id, kind, body) values (:'c', tests.biz_a(), 'PASTED_CONVERSATION',
  'Mon 30 Nov 2026' || chr(10) || 'Prospect: I travel to Port Harcourt tomorrow and I am back on Tuesday. Can we move the viewing to next week?'
  || chr(10) || 'Seller: If you pay a deposit this week I can ask the owner to hold the price.' || chr(10) || 'Prospect: I will not pay any deposit before my lawyer finishes the search.'
  || chr(10) || 'Prospect: To be precise, I am back on ' || :'d7long' || '.');
select tests.login(tests.founder());
select public.founder_start_analysis(:'c') as a \gset
select tests.as_owner();

create function pg_temp.fu(p_status text, p_date text, p_time text, p_cond text, p_quote text, p_msg text default 'Safe trip, sir. When you are back, would Saturday or Sunday suit you for the viewing?')
returns jsonb language sql as $$
  select jsonb_build_object('message', p_msg, 'send_date', p_date, 'send_time', p_time, 'condition', p_cond,
    'timing_basis', 'The prospect said when he is back.', 'timing_quote', p_quote, 'timing_status', p_status)
$$;
create function pg_temp.out4(p_fu jsonb, p_type text default 'WAIT', p_strategy text default 'BUYER SIGNAL: "I am back on Tuesday" MOVE: WAIT NEXT MOVE: wait until he is back',
  p_text text default 'Wait until the prospect is back, then send the prepared message.', p_verdict text default 'UPHOLD') returns jsonb language sql as $$
  select jsonb_build_object('contract_version', 'rre-analysis/4',
    'recommendation', jsonb_build_object('pursue', 'UNKNOWN', 'strategy', p_strategy, 'psychological_rationale', 'x', 'based_on_hypotheses', '[]'::jsonb,
      'next_action', jsonb_build_object('type', p_type, 'text', p_text), 'follow_up', p_fu),
    'adversarial_review', jsonb_build_object('verdict', p_verdict, 'challenges', '[]'::jsonb, 'verdict_rationale', 'x'))
$$;
create function pg_temp.cd(p_a uuid, p_out jsonb, p_msg text, p_status text default 'COMPLETE') returns text language sql as $$
  select coalesce(array_to_string(private.cd_output_problems(x, p_status::public.analysis_status, p_out, p_msg), ' | '), '')
  from public.analyses x where x.id = p_a
$$;
create function pg_temp.msg() returns text language sql as $$ select 'Safe trip, sir. When you are back, would Saturday or Sunday suit you for the viewing?' $$;

-- ================================================================ 1. WAIT carries a prepared message with grounded timing
select tests.is(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', :'d7', '10:00', null, 'I am back on ' || :'d7long')), pg_temp.msg()), '',
  'WAIT with a grounded calendar date (quote from the conversation, not in the past) is accepted');
select tests.is(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'after his lawyer finishes the search', 'I will not pay any deposit before my lawyer finishes the search')), pg_temp.msg()), '',
  'WAIT with an event-based condition (no date invented) is accepted');
select tests.is(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('FOUNDER_CONFIRM', null, null, null, null)), pg_temp.msg()), '',
  'WAIT whose timing the conversation does not fix: FOUNDER_CONFIRM with no date is accepted (the founder decides)');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(null), null) like '%MOVE: WAIT needs recommendation.follow_up%', 'WAIT without a prepared follow-up is refused');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('FOUNDER_CONFIRM', '2027-01-05', null, null, null)), pg_temp.msg()) like '%never guessed%',
  'an ambiguous timing may not carry a guessed date (FOUNDER_CONFIRM with a date is refused)');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', '2027-01-05', null, null, 'I am back next month')), pg_temp.msg()) like '%timing_quote does not appear%',
  'a grounding quote that is not in the conversation is refused (no invented timing evidence)');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', '2026-11-01', null, null, 'I am back on Tuesday')), pg_temp.msg()) like '%before the analysis date in the business time zone (Africa/Lagos)%',
  'a date before the analysis date (business time zone) is refused');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', '2027-02-30', null, null, 'I am back on Tuesday')), pg_temp.msg()) like '%must be a real date%', 'an impossible date is refused');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, '10:00', 'when he is back', 'I am back on Tuesday')), pg_temp.msg()) like '%send_time needs a send_date%', 'a time without a date is refused');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, null, 'I am back on Tuesday')), pg_temp.msg()) like '%needs a send_date or an event-based condition%', 'GROUNDED timing needs a date or a condition');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'when he is back', 'I am back on Tuesday', 'Are you back? Shall we book Saturday?')), 'Are you back? Shall we book Saturday?') like '%more than one question%',
  'the prepared message asks at most one question');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'when he is back', 'I am back on Tuesday')), 'another text') like '%must equal recommendation.follow_up.message%',
  'the stored proposed message is exactly the prepared follow-up');

-- time zone: the past-date check uses the BUSINESS's zone (a zone far ahead of Lagos moves "today" forward)
update public.businesses set time_zone = 'Pacific/Kiritimati' where id = tests.biz_a();
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', to_char((now() at time zone 'Africa/Lagos')::date - 1, 'YYYY-MM-DD'), null, null, 'I am back on Tuesday')), pg_temp.msg())
  like '%before the analysis date in the business time zone (Pacific/Kiritimati)%', 'dates are judged in the business time zone, not UTC or Lagos');
update public.businesses set time_zone = 'Africa/Lagos' where id = tests.biz_a();
select tests.throws($$update public.businesses set time_zone = 'Mars/Olympus' where id = tests.biz_a()$$, 'check', 'an invalid time zone is refused');

-- ================================================================ 2. STOP, other moves, the review, commercial terms
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'when he is back', 'I am back on Tuesday'), 'STOP_CONTACT', 'MOVE: STOP NEXT MOVE: close', 'Do not contact again.'), null)
  like '%follow_up is only for MOVE: WAIT%', 'STOP never carries a prepared message');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'when he is back', 'I am back on Tuesday'), 'WAIT', 'MOVE: WAIT NEXT MOVE: wait', 'Wait.', 'REJECT_RECOMMENDATION'), pg_temp.msg())
  like '%rejected by the adversarial review allows no proposed message%', 'a review rejecting the recommendation withholds the prepared message too');
select tests.is(pg_temp.cd(:'a', pg_temp.out4(null, 'WAIT', 'UNKNOWN', 'Draft withheld.', 'REJECT_RECOMMENDATION'), null), '', 'the rejected-recommendation form (no follow-up, no message) is accepted');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'when he is back', 'I am back on Tuesday', 'Welcome back! We can give you a discount if you book now.'), 'WAIT'), 'Welcome back! We can give you a discount if you book now.')
  like '%mentions a PRICE term ("discount") that recommendation.commercial_terms does not declare (unauthorised commercial term)%', 'an unauthorised discount in the prepared message is refused');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'No problem, we can waive the fee and give you a refund.'), 'No problem, we can waive the fee and give you a refund.')
  like '%"refund"%', 'an unauthorised refund in an immediate message is refused too');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'Take your time with the search; there is no need to pay a deposit before it.'), 'Take your time with the search; there is no need to pay a deposit before it.')
  like '%DEPOSIT term ("no need to pay a deposit")%', '3D-2: a term mentioned ANYWHERE in the conversation no longer authorises it (the prospect refused a deposit; the seller never waived it)');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(null, 'WAIT', 'MOVE: WAIT NEXT MOVE: wait', 'Wait.'), null, 'INSUFFICIENT_EVIDENCE') = '', 'INSUFFICIENT_EVIDENCE with WAIT needs no follow-up (no message)');

-- ================================================================ 2b. 3D-2 commercial authority (four categories) and timing
create function pg_temp.terms(p_rec jsonb, p_terms jsonb) returns jsonb language sql as $$
  select jsonb_set(p_rec, '{recommendation,commercial_terms}', p_terms) $$;
create function pg_temp.term(p_cat text, p_auth text, p_quote text, p_use text) returns jsonb language sql as $$
  select jsonb_build_object('term', 'deposit before the search', 'category', p_cat, 'authority', p_auth, 'quote', p_quote, 'message_use', p_use) $$;
-- the prospect's refusal of a deposit is a PROSPECT_REQUEST; a message may only ask or make it conditional
select tests.is(pg_temp.cd(:'a', pg_temp.terms(pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'Understood. I will check with the owner whether the deposit can wait until the search is done.'),
  jsonb_build_array(pg_temp.term('DEPOSIT', 'PROSPECT_REQUEST', 'I will not pay any deposit before my lawyer finishes the search', 'CONDITIONAL'))),
  'Understood. I will check with the owner whether the deposit can wait until the search is done.'), '',
  'a prospect request answered conditionally ("I will check whether ...") is accepted');
select tests.ok(pg_temp.cd(:'a', pg_temp.terms(pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'No problem, there is no need to pay a deposit before the search.'),
  jsonb_build_array(pg_temp.term('DEPOSIT', 'PROSPECT_REQUEST', 'I will not pay any deposit before my lawyer finishes the search', 'COMMITS'))),
  'No problem, there is no need to pay a deposit before the search.') like '%commit to a term only when the seller explicitly authorised it (authority PROSPECT_REQUEST)%',
  'a prospect request can never support a commitment');
select tests.ok(pg_temp.cd(:'a', pg_temp.terms(pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'Good news: the owner will hold the price for you.'),
  jsonb_build_array(pg_temp.term('PRICE', 'SELLER_AUTHORIZED', 'If you pay a deposit this week I can ask the owner to hold the price', 'COMMITS'))),
  'Good news: the owner will hold the price for you.') like '%SELLER_AUTHORIZED needs the seller''s own words%',
  'in an unstructured pasted chat the seller cannot be verified: no commitment (clarify instead)');
select tests.ok(pg_temp.cd(:'a', pg_temp.terms(pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'I can confirm a 10% discount.'),
  jsonb_build_array(pg_temp.term('PRICE', 'SELLER_AUTHORIZED', 'a 10% discount', 'COMMITS'))), 'I can confirm a 10% discount.') like '%quote does not appear in the conversation%',
  'an authority quote that is not in the conversation is refused');
select tests.ok(pg_temp.cd(:'a', pg_temp.terms(pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'Thanks for your patience.'),
  jsonb_build_array(pg_temp.term('PRICE', 'PENDING_APPROVAL', 'I can ask the owner to hold the price', 'CONDITIONAL'))), 'Thanks for your patience.')
  like '%message_use CONDITIONAL, but the message neither asks nor makes the term conditional%', 'a CONDITIONAL use needs a question or a condition in the message');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(null, 'SEND_MESSAGE', 'MOVE: RESOLVE NEXT MOVE: x', 'We can knock 50k off and you can pay the balance after delivery.'),
  'We can knock 50k off and you can pay the balance after delivery.') like '%PRICE term ("knock 50k off")%PAYMENT_TERMS term%',
  'paraphrased concessions (knock 50k off, balance after delivery) are caught when undeclared');
-- timing: an explicit date is checked against the quoted words; a relative day without a written date is FOUNDER_CONFIRM
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', to_char(:'d7'::date + 1, 'YYYY-MM-DD'), null, null, 'I am back on ' || :'d7long')), pg_temp.msg())
  like '%does not match the date%', 'a date one day off the date the prospect stated is refused');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', :'d7', null, null, 'I am back on Tuesday')), pg_temp.msg())
  like '%"on tuesday" is relative and the day it was written is not reliably known%', 'a relative day with no reliable written date cannot be GROUNDED');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', :'d7', null, null, 'Can we move the viewing to next week?')), pg_temp.msg())
  like '%"next week" in timing_quote does not fix one day%', 'a range ("next week") never becomes a date');
select tests.ok(pg_temp.cd(:'a', pg_temp.out4(pg_temp.fu('GROUNDED', :'d7', null, null, 'I will not pay any deposit before my lawyer finishes the search')), pg_temp.msg())
  like '%timing_quote states no day or date%', 'a date the quoted words do not state is invented');
select tests.is(array_to_string(private.cd_timing_quote_problems('I am back on Friday', '2026-12-11', '2026-12-07'), ' | '), '',
  'a written date (Monday 7 Dec) resolves "Friday" to 11 Dec');
select tests.ok(array_to_string(private.cd_timing_quote_problems('I am back on Friday', '2026-12-18', '2026-12-07'), ' | ') like '%expected 2026-12-11%',
  'counting from another day (for example the analysis date) is refused');
select tests.is(private.cd_full_date('[13/11/2026, 14:02] Ada: back on Friday')::text, '2026-11-13', 'a pasted-chat timestamp is a written date');
select tests.is(private.cd_full_date('[03/04/2026, 14:02] Ada: back on Friday'), null::date, 'an ambiguous day/month timestamp is not');
-- a written date from a pasted WhatsApp export line: the relative day resolves deterministically
insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
values (tests.biz_a(), 'CD-3', 'Synthetic car', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1) returning id as c3 \gset
select to_char((now() at time zone 'Africa/Lagos')::date + 1, 'YYYY-MM-DD') as w1, (now() at time zone 'Africa/Lagos')::date + 2 as w2 \gset
insert into public.case_messages (case_id, business_id, kind, body) values (:'c3', tests.biz_a(), 'PASTED_CONVERSATION',
  '[' || :'w1' || ', 09:15] Ada: I travel today, call me tomorrow please' || chr(10) || '[' || :'w1' || ', 09:20] Seller: Safe trip');
select tests.login(tests.founder());
select public.founder_start_analysis(:'c3') as a3 \gset
select tests.as_owner();
select tests.is(private.cd_written_date((select x from public.analyses x where x.id = :'a3'), 'call me tomorrow please')::text,
  to_char((now() at time zone 'Africa/Lagos')::date + 1, 'YYYY-MM-DD'), 'the written date comes from the timestamp that starts the quoted line');
select tests.is(pg_temp.cd(:'a3', pg_temp.out4(pg_temp.fu('GROUNDED', :'w2', null, null, 'call me tomorrow please')), pg_temp.msg()), '',
  '"tomorrow" written on a dated line resolves to the next day and is accepted as GROUNDED');
select tests.ok(pg_temp.cd(:'a3', pg_temp.out4(pg_temp.fu('GROUNDED', to_char(:'w2'::date + 1, 'YYYY-MM-DD'), null, null, 'call me tomorrow please')), pg_temp.msg())
  like '%does not match "tomorrow" written on%', '"tomorrow" counted from any other day is refused');

-- ================================================================ 3. backward compatibility and composition
select tests.is(pg_temp.cd(:'a', jsonb_set(pg_temp.out4(null), '{contract_version}', '"rre-analysis/3"'), null), '', 'the /4 rules never apply to rre-analysis/3 (or /1, /2)');
select tests.ok(array_to_string(private.analysis_output_problems((select x from public.analyses x where x.id = :'a'), 'COMPLETE',
  pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'when he is back', 'I am back on Tuesday')), null, pg_temp.msg(), '[]'::jsonb), ' | ') like '%evidence_assessment%',
  'a /4 output is still judged by every earlier rule (here: the 2A shape rules)');
select tests.ok(array_to_string(private.analysis_output_problems((select x from public.analyses x where x.id = :'a'), 'COMPLETE',
  pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'when he is back', 'I am back on Tuesday')), null, pg_temp.msg(), '[]'::jsonb), ' | ') not like '%a proposed message is allowed only for SEND_MESSAGE%',
  'the WAIT follow-up is not mistaken for a SEND_MESSAGE draft by the earlier rules');

-- ================================================================ 4. founder approval of message AND timing
create function pg_temp.complete(p_a uuid, p_out jsonb, p_msg text) returns void language plpgsql as $$
begin
  update public.analyses set status = 'COMPLETE', output = p_out, ai_classification = null, ai_proposed_message = p_msg, completed_at = now() where id = p_a;
  update public.cases set workflow_state = 'AWAITING_ADMIN_REVIEW' where id = (select case_id from public.analyses where id = p_a);
end $$;
select pg_temp.complete(:'a', pg_temp.out4(pg_temp.fu('FOUNDER_CONFIRM', null, null, null, null)), pg_temp.msg());
select tests.login(tests.founder());
create function pg_temp.approve(p_a uuid, p_date date, p_time time, p_cond text, p_cls text default 'YELLOW', p_msg text default null) returns uuid language sql as $$
  select public.founder_approve(x.case_id, x.id, x.evidence_version, p_cls::public.classification, 'The prospect is travelling this week.',
    'Send the message below at the approved time, only if the prospect has not replied.', case when p_cls = 'RED' then null else coalesce(p_msg, x.ai_proposed_message) end,
    case when p_cls = 'RED' then 'MARKED_RED' else 'EDITED' end::public.approval_type, p_date, p_time, p_cond)
  from public.analyses x where x.id = p_a
$$;
select tests.throws(format($$select pg_temp.approve(%L, null, null, null)$$, :'a'), 'this recommendation waits', 'a WAIT cannot be released without an approved date or condition');
select tests.throws(format($$select pg_temp.approve(%L, (now() at time zone 'Africa/Lagos')::date - 1, null, null)$$, :'a'), 'in the past', 'a sending date in the past is refused');
select tests.throws(format($$select pg_temp.approve(%L, null, '10:00', 'x')$$, :'a'), 'needs a date', 'a sending time needs a date');
select tests.throws(format($$select pg_temp.approve(%L, (now() at time zone 'Africa/Lagos')::date + 3, null, null, 'RED')$$, :'a'), 'carries no sending time', 'a RED decision carries no sending time');
select pg_temp.approve(:'a', (now() at time zone 'Africa/Lagos')::date + 3, '10:00', null) as ap \gset
select tests.as_owner();
select tests.ok((select send_date = (now() at time zone 'Africa/Lagos')::date + 3 and send_time = '10:00' and send_time_zone = 'Africa/Lagos' and approved_message = pg_temp.msg()
                 from public.approvals where id = :'ap'), 'the approval records the message, date, time and the business time zone');

-- ================================================================ 5. the business view: approved message + time only
select tests.login(tests.client_a());
select public.client_get_case(:'c') as view \gset
select tests.ok((:'view'::jsonb) ->> 'approved_message' = pg_temp.msg() and (:'view'::jsonb) ->> 'send_time' = '10:00:00'
                and (:'view'::jsonb) ->> 'send_time_zone' = 'Africa/Lagos' and (:'view'::jsonb) ->> 'status' = 'ACTION_REQUIRED',
  'the business sees the approved message and its sending date, time and time zone');
select tests.ok(not ((:'view'::jsonb) ?| array['output', 'follow_up', 'timing_basis', 'timing_quote', 'hypotheses', 'adversarial_review', 'ai_proposed_message', 'strategy']),
  'no reasoning, timing evidence, hypotheses or review reaches the business');
select tests.login(tests.client_b());
select tests.throws(format($$select public.client_get_case(%L)$$, :'c'), 'NOT_FOUND', 'another business sees nothing of it');

-- ================================================================ 6. the prospect replies before the scheduled time
select tests.login(tests.client_a());
select public.client_add_response(:'c', 'Hello, I am back early. Can I view it tomorrow?');
select public.client_get_case(:'c') as v2 \gset
select tests.ok((:'v2'::jsonb) ->> 'status' = 'UNDER_REVIEW' and (:'v2'::jsonb) ->> 'approved_message' is null and (:'v2'::jsonb) ->> 'send_date' is null,
  'a reply before the scheduled time makes the recommendation stale: hidden, back under review');
select tests.throws(format($$select public.client_record_sent(%L)$$, :'c'), 'INVALID_STATE', 'the old message can no longer be recorded as sent');
select tests.as_owner();
select tests.ok((select workflow_state = 'PROSPECT_REPLIED' from public.cases where id = :'c'), 'the case returns to the founder for review');

-- ================================================================ 7. evidence changed after approval (defence in depth)
insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
values (tests.biz_a(), 'CD-2', 'Synthetic car', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1) returning id as c2 \gset
insert into public.case_messages (case_id, business_id, kind, body) values (:'c2', tests.biz_a(), 'PASTED_CONVERSATION', 'Prospect: I am back on Tuesday, then we talk.');
select tests.login(tests.founder());
select public.founder_start_analysis(:'c2') as a2 \gset
select tests.as_owner();
select pg_temp.complete(:'a2', pg_temp.out4(pg_temp.fu('GROUNDED', null, null, 'after Tuesday, when he is back', 'I am back on Tuesday')), pg_temp.msg());
select tests.login(tests.founder());
select pg_temp.approve(:'a2', null, null, 'after Tuesday, when he is back');
select tests.as_owner();
update public.cases set evidence_version = evidence_version + 1 where id = :'c2';
select tests.login(tests.client_a());
select tests.ok((public.client_get_case(:'c2')) ->> 'status' = 'UNDER_REVIEW' and (public.client_get_case(:'c2')) ->> 'approved_message' is null,
  'evidence changed after the approval: the recommendation is no longer actionable');
select tests.throws(format($$select public.client_record_sent(%L)$$, :'c2'), 'STALE_RECOMMENDATION', '"I sent it" is refused for a stale recommendation');

-- ================================================================ 8. event-based approval, RED clears timing, isolation
select tests.as_owner();
update public.cases set evidence_version = evidence_version - 1 where id = :'c2';
select tests.login(tests.client_a());
select tests.ok((public.client_get_case(:'c2')) ->> 'send_condition' = 'after Tuesday, when he is back' and (public.client_get_case(:'c2')) ->> 'send_date' is null,
  'an event-based condition is approved and shown without any invented date');
select tests.login(tests.founder());
select public.founder_stop_contact(:'c2');
select tests.as_owner();
select tests.ok((select classification = 'RED' and send_date is null and send_condition is null and approved_message is null from public.client_recommendations where case_id = :'c2'),
  'a RED stop clears the message and the sending time');
select tests.ok(not has_function_privilege('authenticated', 'private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)', 'EXECUTE')
            and has_function_privilege('authenticated', 'public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text)', 'EXECUTE')
            and not has_function_privilege('anon', 'public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text)', 'EXECUTE')
            and not has_function_privilege('anon', 'public.client_list_cases()', 'EXECUTE'), 'privileges: contract internal; approval signed-in only; no anonymous access');
select tests.login(tests.client_a());
select tests.throws(format($$select public.founder_approve(%L, %L, 1, 'GREEN', 'x', 'y', 'z', 'EDITED', null, null, 'when he is back')$$, :'c2', :'a2'),
  'FORBIDDEN|founder', 'a business cannot approve a message or a timing');

-- ================================================================ 5. 3D-2: an earlier WAIT released without a time is held
-- (possible before Stage 3D: a /3 WAIT approved with a founder-written message and no date). The records stay as they are;
-- the business no longer sees a "send now" instruction; the founder re-approves it with a time.
select tests.as_owner();
insert into public.cases (id, business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
values ('30000000-0000-4000-8000-0000000000d1', tests.biz_a(), 'HELD-1', 'Synthetic car', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1);
insert into public.case_messages (case_id, business_id, kind, body) values ('30000000-0000-4000-8000-0000000000d1', tests.biz_a(), 'PASTED_CONVERSATION', 'Prospect: I am travelling, back next month.');
insert into public.analyses (id, case_id, business_id, version, evidence_version, evidence_manifest, prior_state, status, ai_classification, ai_proposed_message, completed_at, output)
values ('40000000-0000-4000-8000-0000000000d1', '30000000-0000-4000-8000-0000000000d1', tests.biz_a(), 1, 1, '{}', 'SUBMITTED', 'COMPLETE', 'YELLOW', null, now(),
  '{"contract_version": "rre-analysis/3", "recommendation": {"next_action": {"type": "WAIT", "text": "Wait until he is back."}}}');
insert into public.approvals (case_id, business_id, analysis_id, founder_id, evidence_version, approval_type, ai_classification, classification, ai_proposed_message, approved_message, deal_situation, next_action)
values ('30000000-0000-4000-8000-0000000000d1', tests.biz_a(), '40000000-0000-4000-8000-0000000000d1', tests.founder(), 1, 'EDITED', 'YELLOW', 'YELLOW', null, 'Welcome back! Shall we book the viewing?', 'x', 'y');
insert into public.client_recommendations (case_id, business_id, approval_id, classification, deal_situation, next_action, approved_message)
select case_id, business_id, id, classification, deal_situation, next_action, approved_message from public.approvals where case_id = '30000000-0000-4000-8000-0000000000d1';
update public.cases set workflow_state = 'CLIENT_ACTION_REQUIRED' where id = '30000000-0000-4000-8000-0000000000d1';
select tests.ok(private.cd_held('30000000-0000-4000-8000-0000000000d1'), 'an earlier WAIT with a message and no time is held');
select tests.login(tests.client_a());
select tests.ok((public.client_get_case('30000000-0000-4000-8000-0000000000d1')) ->> 'status' = 'UNDER_REVIEW'
            and (public.client_get_case('30000000-0000-4000-8000-0000000000d1')) ->> 'approved_message' is null,
  'the business sees it as under review, with no message to send now');
select tests.throws($$select public.client_record_sent('30000000-0000-4000-8000-0000000000d1')$$, 'STALE_RECOMMENDATION', '"I sent it" is refused for a held recommendation');
select tests.throws($$select * from public.founder_held_recommendations()$$, 'FORBIDDEN', 'only the founder can list held recommendations');
select tests.login(tests.founder());
select tests.is((select string_agg(case_id::text, ',') from public.founder_held_recommendations()), '30000000-0000-4000-8000-0000000000d1', 'the founder sees which recommendations are held');
select tests.throws($$select public.founder_approve('30000000-0000-4000-8000-0000000000d1', '40000000-0000-4000-8000-0000000000d1', 1, 'YELLOW', 'x', 'y', 'Welcome back! Shall we book the viewing?', 'EDITED')$$,
  'this recommendation waits', 'a /3 WAIT also needs a sending date or condition when it is released');
select public.founder_approve('30000000-0000-4000-8000-0000000000d1', '40000000-0000-4000-8000-0000000000d1', 1, 'YELLOW', 'x', 'y', 'Welcome back! Shall we book the viewing?', 'EDITED',
  null, null, 'when he says he is back');
select tests.as_owner();
select tests.ok(not private.cd_held('30000000-0000-4000-8000-0000000000d1') and (select count(*) = 2 from public.approvals where case_id = '30000000-0000-4000-8000-0000000000d1'),
  'the re-approval releases it with a time; the earlier approval stays in the record');
select tests.login(tests.client_a());
select tests.ok((public.client_get_case('30000000-0000-4000-8000-0000000000d1')) ->> 'status' = 'ACTION_REQUIRED'
            and (public.client_get_case('30000000-0000-4000-8000-0000000000d1')) ->> 'send_condition' = 'when he says he is back',
  'the business then sees the message with its sending condition');
select tests.as_owner();

rollback;
