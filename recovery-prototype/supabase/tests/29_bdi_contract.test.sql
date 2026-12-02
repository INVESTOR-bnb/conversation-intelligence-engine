-- Stage 3B — Buyer Decision Intelligence contract additions: transcript quote attribution against the STRUCTURED
-- transcript, prospect statements vs events, one MOVE consistent with the recommendation (rre-analysis/3), and the
-- corrected confirmation header. Synthetic data only; no AI.
begin;
select tests.as_owner();
select tests.seed();

create function pg_temp.shot_case(p_ref text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform tests.login(tests.client_a());
  v := public.client_create_case(gen_random_uuid(), p_ref, 'Synthetic terrace', 'Referral', 'SCREENSHOTS');
  perform public.client_set_screenshot_owner_role(v, 'SELLER');
  perform tests.as_owner();
  insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
  values (v, tests.biz_a(), 1, format('%s/%s/1-%s.png', tests.biz_a(), v, repeat('d', 64)), 'image/png', 1000, repeat('d', 64), tests.client_a());
  update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = v;
  return v;
end $$;
create function pg_temp.m(p_seq int, p_speaker text, p_text text, p_kind text default 'TEXT', p_quoted jsonb default null) returns jsonb language sql as $$
  select jsonb_build_object('seq', p_seq, 'speaker', p_speaker, 'side', case p_speaker when 'SELLER' then 'RIGHT' else 'LEFT' end, 'kind', p_kind,
    'text', p_text, 'time_raw', '10:0' || p_seq, 'date_label', 'Today', 'flags', '[]'::jsonb, 'sources', '[]'::jsonb, 'confidence', 'HIGH', 'quoted', p_quoted)
    || case when p_speaker = 'UNCLEAR' then '{"speaker_not_sure": true}'::jsonb else '{}'::jsonb end
$$;

select pg_temp.shot_case('BDI-1') as c \gset
insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256)
select :'c', tests.biz_a(), 1, 'DRAFT', t, encode(sha256(convert_to(t::text, 'UTF8')), 'hex')
from (select jsonb_build_object('schema', 'rre-transcript/1', 'screenshot_owner_role', 'SELLER', 'messages', jsonb_build_array(
  pg_temp.m(1, 'PROSPECT', 'Is the terrace still available?'),
  pg_temp.m(2, 'SELLER', 'Yes it is. The price is ₦145m.'),
  pg_temp.m(3, 'PROSPECT', 'Ok'),
  pg_temp.m(4, 'SELLER', 'Ok', 'TEXT'),
  pg_temp.m(5, 'PROSPECT', 'My lawyer will check the title first.' || chr(10) || 'After that we can talk about a deposit.'),
  pg_temp.m(6, 'SYSTEM', 'Messages and calls are end-to-end encrypted.', 'SYSTEM'),
  pg_temp.m(7, 'UNCLEAR', 'Fine by me.'),
  pg_temp.m(8, 'OTHER', 'I am the wife, we will decide together.'),
  pg_temp.m(9, 'PROSPECT', 'This message was deleted', 'DELETED'),
  pg_temp.m(10, 'SELLER', 'Pay a deposit of ₦10m this week to hold it.', 'TEXT', '{"sender_label": "Tunde", "text": "After that we can talk about a deposit."}'),
  pg_temp.m(11, 'PROSPECT', 'I will not pay any deposit before the search.'))) t) x;
select tests.login(tests.founder());
select public.client_confirm_transcript(:'c', 1, (select sha256 from public.case_transcripts where case_id = :'c' and version = 1)) as cf \gset
select public.founder_start_analysis(:'c') as a \gset
select tests.as_owner();
select (:'cf'::jsonb ->> 'message_id') as tm \gset
select body as rendered from public.case_messages where id = :'tm' \gset

-- header (future confirmations only)
select tests.ok(:'rendered' like 'RRE confirmed transcript v2 · 11 messages · from 1 screenshot(s) · confirmed by the founder % · speakers: CUSTOMER = the prospect, BUSINESS = the seller%',
  'a new confirmation says "confirmed by the founder" and names the speaker labels');

-- helpers: an observation citing the transcript, and the 3B problems of a minimal output
create function pg_temp.obs(p_actor text, p_quote text, p_m uuid) returns jsonb language sql as $$
  select jsonb_build_object('id', 'O1', 'actor', p_actor, 'behavior', 'x',
    'evidence', jsonb_build_array(jsonb_build_object('type', 'MESSAGE', 'message_id', p_m::text, 'quote', p_quote)))
