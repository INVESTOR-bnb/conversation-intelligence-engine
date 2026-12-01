-- Stage 3A: screenshot intelligence — privacy gate, ownership, extraction jobs (atomic claims, reservations,
-- interruption, retry, overrun), provider-wide lease and request scheduling, immutable transcripts, atomic
-- confirmation, manifest v3, analysis guards, screenshot viewing and tenant isolation. Synthetic data only.
begin;
select tests.as_owner();
select tests.seed();

-- A submitted screenshot case of client A with two stored screenshots (fixture rows), owner SELLER.
create function pg_temp.shot_case(p_ref text, p_owner text default 'SELLER') returns uuid language plpgsql as $$
declare v uuid;
begin
  perform tests.login(tests.client_a());
  v := public.client_create_case(gen_random_uuid(), p_ref, 'Synthetic terrace', 'Referral', 'SCREENSHOTS');
  if p_owner is not null then perform public.client_set_screenshot_owner_role(v, p_owner); end if;
  perform tests.as_owner();
  insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
  select v, tests.biz_a(), p, format('%s/%s/%s-%s.png', tests.biz_a(), v, p, repeat(p::text, 64)), 'image/png', 1000, repeat(p::text, 64), tests.client_a()
  from unnest(array[1, 2]) p;
  update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = v;
  return v;
end $$;
create function pg_temp.enable(p_allowance numeric default 2.00) returns void language sql as $$
  update private.extraction_spend_config set enabled = true, monthly_allowance_usd = p_allowance where id = 1;
