-- Job budget gate (architect requirement for the first hosted extraction test, P1-P4 only): the aggregate worst
-- case of the MEASURED token estimates must fit the remaining approved budget BEFORE any paid request. If it does not,
-- the job is stopped and nothing is ever sent. Synthetic data only.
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
-- a submitted screenshot case of client A with FOUR stored screenshots (P1-P4 shaped)
create function pg_temp.four_case(p_ref text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform tests.login(tests.client_a());
  v := public.client_create_case(gen_random_uuid(), p_ref, 'Synthetic terrace', 'Referral', 'SCREENSHOTS');
  perform public.client_set_screenshot_owner_role(v, 'SELLER');
  perform tests.as_owner();
  insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
  select v, tests.biz_a(), p, format('%s/%s/%s-%s.png', tests.biz_a(), v, p, repeat(p::text, 64)), 'image/png', 1000, repeat(p::text, 64), tests.client_a()
  from unnest(array[1, 2, 3, 4]) p;
  update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = v;
  return v;
end $$;
create function pg_temp.job(p_case uuid) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform tests.login(tests.founder());
  v := (public.founder_request_extraction(p_case, gen_random_uuid()) ->> 'job_id')::uuid;
  perform tests.as_owner();
  return v;
end $$;
-- the approved first-test budget: the remaining screenshot allowance USD 0.248023 (stored as USD 0.2480: 4 decimals)
update private.extraction_spend_config set enabled = true, monthly_allowance_usd = 0.248023, per_business_daily_usd = 0.248023 where id = 1;

-- the request itself no longer needs the absolute ceiling (4 x 0.066996 = 0.267984 > 0.248023 would refuse it)
select pg_temp.job(pg_temp.four_case('GATE-1')) as j1 \gset
select tests.ok(:'j1' is not null, 'P1-P4 can be requested with USD 0.248023 (the binding check comes on measured estimates)');
select tests.is(pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'j1', 'inv-gate-0001')) ->> 'refused', 'BUDGET_NOT_CHECKED',
  'no image can be claimed — so no paid request sent — before the budget gate');
select tests.is(jsonb_array_length(pg_temp.svc(format('select public.internal_job_estimate_targets(%L)', :'j1')) -> 'images'), 4, 'the step measures all four estimates first');
select tests.is(pg_temp.svc(format('select public.internal_check_job_budget(%L)', :'j1')) ->> 'code', 'ESTIMATES_MISSING', 'the gate refuses to decide without every estimate');

-- measured 4095 each (the fixtures' estimate): 4 x 0.060051 = 0.240204 fits 0.248023
select tests.budget_checked(:'j1') as g1 \gset
select tests.ok((:'g1'::jsonb ->> 'ok')::boolean and (:'g1'::jsonb ->> 'worst_case_usd')::numeric = 0.240204 and (:'g1'::jsonb ->> 'available_usd')::numeric = 0.2480,
  'P1-P4 at estimate 4095: aggregate worst case USD 0.240204 within the available USD 0.2480 — paid requests may start');
select tests.is((select monthly_allowance_usd from private.extraction_spend_config where id = 1), 0.2480::numeric(10, 4),
  'the allowance is stored with 4 decimals: USD 0.248023 becomes USD 0.2480 (below the remaining budget: conservative)');
select tests.is((pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'j1', 'inv-gate-0002')) ->> 'preflight_estimate')::int, 4095,
  'after the gate the first image is claimed with its measured estimate (no second estimate needed)');
select tests.throws($$select pg_temp.svc(format('select public.internal_record_preflight_estimate(%L, 9000)', (select id from public.screenshot_extraction_images where job_id = $$ || quote_literal(:'j1') || $$ and position = 2)))$$,
  'INVALID_STATE', 'estimates cannot be changed after the gate');
select tests.is(pg_temp.svc(format('select public.internal_check_job_budget(%L)', :'j1')) ->> 'replayed', 'true', 'the gate is idempotent');
update public.screenshot_extraction_jobs set status = 'STOPPED' where id = :'j1';

-- measured estimates that do not fit: the job stops BEFORE any paid request
select pg_temp.job(pg_temp.four_case('GATE-2')) as j2 \gset
select pg_temp.svc(format('select public.internal_record_preflight_estimate(%L, %s)', id, case when position >= 3 then 6000 else 4095 end))
  from public.screenshot_extraction_images where job_id = :'j2';
select pg_temp.svc(format('select public.internal_check_job_budget(%L)', :'j2')) as g2 \gset
select tests.ok(:'g2'::jsonb ->> 'code' = 'JOB_BUDGET_INSUFFICIENT' and (:'g2'::jsonb ->> 'worst_case_usd')::numeric = 0.252774,
  'two estimates of 6000 tokens: aggregate worst case USD 0.252774 above USD 0.2480 → refused before any paid request');
select tests.is((select status from public.screenshot_extraction_jobs where id = :'j2'), 'STOPPED', 'the job is stopped');
select tests.ok((select stop_reason like 'JOB_BUDGET_INSUFFICIENT%nothing was sent%' from public.screenshot_extraction_jobs where id = :'j2'), 'the stop reason says nothing was sent');
select tests.is(pg_temp.svc(format('select public.internal_claim_extraction_image(%L, %L)', :'j2', 'inv-gate-0003')) ->> 'status', 'STOPPED', 'no image can be claimed afterwards');
select tests.is((select count(*)::int from public.screenshot_extraction_images where job_id = :'j2' and (dispatched_at is not null or reserved_usd > 0 or cost_usd is not null)), 0,
  'nothing reserved, dispatched or charged');
select tests.is((select count(*)::int from public.audit_log where action = 'EXTRACTION_BUDGET_REFUSED' and details ->> 'job_id' = :'j2'), 1, 'the refusal is audited');

-- an estimate above the accepted maximum stops the job too
select pg_temp.job(pg_temp.four_case('GATE-3')) as j3 \gset
select tests.is(tests.budget_checked(:'j3', 7000) ->> 'code', 'ESTIMATE_TOO_LARGE', 'an estimate above max_estimate_tokens (6200) stops the job before any paid request');

-- the per-business daily limit binds as well
update private.extraction_spend_config set per_business_daily_usd = 0.20 where id = 1;
select pg_temp.job(pg_temp.four_case('GATE-4')) as j4 \gset
select tests.is(tests.budget_checked(:'j4') ->> 'code', 'JOB_BUDGET_INSUFFICIENT', 'the business''s daily limit (USD 0.20) is checked with the same aggregate');
update private.extraction_spend_config set per_business_daily_usd = 0.248023 where id = 1;

-- an image whose file check failed is recorded as 0: it will not be sent and costs nothing
select pg_temp.job(pg_temp.four_case('GATE-5')) as j5 \gset
select pg_temp.svc(format('select public.internal_record_preflight_estimate(%L, %s)', id, case when position = 3 then 0 else 4095 end))
  from public.screenshot_extraction_images where job_id = :'j5';
select tests.is((pg_temp.svc(format('select public.internal_check_job_budget(%L)', :'j5')) ->> 'worst_case_usd')::numeric, 0.180153,
  'three images to send: 3 x 0.060051 (the unreadable one counts 0)');

-- only the service runs the gate
select tests.login(tests.founder());
select tests.throws(format('select public.internal_check_job_budget(%L)', :'j5'), 'permission denied', 'the founder cannot call the gate');
select tests.throws(format('select public.internal_record_preflight_estimate(gen_random_uuid(), 1)'), 'permission denied', '... or record estimates');
select tests.as_owner();
rollback;
