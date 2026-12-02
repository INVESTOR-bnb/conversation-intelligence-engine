-- Offline reproduction of the hosted baseline rejection (HOSTED-P1-P4-001, analysis v1, 2 Dec 2026):
--   "REJECTED by analysis contract rre-analysis/1: hypotheses[1] is not directly supported by a quoted prospect
--    statement; label it HYPOTHESIS"
-- The evidence is a CONFIRMED SCREENSHOT TRANSCRIPT (manifest v3, one PASTED_CONVERSATION message rendered with
-- CUSTOMER / BUSINESS labels), built from the P1-P4 synthetic conversation. Synthetic data only; no AI; the real
-- contract function (private.analysis_output_problems) decides. Nothing here changes the contract.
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
  select v, tests.biz_a(), p, format('%s/%s/%s-%s.png', tests.biz_a(), v, p, repeat(p::text, 64)), 'image/png', 1000, repeat(p::text, 64), tests.client_a()
  from generate_series(1, 4) p;
  update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = v;
  return v;
end $$;
create function pg_temp.m(p_seq int, p_speaker text, p_text text, p_time text, p_kind text default 'TEXT') returns jsonb language sql as $$
  select jsonb_build_object('seq', p_seq, 'speaker', p_speaker, 'side', case p_speaker when 'SELLER' then 'RIGHT' else 'LEFT' end, 'kind', p_kind,
    'text', p_text, 'time_raw', p_time, 'date_label', 'Today', 'flags', '[]'::jsonb, 'sources', '[]'::jsonb, 'confidence', 'HIGH')
$$;

-- the P1-P4 conversation (excerpt: the commercially relevant turns), confirmed by the founder
select pg_temp.shot_case('REPRO-HOSTED-1') as c \gset
insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256)
select :'c', tests.biz_a(), 1, 'DRAFT', t, encode(sha256(convert_to(t::text, 'UTF8')), 'hex')
from (select jsonb_build_object('schema', 'rre-transcript/1', 'screenshot_owner_role', 'SELLER', 'messages', jsonb_build_array(
  pg_temp.m(1, 'PROSPECT', 'Thanks. My lawyer will do an independent search at the land registry before I commit to anything.', '09:40'),
  pg_temp.m(2, 'SELLER', 'No problem at all. Just so you know, the search fee is usually around ₦350,000 and it''s paid by the buyer.', '09:44'),
  pg_temp.m(3, 'PROSPECT', 'Ah, ₦350k on top again? Nobody tell me this one before o 🤔', '09:47'),
  pg_temp.m(4, 'SELLER', 'Good morning sir. Just a heads-up: another buyer is viewing on Friday and the owner may raise the price to ₦152m next week.', '08:31'),
  pg_temp.m(5, 'SELLER', 'Tried to call you. If you can pay a deposit of ₦10m this week, I can ask the owner to hold the price.', '08:52'),
  pg_temp.m(6, 'PROSPECT', 'I won''t pay any deposit before my lawyer finishes the search.', '09:05'),
  pg_temp.m(7, 'PROSPECT', 'Let me speak with my wife first', '09:08'))) t) x;
select tests.login(tests.founder());
select public.client_confirm_transcript(:'c', 1, (select sha256 from public.case_transcripts where case_id = :'c' and version = 1)) as cf \gset
select public.founder_start_analysis(:'c') as a \gset
select tests.as_owner();
select (:'cf'::jsonb ->> 'message_id') as tm \gset
select body as rendered from public.case_messages where id = :'tm' \gset

-- 4. the analyst's evidence keeps buyer and seller attribution, line by line
select tests.is((select evidence_manifest ->> 'manifest_version' from public.analyses where id = :'a'), '3', 'manifest v3: the analysis reads the confirmed transcript');
select tests.is((select jsonb_array_length(evidence_manifest -> 'messages') from public.analyses where id = :'a'), 1, '... as exactly one message');
select tests.ok(:'rendered' like '%[3] CUSTOMER · Today 09:47 · "Ah, ₦350k on top again? Nobody tell me this one before o 🤔"%', 'a buyer line is labelled CUSTOMER');
select tests.ok(:'rendered' like '%[5] BUSINESS · Today 08:52 · "Tried to call you. If you can pay a deposit of ₦10m this week%', 'a seller line is labelled BUSINESS');