$$;
create function pg_temp.bdi(p_a uuid, p_out jsonb, p_status public.analysis_status default 'COMPLETE') returns text language sql as $$
  select coalesce(array_to_string(private.bdi_output_problems(a, p_status, p_out), ' | '), '') from public.analyses a where a.id = p_a
$$;
create function pg_temp.one(p_actor text, p_quote text, p_m uuid) returns jsonb language sql as $$
  select jsonb_build_object('contract_version', 'rre-analysis/2', 'observations', jsonb_build_array(pg_temp.obs(p_actor, p_quote, p_m)), 'hypotheses', '[]'::jsonb)
$$;

-- ================================================================ 1. attribution against the structured transcript
select tests.is(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'Is the terrace still available?', :'tm')), '', 'a CUSTOMER line quoted as PROSPECT is accepted');
select tests.is(pg_temp.bdi(:'a', pg_temp.one('SELLER', 'The price is ₦145m.', :'tm')), '', 'a BUSINESS line quoted as SELLER is accepted');
select tests.ok(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'The price is ₦145m.', :'tm')) like '%not inside one CUSTOMER message%', 'a BUSINESS line quoted as PROSPECT is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.one('SELLER', 'Is the terrace still available?', :'tm')) like '%not inside one BUSINESS message%', 'a CUSTOMER line quoted as SELLER is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'Ok', :'tm')) like '%also appears in a message of another speaker%', 'identical words from both speakers ("Ok") are refused as ambiguous');
select tests.is(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'My lawyer will check the title first. After that we can talk', :'tm')), '',
  'a multiline prospect message is matched across its line break (whitespace normalised)');
select tests.ok(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'talk about a deposit. [10] BUSINESS', :'tm')) like '%not inside one CUSTOMER message%', 'a quote spanning two messages (or the labels) is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'Messages and calls are end-to-end encrypted.', :'tm')) like '%not inside one CUSTOMER message%', 'a SYSTEM notice is never a prospect statement');
select tests.ok(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'Fine by me.', :'tm')) like '%not inside one CUSTOMER message%', 'an UNCLEAR-speaker message is never a prospect statement');
select tests.ok(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'I am the wife, we will decide together.', :'tm')) like '%not inside one CUSTOMER message%', 'another person (OTHER) is never the prospect');
select tests.is(pg_temp.bdi(:'a', pg_temp.one('UNCLEAR', 'Fine by me.', :'tm')), '', 'an UNCLEAR observation of an unclear message is allowed (no claim about who)');
-- the seller's reply preview quotes the prospect: that preview text is not a seller statement, and the prospect's own message is
select tests.is(pg_temp.bdi(:'a', pg_temp.one('PROSPECT', 'After that we can talk about a deposit.', :'tm')), '', 'the prospect''s own words are attributed to the prospect (a reply preview belongs to nobody)');
-- the existing rule is kept: the quote must appear in the cited message at all (2A reference check, unchanged)
select tests.ok(strpos(array_to_string(private.ac_ref_problems(a, jsonb_build_object('type', 'MESSAGE', 'message_id', :'tm', 'quote', 'Words nobody wrote'), 'e'), ' | '),
  'quote does not appear in the cited message') > 0, 'the existing quote check is kept') from public.analyses a where a.id = :'a';

-- ================================================================ 2. statements vs events
create function pg_temp.stated(p_quote text, p_m uuid) returns jsonb language sql as $$
  select jsonb_build_object('contract_version', 'rre-analysis/2', 'observations', jsonb_build_array(pg_temp.obs('PROSPECT', p_quote, p_m)),
    'hypotheses', jsonb_build_array(jsonb_build_object('id', 'H1', 'basis', 'STATED_BY_PROSPECT', 'supporting_observations', jsonb_build_array('O1'))))
$$;
select tests.is(pg_temp.bdi(:'a', pg_temp.stated('I will not pay any deposit before the search.', :'tm')), '', 'a quoted CUSTOMER text message supports "stated by the prospect"');
select tests.ok(pg_temp.bdi(:'a', pg_temp.stated('This message was deleted', :'tm')) like '%hypotheses[0] is not supported by a quoted prospect statement%',
  'a deleted message (an event) never supports "stated by the prospect"');