$$;
create function pg_temp.svc(p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform tests.as_service();
  execute p_sql into v;
  perform tests.as_owner();
  return v;
end $$;
create function pg_temp.svc_throws(p_sql text, p_pattern text, p_desc text) returns void language plpgsql as $$
begin
  perform tests.as_service();
  perform tests.throws(p_sql, p_pattern, p_desc);
  perform tests.as_owner();
end $$;
create function pg_temp.transcript(p_extra jsonb default '[]') returns jsonb language sql as $$
  select jsonb_build_object('schema', 'rre-transcript/1', 'messages', jsonb_build_array(
    jsonb_build_object('seq', 1, 'speaker', 'PROSPECT', 'kind', 'TEXT', 'text', 'Is the terrace still available?', 'time_raw', '09:02', 'date_label', 'Yesterday', 'flags', '[]'::jsonb),
    jsonb_build_object('seq', 2, 'speaker', 'SELLER', 'kind', 'MEDIA_PLACEHOLDER', 'text', 'Site Plan (TEST).pdf', 'time_raw', '09:05', 'date_label', 'Yesterday', 'flags', '["FORWARDED"]'::jsonb),
    jsonb_build_object('seq', 3, 'speaker', 'PROSPECT', 'kind', 'DELETED', 'text', 'This message was deleted', 'time_raw', '09:07', 'date_label', 'Yesterday', 'flags', '[]'::jsonb)
  ) || p_extra)
$$;

-- ================================================================ privacy gate (fail closed)
select tests.is((select data_class from public.businesses where id = tests.biz_a()), 'SYNTHETIC', 'test business classified SYNTHETIC by the fixture');
insert into public.businesses (id, name) values ('10000000-0000-4000-8000-0000000000c1', 'Unclassified Co');
select tests.is((select data_class from public.businesses where id = '10000000-0000-4000-8000-0000000000c1'), 'UNCLASSIFIED', 'a new business is UNCLASSIFIED by default');
select tests.ok(not private.processor_allowed('10000000-0000-4000-8000-0000000000c1', 'ANALYSIS'), 'UNCLASSIFIED: analysis not allowed');
select tests.ok(not (select real_data_approved from private.processor_approvals where provider = 'kimi' and purpose = 'EXTRACTION'), 'no processor is approved for real data');

select tests.login(tests.client_a());
select tests.throws($$select public.founder_set_business_data_class(tests.biz_a(), 'REAL')$$, '^FORBIDDEN', 'a business cannot change its own data class');
select tests.login(tests.founder());
select public.founder_set_business_data_class(tests.biz_b(), 'REAL');
select tests.as_owner();
select tests.ok(not private.processor_allowed(tests.biz_b(), 'ANALYSIS') and not private.processor_allowed(tests.biz_b(), 'EXTRACTION'),
  'REAL business: neither analysis nor extraction while the processor is not approved');
select tests.ok(exists (select 1 from public.audit_log where action = 'BUSINESS_DATA_CLASS_SET' and business_id = tests.biz_b()), 'classification is audited');

-- a REAL business's TEXT case cannot be analysed (pasted conversations are protected too)
select tests.login(tests.client_b());
select public.client_create_case(gen_random_uuid(), 'REAL-TXT', 'Course', 'Referral', 'TEXT', 'Customer: hello, is the course still open?') as rt \gset
select tests.as_owner();
update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = :'rt';
select tests.login(tests.founder());
select tests.throws(format('select public.founder_start_analysis(%L)', :'rt'), '^PROCESSOR_NOT_APPROVED', 'analysis of a REAL business is refused (PROCESSOR_NOT_APPROVED)');

-- ================================================================ ownership
select pg_temp.shot_case('SHOT-1') as c \gset
select tests.is((select screenshot_owner_role from public.cases where id = :'c'), 'SELLER', 'the business set the screenshot owner in DRAFT');
select tests.login(tests.client_a());
select tests.throws(format('select public.client_set_screenshot_owner_role(%L, %L)', :'c', 'PROSPECT'), '^INVALID_STATE', 'the owner cannot change after submission');
select tests.login(tests.client_b());
select public.client_create_case(gen_random_uuid(), 'B-SHOT', 'Course', 'Referral', 'SCREENSHOTS') as bshot \gset
select tests.login(tests.client_a());
select tests.throws(format('select public.client_set_screenshot_owner_role(%L, %L)', :'bshot', 'SELLER'), '^NOT_FOUND', 'another business''s case is NOT_FOUND');

-- ================================================================ analysis guard: unconfirmed screenshots
select tests.login(tests.founder());
select tests.throws(format('select public.founder_start_analysis(%L)', :'c'), '^TRANSCRIPT_NOT_CONFIRMED', 'screenshots without a confirmed transcript are never analysed');

-- ================================================================ extraction request
select tests.throws(format('select public.founder_request_extraction(%L, gen_random_uuid())', :'c'), '^EXTRACTION_DISABLED', 'extraction is off by default');
select tests.as_owner();
update private.extraction_spend_config set enabled = true where id = 1;
select tests.login(tests.founder());
select tests.throws(format('select public.founder_request_extraction(%L, gen_random_uuid())', :'c'), '^BUDGET_EXCEEDED', 'monthly allowance 0 (default) refuses before any request');
select tests.as_owner();
select pg_temp.enable(2.00);
select tests.login(tests.client_a());
select tests.throws(format('select public.founder_request_extraction(%L, gen_random_uuid())', :'c'), '^FORBIDDEN', 'a business cannot start an extraction');
select tests.login(tests.founder());
select gen_random_uuid() as key1 \gset
select public.founder_request_extraction(:'c', :'key1') as r1 \gset
select tests.is((:'r1'::jsonb ->> 'images')::int, 2, 'job created with one checkpoint row per stored screenshot');
select tests.is((public.founder_request_extraction(:'c', :'key1') ->> 'replayed')::boolean, true, 'same idempotency key → same job (double tap / replay)');
select tests.throws(format('select public.founder_request_extraction(%L, gen_random_uuid())', :'c'), '^JOB_ALREADY_ACTIVE', 'a second job while one is active is refused');
select (:'r1'::jsonb ->> 'job_id') as job \gset
select tests.is(tests.budget_checked(:'job') ->> 'ok', 'true', 'job budget gate passed on measured estimates (2 x USD 0.060051 within USD 2.00)');
select pg_temp.shot_case('SHOT-NOOWNER', null) as nown \gset
select tests.login(tests.founder());
select tests.throws(format('select public.founder_request_extraction(%L, gen_random_uuid())', :'nown'), '^OWNER_ROLE_REQUIRED', 'no extraction until the business says whose phone took the screenshots');

-- ================================================================ claims, reservation, record
select tests.as_owner();
select tests.login(tests.founder());
select tests.throws(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-aaaaaaaa'), 'permission denied', 'the founder cannot call internal claim functions');
select tests.as_owner();
select pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-aaaaaaaa')) as cl1 \gset
select tests.is((:'cl1'::jsonb ->> 'position')::int, 1, 'first claim: image 1');
select tests.is((pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-bbbbbbbb')) ->> 'busy')::boolean, true,
  'a second invocation (another tab) gets BUSY, not a second claim');
select (:'cl1'::jsonb ->> 'image_id') as img1 \gset
select pg_temp.svc_throws(format($q$select public.internal_reserve_extraction_image(%L, %L, 4095)$q$, :'img1', 'inv-bbbbbbbb'), 'CLAIM_NOT_HELD',
  'only the claim holder can reserve');
select pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 4095)', :'img1', 'inv-aaaaaaaa')) as res1 \gset
select pg_temp.svc_throws(format($q$select public.internal_record_extraction_image(%L, %L, true, true, '{}', 4472, 500, 15000, 'r0', null)$q$, :'img1', 'inv-aaaaaaaa'),
  'NOT_DISPATCHED', 'a sent result is refused unless the request was marked dispatched before sending');
select pg_temp.svc(format('select public.internal_mark_extraction_dispatched(%L, %L)', :'img1', 'inv-aaaaaaaa'));
select pg_temp.svc_throws(format($q$select public.internal_mark_extraction_dispatched(%L, %L)$q$, :'img1', 'inv-aaaaaaaa'), 'ALREADY_DISPATCHED',
  'one dispatch per attempt: a second paid request for the same claim is refused');
select pg_temp.svc_throws(format($q$select public.internal_release_extraction_image(%L, %L, 'SLOT_UNAVAILABLE')$q$, :'img1', 'inv-aaaaaaaa'), 'CANNOT_RELEASE_DISPATCHED',
  'a dispatched request cannot be released back to PENDING');
select tests.is((:'res1'::jsonb ->> 'reserved_usd')::numeric, 0.060051, 'reservation from the estimate: (ceil(4095×1.10)+512)×3e-6 + 3000×15e-6 = 0.060051');
select tests.is((:'res1'::jsonb ->> 'input_bound')::int, 5017, 'input bound 5017 covers the observed estimate+377');
select pg_temp.svc_throws(format($q$select public.internal_record_extraction_image(%L, %L, true, true, '{}', 4472, 500, 15000, 'r1', null)$q$, :'img1', 'inv-bbbbbbbb'),
  'CLAIM_NOT_HELD', 'a result from a non-holder is refused');
select pg_temp.svc(format($q$select public.internal_record_extraction_image(%L, %L, true, true, '{"messages":[]}', 4472, 500, 15000, 'req-1', null)$q$, :'img1', 'inv-aaaaaaaa')) as rec1 \gset
select tests.is((select state from public.screenshot_extraction_images where id = :'img1'), 'DONE', 'answer recorded: DONE');
select tests.is((select cost_usd from public.screenshot_extraction_images where id = :'img1'), 0.020916, 'cost from reported usage: 4472×3e-6 + 500×15e-6');
select tests.ok(exists (select 1 from private.screenshot_extraction_raw where image_id = :'img1'), 'raw answer stored in the private table, same transaction');
select tests.is((pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-cccccccc')) ->> 'position')::int, 2,
  'next claim moves to image 2; DONE is never claimed again');

-- interruption: the claim on image 2 expires → INTERRUPTED, worst case HELD, never re-sent automatically
select id as img2 from public.screenshot_extraction_images where job_id = :'job' and position = 2 \gset
select pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 4095)', :'img2', 'inv-cccccccc'));
select pg_temp.svc(format('select public.internal_mark_extraction_dispatched(%L, %L)', :'img2', 'inv-cccccccc'));
update public.screenshot_extraction_images set claimed_at = now() - interval '10 minutes' where id = :'img2';
select tests.is((pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-dddddddd')) ->> 'done')::boolean, true,
  'after expiry nothing is re-claimed: the job finishes');
select tests.is((select state || ':' || held_usd from public.screenshot_extraction_images where id = :'img2'), 'INTERRUPTED:0.060051', 'interrupted image: worst case held');
select tests.is((select status from public.screenshot_extraction_jobs where id = :'job'), 'COMPLETE', 'job complete with one interrupted image');
select pg_temp.svc_throws(format($q$select public.internal_record_extraction_image(%L, %L, true, true, '{}', 1, 1, 1, null, null)$q$, :'img2', 'inv-cccccccc'),
  'CLAIM_NOT_HELD', 'a late result from the dead claim cannot write');
select tests.login(tests.founder());
select public.founder_retry_extraction_image(:'img2');
select tests.as_owner();
select tests.is((select count(*)::int from public.screenshot_extraction_images where job_id = :'job' and position = 2 and attempt = 2 and state = 'PENDING'), 1, 'founder retry: one new attempt');
select tests.login(tests.founder());
select tests.throws(format('select public.founder_retry_extraction_image(%L)', :'img2'), 'NOT_RETRYABLE|JOB_ALREADY_ACTIVE|INVALID_STATE', 'the same image cannot be retried twice from attempt 1');
select public.founder_reconcile_extraction_image(:'img2', 0.0, 'Kimi billing shows no charge for this request');
select tests.as_owner();
select tests.is((select held_usd from public.screenshot_extraction_images where id = :'img2'), 0::numeric, 'reconciliation releases the held amount');

-- failure without usage after sending: worst case held
select pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-eeeeeeee')) as cl3 \gset
select pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 4095)', :'cl3'::jsonb ->> 'image_id', 'inv-eeeeeeee'));
select pg_temp.svc(format('select public.internal_mark_extraction_dispatched(%L, %L)', :'cl3'::jsonb ->> 'image_id', 'inv-eeeeeeee'));
select pg_temp.svc(format($q$select public.internal_record_extraction_image(%L, %L, false, true, null, null, null, 60000, null, 'PROVIDER_TIMEOUT')$q$, :'cl3'::jsonb ->> 'image_id', 'inv-eeeeeeee'));
select tests.is((select held_usd from public.screenshot_extraction_images where id = (:'cl3'::jsonb ->> 'image_id')::uuid), 0.060051, 'timeout after sending: worst case held, image FAILED');

-- envelope: an estimate above the cap is refused before any paid request
select pg_temp.shot_case('SHOT-BIG') as big \gset
select tests.login(tests.founder());
select (public.founder_request_extraction(:'big', gen_random_uuid()) ->> 'job_id') as bigjob \gset
select tests.budget_checked(:'bigjob');
select tests.as_owner();
select pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'bigjob', 'inv-ffffffff')) as clb \gset
select tests.is(pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 9000)', :'clb'::jsonb ->> 'image_id', 'inv-ffffffff')) ->> 'code',
  'ESTIMATE_OUTSIDE_ENVELOPE', 'estimate outside the validated envelope: refused, nothing sent');
