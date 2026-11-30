-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3A VERIFICATION (read-only)
-- One SELECT statement: changes nothing, safe to run any number of times.
-- Run after stage3a_deploy.sql. Expected: PASS (10 pass, 0 fail).
-- ===================================================================
with
checks(ord, check_name, status, detail) as (
  select 1, 'Stage 3A tables present with row security',
    case when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where (n.nspname, c.relname) in (('public', 'case_transcripts'), ('public', 'case_transcript_heads'), ('public', 'screenshot_extraction_jobs'),
                      ('public', 'screenshot_extraction_images'), ('private', 'screenshot_extraction_raw'), ('private', 'provider_capacity'),
                      ('private', 'provider_request_log'), ('private', 'processor_approvals'), ('private', 'extraction_spend_config'))
                 and c.relrowsecurity) = 9 then 'PASS' else 'FAIL' end, '9 tables'
  union all
  select 2, 'Screenshot extraction OFF by default (monthly allowance as set by the founder)',
    case when (select not enabled from private.extraction_spend_config where id = 1) then 'PASS' else 'WARN_ENABLED' end,
    (select format('enabled=%s allowance=%s daily/business=%s', enabled, monthly_allowance_usd, per_business_daily_usd) from private.extraction_spend_config where id = 1)
  union all
  select 3, 'No processor approved for real customer data',
    case when not exists (select 1 from private.processor_approvals where real_data_approved) then 'PASS' else 'FAIL' end,
    (select string_agg(provider || '/' || purpose || '=' || real_data_approved, ', ' order by purpose) from private.processor_approvals)
  union all
  select 4, 'No REAL business can be processed (data classes)',
    case when not exists (select 1 from public.businesses where data_class = 'REAL') or not exists (select 1 from private.processor_approvals where real_data_approved)
         then 'PASS' else 'FAIL' end,
    (select string_agg(data_class || ':' || n, ', ') from (select data_class, count(*) n from public.businesses group by data_class) x)
  union all
  select 5, 'Provider limit: 3 request starts per rolling 60 s, shared by analysis and extraction',
    case when (select rpm = 3 and window_seconds = 60 from private.provider_capacity where provider = 'kimi') then 'PASS' else 'FAIL' end,
    (select format('rpm=%s window=%ss gap=%sms holder=%s', rpm, window_seconds, min_gap_ms, coalesce(holder_kind, 'none')) from private.provider_capacity where provider = 'kimi')
  union all
  select 6, 'Analysis refuses unconfirmed screenshot cases and unapproved processing',
    case when position('TRANSCRIPT_NOT_CONFIRMED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) > 0
          and position('PROCESSOR_NOT_APPROVED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) > 0
         then 'PASS' else 'FAIL' end, 'founder_start_analysis'
  union all
  select 7, 'Transcript versions immutable (update/delete refused)',
    case when exists (select 1 from pg_trigger where tgrelid = 'public.case_transcripts'::regclass and tgname = 'case_transcripts_immutable') then 'PASS' else 'FAIL' end,
    'trigger case_transcripts_immutable'
  union all
  select 8, 'Internal functions are service-only; nothing executable by anon',
    case when not has_function_privilege('authenticated', 'public.internal_claim_extraction_image(uuid, text)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.internal_schedule_provider_request(text, text, text)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.client_confirm_transcript(uuid, integer, text)', 'EXECUTE')
          and has_function_privilege('service_role', 'public.internal_acquire_provider_owner(text, text, text, integer)', 'EXECUTE')
         then 'PASS' else 'FAIL' end, 'grants'
  union all
  select 9, 'Raw model answers unreachable through the API',
    case when not has_table_privilege('authenticated', 'private.screenshot_extraction_raw', 'SELECT') and not has_table_privilege('service_role', 'private.screenshot_extraction_raw', 'SELECT')
         then 'PASS' else 'FAIL' end, 'private.screenshot_extraction_raw'
  union all
  select 10, 'Stage 3A deployment recorded in the audit log',
    case when (xpath('/row/c/text()', query_to_xml($q$select count(*) as c from public.audit_log where action = 'SCHEMA_DEPLOYED' and details->>'stage' = '3A'$q$, false, true, '')))[1]::text::int >= 1
         then 'PASS' else 'FAIL' end, 'action SCHEMA_DEPLOYED, stage 3A'
)
select 0 as ord, 'OVERALL' as check_name,
  case when exists (select 1 from checks where status = 'FAIL') then 'FAIL' else 'PASS' end as status,
  (select count(*) filter (where status <> 'FAIL') || ' pass, ' || count(*) filter (where status = 'FAIL') || ' fail' from checks) as detail
union all
select * from checks
order by ord;