-- ================================================================ 3. one move, consistent with the recommendation (/3 only)
create function pg_temp.rec(p_strategy text, p_pursue text, p_type text, p_text text, p_cv text default 'rre-analysis/3') returns jsonb language sql as $$
  select jsonb_build_object('contract_version', p_cv, 'observations', '[]'::jsonb, 'hypotheses', '[]'::jsonb,
    'recommendation', jsonb_build_object('pursue', p_pursue, 'strategy', p_strategy, 'next_action', jsonb_build_object('type', p_type, 'text', p_text)))
$$;
select tests.is(pg_temp.bdi(:'a', pg_temp.rec('BUYER SIGNAL: "I will not pay any deposit before the search." MOVE: RESOLVE NEXT MOVE: withdraw the deposit request', 'PURSUE', 'SEND_MESSAGE', 'Of course, take the time your lawyer needs.')), '', 'RESOLVE with a message is accepted');
select tests.is(pg_temp.bdi(:'a', pg_temp.rec('MOVE: CLARIFY NEXT MOVE: ask', 'PURSUE', 'SEND_MESSAGE', 'What would your lawyer want to see first?')), '', 'CLARIFY with one question is accepted');
select tests.is(pg_temp.bdi(:'a', pg_temp.rec('MOVE: WAIT NEXT MOVE: wait until Tuesday', 'UNKNOWN', 'WAIT', 'Wait until the prospect is back on Tuesday.')), '', 'WAIT with WAIT is accepted');
select tests.is(pg_temp.bdi(:'a', pg_temp.rec('MOVE: STOP NEXT MOVE: close respectfully', 'DO_NOT_PURSUE', 'STOP_CONTACT', 'Do not contact again.')), '', 'STOP with DO_NOT_PURSUE + STOP_CONTACT is accepted');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('NEXT MOVE: send a message', 'PURSUE', 'SEND_MESSAGE', 'Hello.')) like '%must name exactly one MOVE%', 'no MOVE is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: RESOLVE then MOVE: ADVANCE', 'PURSUE', 'SEND_MESSAGE', 'Hello.')) like '%must name exactly one MOVE%', 'two moves are refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: PERSUADE', 'PURSUE', 'SEND_MESSAGE', 'Hello.')) like '%must name exactly one MOVE%', 'an unknown move is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: STOP', 'PURSUE', 'SEND_MESSAGE', 'Hello.')) like '%STOP needs DO_NOT_PURSUE and STOP_CONTACT%', 'STOP with a message is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: WAIT', 'PURSUE', 'SEND_MESSAGE', 'Hello?')) like '%WAIT needs WAIT%', 'WAIT with a message is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: DISCOVER', 'PURSUE', 'SEND_MESSAGE', 'Here is the brochure.')) like '%needs one question%', 'DISCOVER without a question is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: RESOLVE', 'UNKNOWN', 'ASK_DIAGNOSTIC_QUESTION', 'What do you think?')) like '%RESOLVE needs SEND_MESSAGE%', 'RESOLVE as a diagnostic question is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: ADVANCE', 'PURSUE', 'SEND_MESSAGE', 'Shall we book Saturday? Or Sunday?')) like '%more than one question%', 'more than one question is refused');
select tests.ok(pg_temp.bdi(:'a', pg_temp.rec('MOVE: ADVANCE', 'UNKNOWN', 'WAIT', 'wait')) like '%WAIT next action needs MOVE: WAIT%', 'a WAIT action under another move is refused');
select tests.is(pg_temp.bdi(:'a', pg_temp.rec('UNKNOWN', 'UNKNOWN', 'WAIT', 'wait'), 'INSUFFICIENT_EVIDENCE'), '', 'INSUFFICIENT_EVIDENCE keeps strategy UNKNOWN (no move required)');
select tests.is(pg_temp.bdi(:'a', pg_temp.rec('NEXT MOVE: send a message', 'PURSUE', 'SEND_MESSAGE', 'Hello.', 'rre-analysis/2')), '', 'rre-analysis/2 outputs are unaffected by the move rules');

-- ================================================================ 4. history and privileges
select tests.ok((select count(*) = 1 from public.case_messages where case_id = :'c' and origin = 'CONFIRMED_TRANSCRIPT'), 'one transcript message; nothing rewritten');
select tests.ok(not has_function_privilege('authenticated', 'private.bdi_output_problems(public.analyses, public.analysis_status, jsonb)', 'EXECUTE')
            and not has_function_privilege('service_role', 'private.ac_transcript_speakers(uuid, text)', 'EXECUTE'), 'the new functions are not callable by any API role');
rollback;