select tests.is((select held_usd + coalesce(cost_usd, 0) from public.screenshot_extraction_images where id = (:'clb'::jsonb ->> 'image_id')::uuid), 0::numeric, '... and nothing held or charged');

-- overrun: usage above the reservation stops the job and switches extraction off
select pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'bigjob', 'inv-gggggggg')) as clo \gset
select pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 4095)', :'clo'::jsonb ->> 'image_id', 'inv-gggggggg'));
select pg_temp.svc(format('select public.internal_mark_extraction_dispatched(%L, %L)', :'clo'::jsonb ->> 'image_id', 'inv-gggggggg'));
select pg_temp.svc(format($q$select public.internal_record_extraction_image(%L, %L, true, true, '{}', 9999, 500, 1000, 'r', null)$q$, :'clo'::jsonb ->> 'image_id', 'inv-gggggggg')) as ov \gset
select tests.is((:'ov'::jsonb ->> 'overrun')::boolean, true, 'provider usage above the input bound is detected');
select tests.is((select status from public.screenshot_extraction_jobs where id = :'bigjob'), 'STOPPED', 'overrun stops the job');
select tests.is((select enabled from private.extraction_spend_config), false, 'overrun switches extraction off until the founder reviews');
select pg_temp.enable(2.00);

-- spending caps: per-business daily
update private.extraction_spend_config set per_business_daily_usd = 0.05 where id = 1;
select pg_temp.shot_case('SHOT-CAP') as cap \gset
select tests.login(tests.founder());
select tests.throws(format('select public.founder_request_extraction(%L, gen_random_uuid())', :'cap'), '^BUDGET_EXCEEDED', 'per-business daily cap refuses the job up front');
select tests.as_owner();
update private.extraction_spend_config set per_business_daily_usd = 1.00 where id = 1;

