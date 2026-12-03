-- Stage 3D check (read-only). Every row of the first result must read PASS (10 rows); the second result is a count.
select 'contract rre-analysis/4 on top of the earlier rules' as check_name,
  case when position('cd_output_problems' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) > 0
        and position('analysis_output_problems_2a' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) > 0
        and position('bdi_output_problems' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end as status
union all
select 'founder approves message and timing', case when to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type, date, time, text)') is not null
  and to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type)') is null then 'PASS' else 'FAIL' end
union all
select 'business sees approved timing only', case when position('send_time_zone text' in pg_get_function_result('public.client_list_cases()'::regprocedure)) > 0
  and not has_function_privilege('anon', 'public.client_list_cases()', 'EXECUTE') then 'PASS' else 'FAIL' end
union all
select 'reply before the scheduled time', case when position('CLIENT_ACTION_REQUIRED' in pg_get_functiondef('public.client_add_response(uuid, text)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all
select 'stale recommendation refused', case when position('STALE_RECOMMENDATION' in pg_get_functiondef('public.client_record_sent(uuid, text)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all
select 'business time zones valid', case when not exists (select 1 from public.businesses where not private.valid_time_zone(time_zone)) then 'PASS' else 'FAIL' end
union all
select 'contract internals not callable by API roles', case when not has_function_privilege('authenticated', 'private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)', 'EXECUTE') then 'PASS' else 'FAIL' end
union all
select 'commercial authority and timing rules active (3D-2)', case
  when private.cd_timing_quote_problems('back on Friday', '2026-12-11', '2026-12-07') = '{}'::text[]
   and cardinality(private.cd_timing_quote_problems('back on Friday', '2026-12-11', null)) = 1
   and jsonb_array_length(private.cd_term_hits('we can knock 10% off and waive the deposit')) = 3
   and position('cd_commercial_problems' in pg_get_functiondef('private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all
select 'earlier WAITs without a time are held from the business (3D-2)', case
  when position('cd_held' in pg_get_functiondef('public.client_list_cases()'::regprocedure)) > 0
   and position('cd_held' in pg_get_functiondef('public.client_record_sent(uuid, text)'::regprocedure)) > 0
   and has_function_privilege('authenticated', 'public.founder_held_recommendations()', 'EXECUTE')
   and not has_function_privilege('anon', 'public.founder_held_recommendations()', 'EXECUTE') then 'PASS' else 'FAIL' end
union all
select 'spending off', case when (select not enabled from private.ai_spend_config where id) and (select not enabled from private.extraction_spend_config where id = 1) then 'PASS' else 'FAIL' end;
-- Information (not a check): earlier WAIT recommendations held until the founder re-approves them with a time.
select count(*) as held_earlier_wait_recommendations from public.cases c where c.workflow_state = 'CLIENT_ACTION_REQUIRED' and private.cd_held(c.id);