-- a complete, valid output; each case below changes one thing
create function pg_temp.out(p_m uuid, p_obs jsonb, p_hyp jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'contract_version', 'rre-analysis/1',
    'evidence_assessment', jsonb_build_object('sufficiency', 'PARTIAL', 'summary', 'One confirmed screenshot transcript.', 'missing_evidence', jsonb_build_array('The spouse''s view')),
    'observations', p_obs, 'hypotheses', p_hyp,
    'unknowns', jsonb_build_array(jsonb_build_object('question', 'Has the lawyer started the search?', 'why_it_matters', 'The prospect ties any deposit to it.')),
    'recommendation', jsonb_build_object('pursue', 'PURSUE', 'strategy', 'Respect the lawyer''s search; remove deposit pressure.',
      'psychological_rationale', 'Addresses the stated condition.', 'based_on_hypotheses', jsonb_build_array('H1'),
      'next_action', jsonb_build_object('type', 'SEND_MESSAGE', 'text', 'Take your time with the search, sir. Shall we plan the viewing for next week?')),
    'contact_restrictions', '[]'::jsonb, 'reasons_not_to_pursue', '[]'::jsonb)
$$;
create function pg_temp.obs(p_id text, p_actor text, p_behavior text, p_m uuid, p_quote text) returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'actor', p_actor, 'behavior', p_behavior,
    'evidence', jsonb_build_array(jsonb_build_object('type', 'MESSAGE', 'message_id', p_m::text, 'quote', p_quote)))
$$;
create function pg_temp.hyp(p_id text, p_cat text, p_stmt text, p_basis text, p_sup text[], p_comp text[], p_conf text) returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'category', p_cat, 'statement', p_stmt, 'basis', p_basis,
    'supporting_observations', to_jsonb(p_sup), 'contradicting_observations', '[]'::jsonb, 'competing_hypotheses', to_jsonb(p_comp),
    'confidence', p_conf, 'uncertainty', 'What would change this view: a direct statement from the prospect.')
$$;
create function pg_temp.p(p_a uuid, p_out jsonb) returns text language sql as $$
  select coalesce(array_to_string(private.analysis_output_problems(a, 'COMPLETE', p_out, 'GREEN',
    'Take your time with the search, sir. Shall we plan the viewing for next week?', '[]'), ' | '), '<null>')
  from public.analyses a where a.id = p_a
$$;
-- observations: two quoted buyer statements, two seller-created friction facts
select jsonb_build_array(
  pg_temp.obs('O1', 'PROSPECT', 'Refused any deposit before the lawyer''s search.', :'tm', 'I won''t pay any deposit before my lawyer finishes the search.'),
  pg_temp.obs('O2', 'PROSPECT', 'Reacted to the search fee as an unexpected extra cost.', :'tm', 'Ah, ₦350k on top again? Nobody tell me this one before o'),
  pg_temp.obs('O3', 'SELLER', 'Asked for a ₦10m deposit this week to hold the price.', :'tm', 'If you can pay a deposit of ₦10m this week, I can ask the owner to hold the price.'),
  pg_temp.obs('O4', 'SELLER', 'Announced a competing buyer and a possible price rise.', :'tm', 'another buyer is viewing on Friday and the owner may raise the price to ₦152m next week.')) as obs \gset

-- 5a. valid: a stated condition (quoted buyer statement) + a seller-friction HYPOTHESIS with a competing reading
select jsonb_build_array(
  pg_temp.hyp('H1', 'TRUST_AND_RISK', 'The buyer will not commit money before the independent land search.', 'STATED_BY_PROSPECT', array['O1'], array[]::text[], 'HIGH'),
  pg_temp.hyp('H2', 'SELLER_CREATED_RESISTANCE', 'The deposit request and scarcity message added pressure that raised resistance.', 'HYPOTHESIS', array['O3', 'O4'], array['H3'], 'MEDIUM'),
  pg_temp.hyp('H3', 'DECISION_FRICTION', 'The buyer is simply following a careful process and is not put off by the seller.', 'HYPOTHESIS', array['O1'], array['H2'], 'LOW')) as good \gset