-- ================================================================ provider lease and scheduler
update private.provider_capacity set min_gap_ms = 0 where provider = 'kimi'; -- window behaviour only, for this block
select tests.is(pg_temp.svc($$select public.internal_acquire_provider_owner('kimi', 'EXTRACTION', 'x1', 60)$$) ->> 'granted', 'true', 'extraction takes the lease');
select tests.is(pg_temp.svc($$select public.internal_acquire_provider_owner('kimi', 'ANALYSIS', 'a1', 150)$$) ->> 'code', 'PROVIDER_BUSY',
  'analysis refused PROVIDER_BUSY while extraction owns the lease (before any reservation)');
select tests.ok((select analysis_waiting_since is not null from private.provider_capacity where provider = 'kimi'), 'the waiting analysis is recorded (starvation guard)');
select tests.throws($$select pg_temp.svc('select public.internal_schedule_provider_request(''kimi'', ''intruder'', ''ESTIMATE'')')$$, 'LEASE_NOT_HELD',
  'a request start without the lease is refused');
select tests.is(pg_temp.svc($$select public.internal_schedule_provider_request('kimi', 'x1', 'ESTIMATE')$$) ->> 'granted', 'true', 'start 1 granted (token estimate counted)');
select tests.is(pg_temp.svc($$select public.internal_schedule_provider_request('kimi', 'x1', 'GENERATE')$$) ->> 'granted', 'true', 'start 2 granted');
select tests.is(pg_temp.svc($$select public.internal_schedule_provider_request('kimi', 'x1', 'ESTIMATE')$$) ->> 'granted', 'true', 'start 3 granted');
select pg_temp.svc($$select public.internal_schedule_provider_request('kimi', 'x1', 'GENERATE')$$) as s4 \gset
select tests.ok((:'s4'::jsonb ->> 'granted')::boolean = false and (:'s4'::jsonb ->> 'wait_ms')::bigint between 59000 and 60100,
  'start 4 within the rolling 60 s window must wait ≈ 60 s (3 starts per minute)');
