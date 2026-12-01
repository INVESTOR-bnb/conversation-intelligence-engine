-- Stage 3A hardening (architect review): A evidence freshness, B/C bounded execution with retry-safe releases,
-- D 30-day raw-answer retention. Synthetic data only.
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
create function pg_temp.svc_throws(p_sql text, p_pattern text, p_desc text) returns void language plpgsql as $$
begin
  perform tests.as_service();
  perform tests.throws(p_sql, p_pattern, p_desc);
  perform tests.as_owner();
end $$;
create function pg_temp.shot_case(p_ref text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform tests.login(tests.client_a());
  v := public.client_create_case(gen_random_uuid(), p_ref, 'Synthetic terrace', 'Referral', 'SCREENSHOTS');
  perform public.client_set_screenshot_owner_role(v, 'SELLER');
  perform tests.as_owner();
  insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
  values (v, tests.biz_a(), 1, format('%s/%s/1-%s.png', tests.biz_a(), v, repeat('c', 64)), 'image/png', 1000, repeat('c', 64), tests.client_a());
  update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = v;
  return v;
end $$;
update private.extraction_spend_config set enabled = true, monthly_allowance_usd = 5, per_business_daily_usd = 5 where id = 1;

-- ================================================================ B/C: releases never consume the paid retry
select pg_temp.shot_case('HARD-1') as c \gset
select tests.login(tests.founder());
select (public.founder_request_extraction(:'c', gen_random_uuid()) ->> 'job_id') as job \gset
select tests.budget_checked(:'job');
select tests.as_owner();
select (pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-h-000001')) ->> 'image_id') as img \gset
select pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 4095)', :'img', 'inv-h-000001'));
select tests.is((pg_temp.svc(format('select public.internal_release_extraction_image(%L, %L, %L)', :'img', 'inv-h-000001', 'SLOT_UNAVAILABLE')) ->> 'released')::boolean, true,
  'a scheduling refusal before dispatch gives the image back');
select tests.is((select state || ':' || attempt || ':' || reserved_usd::float8 || ':' || held_usd::float8 || ':' || release_count from public.screenshot_extraction_images where id = :'img'),
  'PENDING:1:0:0:1', 'back to PENDING on the SAME attempt (retry not used), nothing reserved or held, release counted');
select tests.is((select count(*)::int from public.screenshot_extraction_images where job_id = :'job'), 1, 'no new attempt row was created');
select pg_temp.svc_throws(format($q$select public.internal_release_extraction_image(%L, %L, 'x y')$q$, :'img', 'inv-h-000001'), 'CLAIM_NOT_HELD|VALIDATION',
  'a released image cannot be released again by the old invocation');

-- an undispatched claim that expires (runtime killed before sending) also goes back to PENDING without a hold
select pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-h-000002'));
select pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 4095)', :'img', 'inv-h-000002'));
update public.screenshot_extraction_images set claimed_at = now() - interval '10 minutes' where id = :'img';
select tests.is((pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-h-000003')) ->> 'image_id'), :'img',
  'expired undispatched claim: the image is claimable again (nothing was sent, nothing held)');
select tests.is((select state || ':' || attempt || ':' || held_usd::float8 || ':' || release_count from public.screenshot_extraction_images where id = :'img'), 'CLAIMED:1:0:2',
  'same attempt, no hold, release counted');

-- the release cap: an image can never be claimed forever (6 releases → FAILED, nothing sent, nothing held)
update public.screenshot_extraction_images set release_count = 5 where id = :'img';
select tests.is((pg_temp.svc(format('select public.internal_release_extraction_image(%L, %L, %L)', :'img', 'inv-h-000003', 'DEADLINE_BEFORE_DISPATCH')) ->> 'exhausted')::boolean, true,
  'the 6th release exhausts the image');
select tests.is((select state || ':' || error_code || ':' || held_usd::float8 from public.screenshot_extraction_images where id = :'img'), 'FAILED:SCHEDULING_EXHAUSTED:0',
  'exhausted: FAILED with nothing held; only the founder''s single paid retry remains');
select tests.ok(exists (select 1 from public.audit_log where action = 'EXTRACTION_IMAGE_RELEASED' and case_id = :'c'), 'every release is audited');
select tests.login(tests.founder());
select public.founder_retry_extraction_image(:'img');
select tests.as_owner();
select tests.is((select count(*)::int from public.screenshot_extraction_images where job_id = :'job' and attempt = 2), 1, 'the founder retry is still available (attempt 2)');

-- a dispatched claim that expires is INTERRUPTED and HELD (never re-sent automatically)
select (pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-h-000004')) ->> 'image_id') as img2 \gset
select pg_temp.svc(format('select public.internal_reserve_extraction_image(%L, %L, 4095)', :'img2', 'inv-h-000004'));
select pg_temp.svc(format('select public.internal_mark_extraction_dispatched(%L, %L)', :'img2', 'inv-h-000004'));
update public.screenshot_extraction_images set claimed_at = now() - interval '10 minutes' where id = :'img2';
select tests.is((pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-h-000005')) ->> 'done')::boolean, true,
  'expired dispatched claim: not claimable again');
select tests.is((select state || ':' || held_usd from public.screenshot_extraction_images where id = :'img2'), 'INTERRUPTED:0.060051', 'INTERRUPTED with the worst case held');
select pg_temp.svc_throws(format($q$select public.internal_mark_extraction_dispatched(%L, %L)$q$, :'img2', 'inv-h-000004'), 'CLAIM_NOT_HELD',
  'the dead invocation cannot dispatch again');

-- ================================================================ A: evidence freshness
select pg_temp.shot_case('HARD-2') as c2 \gset
insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256)
select :'c2', tests.biz_a(), 1, 'DRAFT', t, encode(sha256(convert_to(t::text, 'UTF8')), 'hex')
from (select '{"schema":"rre-transcript/1","messages":[{"seq":1,"speaker":"PROSPECT","kind":"TEXT","text":"Is it available?","flags":[]}]}'::jsonb t) x;
select tests.login(tests.client_a());
select public.client_confirm_transcript(:'c2', 1, (select sha256 from public.case_transcripts where case_id = :'c2' and version = 1));
select tests.login(tests.founder());
select public.founder_start_analysis(:'c2') as an \gset
select tests.as_owner();
select tests.is(pg_temp.svc(format('select public.internal_analysis_evidence_current(%L)', :'an')) ->> 'current', 'true', 'fresh: current');
select tests.throws(format('select public.internal_analysis_evidence_current(%L)', :'an'), 'service role required', 'the freshness check is service-only');
-- the business re-confirms while the analysis runs (state check bypassed as a privileged actor could)
update public.cases set workflow_state = 'SUBMITTED' where id = :'c2';
insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256)
select :'c2', tests.biz_a(), 3, 'DRAFT', t, encode(sha256(convert_to(t::text, 'UTF8')), 'hex')
from (select '{"schema":"rre-transcript/1","messages":[{"seq":1,"speaker":"PROSPECT","kind":"TEXT","text":"Is it still available?","flags":[]}]}'::jsonb t) x;
select tests.login(tests.client_a());
select public.client_confirm_transcript(:'c2', 3, (select sha256 from public.case_transcripts where case_id = :'c2' and version = 3));
select tests.as_owner();
update public.cases set workflow_state = 'ANALYZING' where id = :'c2';
select tests.is(pg_temp.svc(format('select public.internal_analysis_evidence_current(%L)', :'an')) ->> 'reason', 'EVIDENCE_VERSION_CHANGED', 'stale after a re-confirmation');
-- even if the version were forced back, the head no longer matches the snapshot
update public.cases set evidence_version = (select evidence_version from public.analyses where id = :'an') where id = :'c2';
select tests.is(pg_temp.svc(format('select public.internal_analysis_evidence_current(%L)', :'an')) ->> 'reason', 'TRANSCRIPT_HEAD_CHANGED', 'head check catches a changed head');

-- ================================================================ D: 30-day raw-answer retention
-- a completed image with a raw answer for case c2's sibling case (confirmed long ago) and for c (never confirmed)
select (pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'job', 'inv-h-000006')) ->> 'done') as dummy \gset
insert into private.screenshot_extraction_raw (image_id, raw_answer, raw_sha256)
values (:'img2', '{"messages":[]}', encode(sha256(convert_to('{"messages":[]}', 'UTF8')), 'hex'));
update public.screenshot_extraction_images set answer_sha256 = encode(sha256(convert_to('{"messages":[]}', 'UTF8')), 'hex') where id = :'img2';
select tests.is(private.purge_expired_raw_answers(true) ->> 'eligible', '0', 'case not confirmed: its raw answers are kept');
-- confirm case c, then age the confirmation
insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256)
select :'c', tests.biz_a(), 1, 'DRAFT', t, encode(sha256(convert_to(t::text, 'UTF8')), 'hex')
from (select '{"schema":"rre-transcript/1","messages":[{"seq":1,"speaker":"PROSPECT","kind":"TEXT","text":"Hello","flags":[]}]}'::jsonb t) x;
select tests.login(tests.client_a());
select public.client_confirm_transcript(:'c', 1, (select sha256 from public.case_transcripts where case_id = :'c' and version = 1));
select tests.as_owner();
select tests.is(private.purge_expired_raw_answers(true) ->> 'eligible', '0', 'confirmed today: kept for 30 days');
update public.case_transcript_heads set confirmed_at = now() - interval '31 days' where case_id = :'c';
select count(*) as tr_before from public.case_transcripts where case_id = :'c' \gset
select tests.is(private.purge_expired_raw_answers(true), '{"dry_run": true, "eligible": 1, "deleted": 0}'::jsonb, 'dry run reports and deletes nothing');
select tests.is((select count(*)::int from private.screenshot_extraction_raw where image_id = :'img2'), 1, '... still there after the dry run');
select tests.throws($$select private.purge_expired_raw_answers(false, interval '7 days')$$, 'VALIDATION', 'a shorter period than the approved 30 days is refused');
select tests.is(private.purge_expired_raw_answers(false) ->> 'deleted', '1', 'purge deletes the expired raw answer');
select tests.is((select count(*)::int from private.screenshot_extraction_raw where image_id = :'img2'), 0, 'the raw text is gone');
select tests.ok((select answer_sha256 is not null and held_usd = 0.060051 and request_id is null from public.screenshot_extraction_images where id = :'img2'),
  'the image row (spending, provenance hash) is kept');
select tests.is((select count(*) from public.case_transcripts where case_id = :'c'), :'tr_before'::bigint, 'every transcript version is kept');
select tests.ok(exists (select 1 from public.case_transcript_heads where case_id = :'c') and exists (select 1 from public.case_messages where case_id = :'c' and origin = 'CONFIRMED_TRANSCRIPT'),
  'the head and the confirmed transcript message are kept');
select tests.ok(exists (select 1 from public.audit_log where action = 'RAW_ANSWERS_PURGED'), 'the purge is audited');
select tests.login(tests.client_a());
select tests.throws('select public.founder_purge_expired_raw_answers(false)', '^FORBIDDEN', 'a business cannot run the purge');
select tests.login(tests.founder());
select tests.is(public.founder_purge_expired_raw_answers() ->> 'dry_run', 'true', 'the founder RPC defaults to a dry run');
rollback;
