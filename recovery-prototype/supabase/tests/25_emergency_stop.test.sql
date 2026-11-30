-- Emergency stop (supabase/admin/emergency_stop.sql): verified to switch off every paid path without the GitHub
-- workflow or any API token. Synthetic data only.
begin;
select tests.as_owner();
select tests.seed();
update private.ai_spend_config set enabled = true, budget_usd = 20, stop_at_usd = 18 where id;
insert into private.ai_model_prices (model, input_usd_per_mtok, output_usd_per_mtok, max_output_tokens, active, note)
values ('test-cheap', 1, 5, 1000, true, 'synthetic'), ('test-dear', 10, 50, 2000, true, 'synthetic') on conflict (model) do update set active = true;
update private.extraction_spend_config set enabled = true, monthly_allowance_usd = 5, per_business_daily_usd = 5 where id = 1;

-- a pending analysis (TEXT case) and a running screenshot extraction job, both started BEFORE the stop
insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
values (tests.biz_a(), 'STOP-1', 'Synthetic', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1) returning id as tc \gset
insert into public.case_messages (case_id, business_id, kind, body) values (:'tc', tests.biz_a(), 'PASTED_CONVERSATION', 'Prospect: synthetic question');
select tests.login(tests.founder());
select public.founder_start_analysis(:'tc') as an \gset
select tests.login(tests.client_a());
select public.client_create_case(gen_random_uuid(), 'STOP-2', 'Synthetic terrace', 'Referral', 'SCREENSHOTS') as sc \gset
select public.client_set_screenshot_owner_role(:'sc', 'SELLER');
select tests.as_owner();
insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
values (:'sc', tests.biz_a(), 1, format('%s/%s/1-%s.png', tests.biz_a(), :'sc', repeat('d', 64)), 'image/png', 1000, repeat('d', 64), tests.client_a());
update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = :'sc';
select tests.login(tests.founder());
select (public.founder_request_extraction(:'sc', gen_random_uuid()) ->> 'job_id') as job \gset
select tests.as_owner();

\ir ../admin/emergency_stop.sql

select tests.ok(not (select enabled from private.ai_spend_config where id) and not (select enabled from private.extraction_spend_config where id = 1),
  'both paid paths are switched off');
select tests.is((select count(*)::int from public.audit_log where action = 'EMERGENCY_STOP'), 1, 'the stop is in the audit trail');
select tests.as_service();
select tests.throws(format('select public.internal_reserve_ai_spend(%L, %L, %L)', :'an', 'test-cheap', 'test-dear'), '^SPENDING_DISABLED',
  'an analysis started before the stop cannot reserve, so it never calls the provider');
select tests.is(public.internal_claim_extraction_image(:'job', 'inv-stop-000001') ->> 'refused', 'EXTRACTION_DISABLED',
  'a running extraction job stops at its next image (nothing claimed, nothing sent)');
select tests.login(tests.founder());
select tests.throws(format('select public.founder_request_extraction(%L, %L)', :'sc', gen_random_uuid()), '^EXTRACTION_DISABLED', 'no new extraction can start');
select tests.as_owner();
\ir ../admin/emergency_stop.sql
select tests.is((select count(*)::int from public.audit_log where action = 'EMERGENCY_STOP'), 2, 'running it again is harmless');
rollback;