select tests.is((select count(*)::int from private.provider_request_log where provider = 'kimi'), 3, 'every granted start is logged before sending; a refused one is not');
select pg_temp.svc($$select to_jsonb(public.internal_release_provider_owner('kimi', 'x1'))$$);
select tests.is(pg_temp.svc($$select public.internal_acquire_provider_owner('kimi', 'EXTRACTION', 'x2', 60)$$) ->> 'code', 'ANALYSIS_WAITING',
  'extraction may not take the lease while an analysis is waiting');
select pg_temp.svc($$select public.internal_acquire_provider_owner('kimi', 'ANALYSIS', 'a1', 150)$$) as qa \gset
select tests.ok(:'qa'::jsonb ->> 'code' = 'PROVIDER_BUSY' and (:'qa'::jsonb ->> 'retry_after_ms')::bigint > 50000,
  'quiet-start admission: analysis waits until no request started in the last 60 s');
update private.provider_request_log set started_at = started_at - interval '61 seconds';
select tests.is(pg_temp.svc($$select public.internal_acquire_provider_owner('kimi', 'ANALYSIS', 'a1', 150)$$) ->> 'granted', 'true', 'after a quiet minute the analysis is admitted');
select tests.ok((select analysis_waiting_since is null and holder_kind = 'ANALYSIS' from private.provider_capacity where provider = 'kimi'), 'the waiting flag is cleared');
update private.provider_capacity set lease_expires_at = clock_timestamp() - interval '1 second' where provider = 'kimi';
select tests.throws($$select pg_temp.svc('select public.internal_schedule_provider_request(''kimi'', ''a1'', ''ESTIMATE'')')$$, 'LEASE_NOT_HELD', 'an expired lease cannot schedule');
select tests.is(pg_temp.svc($$select public.internal_acquire_provider_owner('kimi', 'EXTRACTION', 'x3', 60)$$) ->> 'granted', 'true', 'an expired lease frees itself');
select pg_temp.svc($$select to_jsonb(public.internal_release_provider_owner('kimi', 'x3'))$$);
update private.provider_capacity set min_gap_ms = 1000 where provider = 'kimi';

-- ================================================================ transcripts: drafts, edits, immutability
select pg_temp.svc_throws(format($q$select public.internal_save_extraction_transcript(%L, %L)$q$, :'bigjob', pg_temp.transcript()), 'INVALID_STATE',
  'no draft from a job that is not complete');
select pg_temp.svc(format('select public.internal_save_extraction_transcript(%L, %L)', :'job', pg_temp.transcript())) as d1 \gset
select tests.is((:'d1'::jsonb ->> 'version')::int, 1, 'draft v1 from the completed job');
select tests.login(tests.founder());
select tests.throws(format('select public.founder_retry_extraction_image(%L)', (:'cl3'::jsonb ->> 'image_id')), '^DRAFT_ALREADY_CREATED',
  'no retry once the draft exists (the business types or removes the placeholder instead)');
