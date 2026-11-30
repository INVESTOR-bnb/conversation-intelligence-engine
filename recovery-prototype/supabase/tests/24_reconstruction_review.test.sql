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

select tests.login(tests.client_a());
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

-- a draft without review groups (no duplicates found) is not affected
select pg_temp.shot_case('RECON-2') as c2 \gset
select tests.login(tests.founder());
select (public.founder_request_extraction(:'c2', gen_random_uuid()) ->> 'job_id') as job2 \gset
select tests.as_owner();
update public.screenshot_extraction_jobs set status = 'COMPLETE' where id = :'job2';
select pg_temp.svc(format('select public.internal_save_extraction_transcript(%L, %L)', :'job2',
  pg_temp.t(jsonb_build_array(pg_temp.m(1, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'), pg_temp.m(2, 'PROSPECT', 'Ok', '08:53', '["POSSIBLE_DUPLICATE"]'))))) as e1 \gset
select sha256 as e1sha from public.case_transcripts where case_id = :'c2' and version = 1 \gset
select tests.login(tests.client_a());
select tests.is((public.client_confirm_transcript(:'c2', 1, :'e1sha') ->> 'version')::int, 2,
  'genuine repeats on one screenshot (informational POSSIBLE_DUPLICATE) never block confirmation');
select tests.as_owner();
rollback;
