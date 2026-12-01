-- Stage 3A conservative reconstruction (architect review of run 71): possible duplicates and conflicting readings
-- across screenshots block confirmation — and therefore the analysis — until the business decides each one; the
-- decision cannot be skipped by stripping flags or deleting every copy. Synthetic data only.
begin;
select tests.as_owner();
select tests.seed();

create function pg_temp.svc(p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform tests.as_service();
  execute p_sql into v;
  perform tests.as_owner();
  return v;
end $$;
create function pg_temp.shot_case(p_ref text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform tests.login(tests.client_a());
  v := public.client_create_case(gen_random_uuid(), p_ref, 'Synthetic terrace', 'Referral', 'SCREENSHOTS');
  perform public.client_set_screenshot_owner_role(v, 'SELLER');
  perform tests.as_owner();
  insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
  select v, tests.biz_a(), p, format('%s/%s/%s-%s.png', tests.biz_a(), v, p, repeat(p::text, 64)), 'image/png', 1000, repeat(p::text, 64), tests.client_a()
  from unnest(array[1, 2]) p;
  update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = v;
  return v;
end $$;
-- m(seq, speaker, text, time, flags, extra)
create function pg_temp.m(p_seq int, p_speaker text, p_text text, p_time text, p_flags jsonb default '[]', p_extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('seq', p_seq, 'speaker', p_speaker, 'kind', 'TEXT', 'text', p_text, 'time_raw', p_time, 'date_label', 'Today', 'flags', p_flags) || p_extra
$$;
create function pg_temp.t(p_msgs jsonb) returns jsonb language sql as $$
  select jsonb_build_object('schema', 'rre-transcript/1', 'messages', p_msgs)
$$;
update private.extraction_spend_config set enabled = true, monthly_allowance_usd = 5, per_business_daily_usd = 5 where id = 1;

select pg_temp.shot_case('RECON-1') as c \gset
select tests.login(tests.founder());
select (public.founder_request_extraction(:'c', gen_random_uuid()) ->> 'job_id') as job \gset
select tests.as_owner();
update public.screenshot_extraction_jobs set status = 'COMPLETE' where id = :'job';

-- the draft the reading produced: g1 = the same deposit request on screenshots 1 and 2 (not a proven overlap);
-- g2 = one bubble read with two different amounts (both readings kept); plus two genuine "Ok" on one screenshot
select pg_temp.t(jsonb_build_array(
  pg_temp.m(1, 'SELLER', 'If you can pay a deposit of ₦10m this week, I can hold the price.', '08:52', '["DUPLICATE_CANDIDATE"]', '{"review_group":"g1"}'),
  pg_temp.m(2, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'),
  pg_temp.m(3, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'),
  pg_temp.m(4, 'SELLER', 'If you can pay a deposit of ₦10m this week, I can hold the price.', '08:52', '["DUPLICATE_CANDIDATE"]', '{"review_group":"g1"}'),
  pg_temp.m(5, 'PROSPECT', 'I can pay ₦1m now.', '09:05', '["READING_CONFLICT"]',
    '{"review_group":"g2","readings":[{"position":1,"text":"I can pay ₦1m now.","kind":"TEXT"},{"position":2,"text":"I can pay ₦7m now.","kind":"TEXT"}]}')
)) as sys \gset
select pg_temp.svc(format('select public.internal_save_extraction_transcript(%L, %L)', :'job', :'sys')) as d1 \gset
select tests.is((:'d1'::jsonb ->> 'version')::int, 1, 'the reading''s draft with two review groups is stored as v1');
select sha256 as d1sha from public.case_transcripts where case_id = :'c' and version = 1 \gset

select tests.login(tests.founder());
select tests.throws(format('select public.client_confirm_transcript(%L, 1, %L)', :'c', :'d1sha'), '^VALIDATION.*resolve every possible duplicate',
  'unresolved possible duplicates and conflicting readings block confirmation (and so the analysis)');

-- stripping the flags and groups is not a decision
select public.client_save_transcript_version(:'c', 1, pg_temp.t(jsonb_build_array(
  pg_temp.m(1, 'SELLER', 'If you can pay a deposit of ₦10m this week, I can hold the price.', '08:52'),
  pg_temp.m(2, 'PROSPECT', 'Ok', '08:53'), pg_temp.m(3, 'PROSPECT', 'Ok', '08:53'),
  pg_temp.m(4, 'SELLER', 'If you can pay a deposit of ₦10m this week, I can hold the price.', '08:52'),
  pg_temp.m(5, 'PROSPECT', 'I can pay ₦1m now.', '09:05'))), 'flags removed') as v2 \gset
select tests.throws(format('select public.client_confirm_transcript(%L, 2, %L)', :'c', :'v2'::jsonb ->> 'sha256'), '^VALIDATION.*needs a decision',
  'removing the flags without a decision is refused: every group found by the reading must be resolved explicitly');

-- deleting every copy of a group loses a statement: refused
select public.client_save_transcript_version(:'c', 2, pg_temp.t(jsonb_build_array(
  pg_temp.m(1, 'PROSPECT', 'Ok', '08:53'), pg_temp.m(2, 'PROSPECT', 'Ok', '08:53'),
  pg_temp.m(3, 'PROSPECT', 'I can pay ₦1m now.', '09:05', '["READING_CONFLICT"]', '{"review_group":"g2","review_resolved":true}'))), 'deleted both copies') as v3 \gset
select tests.throws(format('select public.client_confirm_transcript(%L, 3, %L)', :'c', :'v3'::jsonb ->> 'sha256'), '^VALIDATION.*keeping at least one copy',
  'deleting every copy of a possible duplicate is refused');

-- malformed review data is refused at save time
select tests.throws(format('select public.client_save_transcript_version(%L, 3, %L, %L)', :'c',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Ok', '08:53', '["DUPLICATE_CANDIDATE"]'))), 'x'), '^VALIDATION.*without a review group',
  'a duplicate flag without its review group is refused');
select tests.throws(format('select public.client_save_transcript_version(%L, 3, %L, %L)', :'c',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Ok', '08:53', '["DUPLICATE_CANDIDATE"]', '{"review_group":"g1","review_resolved":"yes"}'))), 'x'), '^VALIDATION.*review resolved',
  'review_resolved must be a boolean');
select tests.throws(format('select public.client_save_transcript_version(%L, 3, %L, %L)', :'c',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Ok', '08:53', '[]', '{"readings":[{"position":1}]}'))), 'x'), '^VALIDATION.*readings',
  'a reading without text is refused');
select tests.throws(format('select public.client_save_transcript_version(%L, 3, %L, %L)', :'c',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Ok', '08:53', '["READING_CONFLICT"]', '{"review_group":"x; drop"}'))), 'x'), '^VALIDATION.*review group',
  'a review group must be a simple identifier');

-- one copy resolved is not enough while the other copy is still unresolved
select public.client_save_transcript_version(:'c', 3, pg_temp.t(jsonb_build_array(
  pg_temp.m(1, 'SELLER', 'If you can pay a deposit of ₦10m this week, I can hold the price.', '08:52', '["DUPLICATE_CANDIDATE"]', '{"review_group":"g1","review_resolved":true}'),
  pg_temp.m(2, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'), pg_temp.m(3, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'),
  pg_temp.m(4, 'SELLER', 'If you can pay a deposit of ₦10m this week, I can hold the price.', '08:52', '["DUPLICATE_CANDIDATE"]', '{"review_group":"g1"}'),
  pg_temp.m(5, 'PROSPECT', 'I can pay ₦1m now.', '09:05', '["READING_CONFLICT"]', '{"review_group":"g2","review_resolved":true}'))), 'half resolved') as v4 \gset
select tests.throws(format('select public.client_confirm_transcript(%L, 4, %L)', :'c', :'v4'::jsonb ->> 'sha256'), '^VALIDATION.*resolve every possible duplicate',
  'every flagged copy needs the decision, not just one');

-- resolved: one copy of the deposit request kept, the reading checked against the screenshot (₦7m), both "Ok" kept
select public.client_save_transcript_version(:'c', 4, pg_temp.t(jsonb_build_array(
  pg_temp.m(1, 'SELLER', 'If you can pay a deposit of ₦10m this week, I can hold the price.', '08:52', '["DUPLICATE_CANDIDATE"]', '{"review_group":"g1","review_resolved":true}'),
  pg_temp.m(2, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'), pg_temp.m(3, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'),
  pg_temp.m(4, 'PROSPECT', 'I can pay ₦7m now.', '09:05', '["READING_CONFLICT"]',
    '{"review_group":"g2","review_resolved":true,"original_text":"I can pay ₦1m now.","readings":[{"position":1,"text":"I can pay ₦1m now.","kind":"TEXT"},{"position":2,"text":"I can pay ₦7m now.","kind":"TEXT"}]}'))),
  'kept one copy; chose the reading') as v5 \gset
select public.client_confirm_transcript(:'c', 5, :'v5'::jsonb ->> 'sha256') as cf \gset
select tests.as_owner();
select tests.is((:'cf'::jsonb ->> 'version')::int, 6, 'after every decision the transcript is confirmed (v6)');
select body as rendered from public.case_messages where id = (:'cf'::jsonb ->> 'message_id')::uuid \gset
select tests.ok(:'rendered' like '%"I can pay ₦7m now."%' and :'rendered' not like '%₦1m%', 'the analysis reads only the chosen reading, never the rejected one');
select tests.is((length(:'rendered') - length(replace(:'rendered', '"Ok"', ''))) / 4, 2, 'both genuine "Ok" messages reach the analysis');
select tests.is((length(:'rendered') - length(replace(:'rendered', 'deposit of ₦10m', ''))) / length('deposit of ₦10m'), 1, 'the deposit request appears once');
select tests.is((select count(*)::int from public.case_transcripts where case_id = :'c'), 6, 'every version, including the reading''s draft with both copies, is kept');
select tests.is((select transcript -> 'messages' -> 0 ->> 'text' from public.case_transcripts where case_id = :'c' and version = 1),
  'If you can pay a deposit of ₦10m this week, I can hold the price.', 'the original draft (evidence) is unchanged');

-- ================================================================ screenshot order correction (final hardening)
select pg_temp.shot_case('RECON-3') as c3 \gset
select tests.login(tests.founder());
select (public.founder_request_extraction(:'c3', gen_random_uuid()) ->> 'job_id') as job3 \gset
select tests.as_owner();
update public.screenshot_extraction_jobs set status = 'COMPLETE' where id = :'job3';
-- the reading's draft found evidence that screenshot 2 belongs before screenshot 1
select pg_temp.svc(format('select public.internal_save_extraction_transcript(%L, %L)', :'job3',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Is it available?', '09:00'))) || '{"screenshot_order":[1,2],"order_conflicts":[{"position":2,"before":1}]}')) as o1 \gset
select sha256 as o1sha from public.case_transcripts where case_id = :'c3' and version = 1 \gset
select tests.login(tests.founder());
select tests.throws(format('select public.client_confirm_transcript(%L, 1, %L)', :'c3', :'o1sha'), '^VALIDATION.*out of order',
  'evidence that the screenshots are out of order blocks confirmation');
select tests.throws(format('select public.client_request_transcript_reorder(%L, %L, 1)', :'c3', '{2}'), '^VALIDATION.*every screenshot',
  'a reorder must list every screenshot');
select tests.throws(format('select public.client_request_transcript_reorder(%L, %L, 1)', :'c3', '{2,2}'), '^VALIDATION.*every screenshot', '... exactly once');
select tests.throws(format('select public.client_request_transcript_reorder(%L, %L, 1)', :'c3', '{2,3}'), '^VALIDATION.*every screenshot', '... and only its own');
select tests.throws(format('select public.client_request_transcript_reorder(%L, %L, 7)', :'c3', '{2,1}'), '^STALE_VERSION', 'a reorder based on an old version is refused');
select public.client_request_transcript_reorder(:'c3', '{2,1}', 1) as grant3 \gset
select tests.ok(:'grant3'::jsonb ->> 'job_id' = :'job3' and :'grant3'::jsonb ->> 'user_id' = tests.founder()::text and :'grant3'::jsonb -> 'upload_order' = '[1,2]',
  'the founder may rebuild: the stored readings of the completed job, the requesting user and the upload order are returned');
select tests.login(tests.client_b());
select tests.throws(format('select public.client_request_transcript_reorder(%L, %L, 1)', :'c3', '{2,1}'), '^NOT_FOUND', 'another business cannot reorder');
select tests.login(tests.client_a());
select tests.throws(format('select public.client_request_transcript_reorder(%L, %L, 1)', :'c3', '{2,1}'), '^FORBIDDEN', 'the case''s own business cannot reorder (founder only)');
select tests.login(tests.client_a());
select tests.throws(format('select public.internal_save_reordered_transcript(%L, %L, %L, 1, %L, %L)', :'c3', :'job3', '{2,1}', pg_temp.t('[]'), tests.client_a()),
  'permission denied', 'only the service saves a rebuilt transcript (the business cannot call it)');
select tests.as_owner();
select tests.throws(format('select public.internal_save_reordered_transcript(%L, %L, %L, 1, %L, %L)', :'c3', :'job3', '{2,1}', pg_temp.t('[]'), tests.client_a()),
  '^FORBIDDEN: service role required', '... and it checks the service role itself');
-- the service refuses a rebuilt transcript that does not follow the order, a requester outside the business, a stale base
select tests.throws($$select pg_temp.svc(format('select public.internal_save_reordered_transcript(%L, %L, %L, 1, %L, %L)', $$ || quote_literal(:'c3') || $$, $$ || quote_literal(:'job3') || $$, '{2,1}',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Is it available?', '09:00'))) || '{"screenshot_order":[1,2]}', tests.founder()))$$, '^VALIDATION.*requested order',
  'the rebuilt transcript must follow the requested order');
select tests.throws($$select pg_temp.svc(format('select public.internal_save_reordered_transcript(%L, %L, %L, 1, %L, %L)', $$ || quote_literal(:'c3') || $$, $$ || quote_literal(:'job3') || $$, '{2,1}',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Is it available?', '09:00'))) || '{"screenshot_order":[2,1]}', tests.client_a()))$$, '^FORBIDDEN', 'the requester must be the founder (not even the case''s own business)');
select pg_temp.svc(format('select public.internal_save_reordered_transcript(%L, %L, %L, 1, %L, %L)', :'c3', :'job3', '{2,1}',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Is it available?', '09:00'))) || '{"screenshot_order":[2,1],"order_conflicts":[]}', tests.founder())) as r2 \gset
select tests.is((:'r2'::jsonb ->> 'version')::int, 2, 'the rebuilt transcript is a new version');
select tests.ok((select status_at_creation = 'DRAFT' and extraction_job_id = :'job3'::uuid and based_on_version = 1 and created_by = tests.founder()
                   and edit_summary like '%order chosen by the founder: 2, 1' from public.case_transcripts where case_id = :'c3' and version = 2),
  'it is a reading-derived draft (same job, no new reading), based on v1, created by the founder');
select tests.ok((select details -> 'upload_order' = '[1,2]' and details -> 'from_order' = '[1,2]' and details -> 'to_order' = '[2,1]' and details ->> 'requested_by' = tests.founder()::text
                   from public.audit_log where case_id = :'c3' and action = 'TRANSCRIPT_REORDERED'),
  'the audit trail records upload order, previous order, new order and who');
select tests.ok((select array_agg(position order by position) = '{1,2}' from public.case_screenshots where case_id = :'c3'), 'upload order (the evidence) is unchanged');
select tests.ok((select transcript -> 'order_conflicts' = '[{"position":2,"before":1}]' from public.case_transcripts where case_id = :'c3' and version = 1), 'the earlier draft is kept unchanged');
select sha256 as r2sha from public.case_transcripts where case_id = :'c3' and version = 2 \gset
select tests.login(tests.founder());
select tests.is((public.client_confirm_transcript(:'c3', 2, :'r2sha') ->> 'version')::int, 3, 'in the corrected order (no remaining ordering evidence) the transcript can be confirmed');
select tests.throws(format('select public.client_request_transcript_reorder(%L, %L, 3)', :'c3', '{1,2}'), '^INVALID_STATE.*already confirmed', 'a confirmed transcript is not reordered');
select tests.as_owner();

-- "the order is right" is an explicit decision when the reading suggests otherwise
select pg_temp.shot_case('RECON-4') as c4 \gset
select tests.login(tests.founder());
select (public.founder_request_extraction(:'c4', gen_random_uuid()) ->> 'job_id') as job4 \gset
select tests.as_owner();
update public.screenshot_extraction_jobs set status = 'COMPLETE' where id = :'job4';
select pg_temp.svc(format('select public.internal_save_extraction_transcript(%L, %L)', :'job4',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Is it available?', '09:00'))) || '{"screenshot_order":[1,2],"order_conflicts":[{"position":2,"before":1}]}'));
select tests.login(tests.founder());
select tests.throws(format('select public.client_save_transcript_version(%L, 1, %L, %L)', :'c4',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Is it available?', '09:00'))) || '{"order_confirmed":"yes"}', 'x'), '^VALIDATION.*order confirmed', 'order_confirmed must be a boolean');
select public.client_save_transcript_version(:'c4', 1,
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Is it available?', '09:00'))) || '{"screenshot_order":[1,2],"order_conflicts":[{"position":2,"before":1}],"order_confirmed":true}', 'order is right') as k2 \gset
select tests.is((public.client_confirm_transcript(:'c4', 2, :'k2'::jsonb ->> 'sha256') ->> 'version')::int, 3, 'after stating that the order is right, the transcript can be confirmed');
select tests.as_owner();

-- a draft without review groups (no duplicates found) is not affected
select pg_temp.shot_case('RECON-2') as c2 \gset
select tests.login(tests.founder());
select (public.founder_request_extraction(:'c2', gen_random_uuid()) ->> 'job_id') as job2 \gset
select tests.as_owner();
update public.screenshot_extraction_jobs set status = 'COMPLETE' where id = :'job2';
select pg_temp.svc(format('select public.internal_save_extraction_transcript(%L, %L)', :'job2',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'), pg_temp.m(2, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'))))) as e1 \gset
select sha256 as e1sha from public.case_transcripts where case_id = :'c2' and version = 1 \gset
select tests.login(tests.founder());
select tests.is((public.client_confirm_transcript(:'c2', 1, :'e1sha') ->> 'version')::int, 2,
  'genuine repeats on one screenshot (informational POSSIBLE_DUPLICATE) never block confirmation');
select tests.as_owner();
rollback;