select tests.as_owner();
select tests.is((pg_temp.svc(format('select public.internal_save_extraction_transcript(%L, %L)', :'job', pg_temp.transcript())) ->> 'replayed')::boolean, true,
  'saving the same job''s draft again is a replay');
select tests.throws(format('update public.case_transcripts set edit_summary = %L where case_id = %L', 'x', :'c'), '^IMMUTABLE', 'transcript versions cannot be updated, even by the owner');
select tests.throws(format('delete from public.case_transcripts where case_id = %L', :'c'), '^IMMUTABLE', '... or deleted');

select tests.login(tests.client_b());
select tests.is((select count(*)::int from public.case_transcripts where case_id = :'c'), 0, 'another business cannot read the transcript (RLS)');
select tests.throws(format('select public.client_save_transcript_version(%L, 1, %L, %L)', :'c', pg_temp.transcript(), 'x'), '^NOT_FOUND', '... or edit it');
select tests.throws(format('select public.client_confirm_transcript(%L, 1, %L)', :'c', repeat('a', 64)), '^NOT_FOUND', '... or confirm it');
select tests.throws(format('select public.client_authorize_screenshot_view(%L)', :'c'), '^NOT_FOUND', '... or view its screenshots');
select tests.is((select count(*)::int from public.screenshot_extraction_jobs), 0, 'businesses see no extraction jobs');
select tests.throws('select count(*) from private.screenshot_extraction_raw', 'permission denied', 'raw model answers are not reachable through the API');
-- Stage 3A-1: the transcript is founder-only; the case's own business sees, edits, reorders and confirms nothing
select tests.login(tests.client_a2());
select tests.is((select count(*)::int from public.case_transcripts where case_id = :'c'), 0, 'the business itself cannot read the extracted transcript (founder only)');
select tests.is((select count(*)::int from public.case_transcript_heads where case_id = :'c'), 0, '... nor which version is confirmed');
select tests.is((select count(*)::int from public.screenshot_extraction_jobs), 0, 'members of the business do not see job internals either');
select tests.login(tests.client_a());
select tests.throws(format('select public.client_transcript_state(%L)', :'c'), '^NOT_FOUND', 'the business cannot read the transcript state');
select tests.throws(format('select public.client_save_transcript_version(%L, 1, %L, %L)', :'c', pg_temp.transcript(), 'x'), '^FORBIDDEN', 'the business cannot edit the transcript');
select tests.throws(format('select public.client_confirm_transcript(%L, 1, %L)', :'c', :'d1'::jsonb ->> 'sha256'), '^FORBIDDEN', 'the business cannot confirm the transcript');
select tests.throws(format('select public.client_request_transcript_reorder(%L, array[1,2], 1)', :'c'), '^FORBIDDEN', 'the business cannot reorder the screenshots');
select tests.throws(format('select public.client_authorize_screenshot_view(%L)', :'c'), '^NOT_FOUND', 'the business cannot open the screenshot review');

select tests.login(tests.founder());
select public.client_save_transcript_version(:'c', 1,
  pg_temp.transcript(jsonb_build_array(jsonb_build_object('seq', 4, 'speaker', 'UNCLEAR', 'kind', 'TEXT', 'text', 'Ok', 'time_raw', '09:08', 'flags', '[]'::jsonb))),
  'added a missing message') as v2 \gset
select tests.is((:'v2'::jsonb ->> 'version')::int, 2, 'edit creates version 2');
select tests.throws(format('select public.client_save_transcript_version(%L, 1, %L, %L)', :'c', pg_temp.transcript(), 'x'), '^STALE_VERSION',
  'an edit based on an old version is refused (stale-review guard)');
select tests.throws(format('select public.client_confirm_transcript(%L, 2, %L)', :'c', repeat('0', 64)), '^STALE_VERSION', 'confirming a hash that is not the reviewed version is refused');
select tests.throws(format('select public.client_confirm_transcript(%L, 2, %L)', :'c', :'v2'::jsonb ->> 'sha256'), '^VALIDATION.*unclear',
  'an UNCLEAR speaker blocks confirmation');
select public.client_save_transcript_version(:'c', 2,
  pg_temp.transcript(jsonb_build_array(jsonb_build_object('seq', 4, 'speaker', 'UNCLEAR', 'speaker_not_sure', true, 'kind', 'TEXT', 'text', 'Ok', 'time_raw', '09:08', 'flags', '[]'::jsonb))),
  'marked not sure') as v3 \gset