select tests.is(pg_temp.p(:'a', pg_temp.out(:'tm', :'obs', :'good')), '', 'valid: stated buyer condition + seller-friction hypothesis with a competing reading is ACCEPTED');

-- 5b. THE HOSTED FAILURE: hypotheses[1] (the second one) is presented as STATED_BY_PROSPECT but rests only on SELLER
--     observations (seller-created friction). The buyer never said the pressure put them off.
select tests.is(pg_temp.p(:'a', pg_temp.out(:'tm', :'obs', jsonb_set(:'good'::jsonb, '{1,basis}', '"STATED_BY_PROSPECT"'))),
  'hypotheses[1] is not directly supported by a quoted prospect statement; label it HYPOTHESIS',
  'REPRODUCED: a seller-friction conclusion labelled STATED_BY_PROSPECT gives exactly the hosted rejection');

-- 5c. the same rejection when the only "buyer" support is an observation the analyst marked UNCLEAR
select tests.ok(strpos(pg_temp.p(:'a', pg_temp.out(:'tm',
    jsonb_set(:'obs'::jsonb, '{1,actor}', '"UNCLEAR"'),
    jsonb_set(jsonb_set(:'good'::jsonb, '{1,basis}', '"STATED_BY_PROSPECT"'), '{1,supporting_observations}', '["O2"]'))),
  'hypotheses[1] is not directly supported by a quoted prospect statement') > 0,
  '... and when its only support is an UNCLEAR-actor observation');

-- 5d. an unsupported psychological conclusion stays refused (evidence requirements are not weakened)
select tests.ok(strpos(pg_temp.p(:'a', pg_temp.out(:'tm', :'obs', jsonb_set(:'good'::jsonb, '{1,confidence}', '"HIGH"'))),
  'an unstated psychological hypothesis cannot be HIGH confidence') > 0, 'an unstated hypothesis cannot be HIGH confidence');
select tests.ok(strpos(pg_temp.p(:'a', pg_temp.out(:'tm', :'obs', jsonb_set(:'good'::jsonb, '{1,competing_hypotheses}', '[]'))),
  'must name at least one competing hypothesis') > 0, 'a hypothesis must name a competing reading');
select tests.ok(strpos(pg_temp.p(:'a', pg_temp.out(:'tm', :'obs', jsonb_set(:'good'::jsonb, '{0,supporting_observations}', '[]'))),
  'rests on no observation') > 0, 'a conclusion with no observation is refused');

-- 5e. correctly relabelled (the model's job, not the system's): the same seller-friction hypothesis as HYPOTHESIS passes
select tests.is(pg_temp.p(:'a', pg_temp.out(:'tm', :'obs', :'good')), '', 'the corrected labelling is accepted (no automatic relabelling exists)');

-- 4b. the attribution gap found by this investigation is CLOSED by Stage 3B: a BUSINESS line quoted under actor
--     PROSPECT is refused, and the hypothesis resting on it cannot be "stated by the prospect".
select pg_temp.p(:'a', pg_temp.out(:'tm', jsonb_set(:'obs'::jsonb, '{2,actor}', '"PROSPECT"'),
    jsonb_set(:'good'::jsonb, '{1,basis}', '"STATED_BY_PROSPECT"'))) as gap \gset
select tests.ok(strpos(:'gap', 'observations[2].evidence[0]: the quote is not inside one CUSTOMER message of the transcript (actor PROSPECT)') > 0,
  'CLOSED (Stage 3B): a BUSINESS line quoted under actor PROSPECT is refused');
select tests.ok(strpos(:'gap', 'hypotheses[1] is not') > 0, '... and the hypothesis resting on it is not accepted as stated by the prospect');
rollback;