select tests.login(tests.client_a());
select tests.throws(format('select public.client_confirm_transcript(%L, 3, %L)', :'c', :'v3'::jsonb ->> 'sha256'), '^FORBIDDEN', 'the business cannot confirm even the reviewed version');
select tests.as_owner();
select evidence_version as ev0 from public.cases where id = :'c' \gset
select tests.login(tests.founder());
select public.client_confirm_transcript(:'c', 3, :'v3'::jsonb ->> 'sha256') as cf \gset
select tests.as_owner();
select tests.is((:'cf'::jsonb ->> 'version')::int, 4, 'confirmation writes a NEW confirmed version (v4); v3 is untouched');
select tests.ok((select origin = 'CONFIRMED_TRANSCRIPT' and kind = 'PASTED_CONVERSATION' and transcript_id = (:'cf'::jsonb ->> 'transcript_id')::uuid
                 from public.case_messages where id = (:'cf'::jsonb ->> 'message_id')::uuid), 'one transcript message, existing kind, linked to the confirmed version');
select tests.is((select transcript_id from public.case_transcript_heads where case_id = :'c'), (:'cf'::jsonb ->> 'transcript_id')::uuid, 'the head points at the confirmed version');
select tests.is((select evidence_version from public.cases where id = :'c'), :'ev0'::int + 1, 'evidence version bumped in the same transaction');
select body as rendered from public.case_messages where id = (:'cf'::jsonb ->> 'message_id')::uuid \gset
select tests.ok(:'rendered' like '%[1] CUSTOMER · Yesterday 09:02 · "Is the terrace still available?"%', 'statements are quoted, buyer shown as CUSTOMER');
select tests.ok(:'rendered' like '%[2] BUSINESS · Yesterday 09:05 · FORWARDED (not written by this sender) · EVENT media or document shared (screenshot shows: "Site Plan (TEST).pdf")%',
  'a forwarded document is an EVENT, marked forwarded, never a statement');
select tests.ok(:'rendered' like '%[3] CUSTOMER · Yesterday 09:07 · EVENT deleted message (screenshot shows: "This message was deleted")%', 'a deleted message is an EVENT');
select tests.ok(:'rendered' like '%[4] UNCLEAR SPEAKER · 09:08 · "Ok"%', 'a "not sure" speaker stays UNCLEAR');
select tests.ok((select actor_role = 'FOUNDER' from public.audit_log where action = 'TRANSCRIPT_CONFIRMED' and case_id = :'c' order by at desc limit 1), 'the confirmation is audited as the founder''s');
select tests.login(tests.founder());
select tests.throws(format('select public.client_confirm_transcript(%L, 3, %L)', :'c', :'v3'::jsonb ->> 'sha256'), '^STALE_VERSION', 'a double tap cannot confirm twice');
-- the business never receives the confirmed transcript or the internal steps (Stage 3A-1): only its own case status
select tests.login(tests.client_a());
select tests.is((select count(*)::int from public.case_messages where case_id = :'c'), 0, 'the confirmed transcript message is not readable by the business (RLS, founder only)');
select public.client_get_case(:'c') as cg \gset
select tests.ok(position('still available' in :'cg') = 0 and position('Site Plan' in :'cg') = 0 and position('CONFIRMED_TRANSCRIPT' in :'cg') = 0,
  'the business case view contains none of the transcript text');
select tests.ok(not exists (select 1 from jsonb_array_elements(:'cg'::jsonb -> 'history') h where h ->> 'label' ilike '%transcript%'),
  'the business timeline shows no transcript step (drafted, edited, confirmed)');
select tests.ok(not exists (select 1 from public.client_list_cases() l where l.id = :'c' and (l.approved_message is not null or l.classification is not null)),
  'nothing of the analysis reaches the business before the founder approves a suggestion');
select tests.as_owner();
select tests.throws(format($q$insert into public.case_messages (case_id, business_id, kind, body, origin) values (%L, %L, 'PASTED_CONVERSATION', 'x', 'CONFIRMED_TRANSCRIPT')$q$, :'c', tests.biz_a()),
  'case_messages_transcript_origin', 'a transcript message without its confirmed version is impossible');

-- ================================================================ manifest v3 and analysis
select tests.login(tests.founder());
select public.founder_start_analysis(:'c') as an1 \gset
select tests.as_owner();
select evidence_manifest as m1 from public.analyses where id = :'an1' \gset
select tests.is((:'m1'::jsonb ->> 'manifest_version')::int, 3, 'a confirmed screenshot case is analysed from manifest v3');
select tests.is(jsonb_array_length(:'m1'::jsonb -> 'screenshots'), 0, 'screenshots are not model input');
select tests.ok((:'m1'::jsonb -> 'messages') = jsonb_build_array(jsonb_build_object('id', :'cf'::jsonb ->> 'message_id', 'kind', 'PASTED_CONVERSATION',
                 'created_at', (select created_at from public.case_messages where id = (:'cf'::jsonb ->> 'message_id')::uuid),
                 'body_sha256', encode(sha256(convert_to(:'rendered', 'UTF8')), 'hex'))), 'the only message is the confirmed transcript, with its hash');
select tests.is(:'m1'::jsonb -> 'provenance' ->> 'transcript_sha256', :'v3'::jsonb ->> 'sha256', 'provenance records the confirmed transcript hash');
select tests.is(jsonb_array_length(:'m1'::jsonb -> 'provenance' -> 'screenshots'), 2, 'provenance lists the screenshots and their hashes');

-- re-confirmation after an edit: only the NEW transcript message reaches the next analysis
update public.cases set workflow_state = 'SUBMITTED' where id = :'c';
update public.analyses set status = 'ERROR', error = 'test' where id = :'an1';
select tests.login(tests.founder());
select public.client_save_transcript_version(:'c', 4, pg_temp.transcript(), 'removed the unclear Ok') as v5 \gset
select public.client_confirm_transcript(:'c', 5, :'v5'::jsonb ->> 'sha256') as cf2 \gset
select public.founder_start_analysis(:'c') as an2 \gset
select tests.as_owner();
select tests.is((select count(*)::int from public.case_messages where case_id = :'c' and origin = 'CONFIRMED_TRANSCRIPT'), 2, 'both transcript messages are kept (evidence history)');
select tests.ok((select evidence_manifest -> 'messages' -> 0 ->> 'id' = :'cf2'::jsonb ->> 'message_id' and jsonb_array_length(evidence_manifest -> 'messages') = 1
                 from public.analyses where id = :'an2'), 'only the current head''s message is in the new manifest');

-- TEXT cases keep manifest v2
select tests.login(tests.client_a());
select public.client_create_case(gen_random_uuid(), 'TXT-1', 'Synthetic terrace', 'Referral', 'TEXT', 'Customer: is the terrace still available?') as tc \gset
select tests.as_owner();
update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = :'tc';
select tests.login(tests.founder());
select public.founder_start_analysis(:'tc') as tan \gset
select tests.as_owner();
select tests.is((select evidence_manifest ->> 'manifest_version' from public.analyses where id = :'tan'), '2', 'TEXT cases are unchanged: manifest v2');

-- ================================================================ screenshot viewing
select tests.login(tests.client_a());
select tests.throws(format('select public.client_authorize_screenshot_view(%L)', :'c'), '^NOT_FOUND', 'the business does not view the screenshots (review is the founder''s)');
select tests.login(tests.founder());
select public.client_authorize_screenshot_view(:'c') as sv \gset
select tests.is(jsonb_array_length(:'sv'::jsonb -> 'screenshots'), 2, 'the founder views the case''s screenshots for review');
select tests.is((:'sv'::jsonb ->> 'expires_in_seconds')::int, 300, 'fixed short expiry: 300 s');
select tests.as_owner();
select tests.ok(exists (select 1 from public.audit_log where action = 'SCREENSHOTS_VIEWED' and actor = tests.founder() and actor_role = 'FOUNDER' and case_id = :'c'), 'every view is audited');
insert into public.audit_log (actor, actor_role, action, case_id, business_id) select tests.founder(), 'FOUNDER', 'SCREENSHOTS_VIEWED', :'c', tests.biz_a() from generate_series(1, 30);
select tests.login(tests.founder());
select tests.throws(format('select public.client_authorize_screenshot_view(%L)', :'c'), '^RATE_LIMITED', 'viewing is rate-limited (30 per hour)');

-- ================================================================ privileges
select tests.as_owner();
select tests.ok(not has_function_privilege('authenticated', 'public.internal_claim_extraction_image(uuid, text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'public.internal_schedule_provider_request(text, text, text)', 'EXECUTE')
            and not has_function_privilege('anon', 'public.client_confirm_transcript(uuid, integer, text)', 'EXECUTE'),
  'internal functions are service-only; nothing is executable by anon');
rollback;
