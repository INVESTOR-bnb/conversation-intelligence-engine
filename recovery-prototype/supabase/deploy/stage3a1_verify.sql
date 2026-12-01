-- Stage 3A-1 check (read-only). Every row must read PASS.
select 'functions founder-only' as check_name,
  case when bool_and(position('is_founder()' in pg_get_functiondef(p.oid)) > 0 and position('is_member' in pg_get_functiondef(p.oid)) = 0) then 'PASS' else 'FAIL' end as status
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('client_transcript_state', 'client_save_transcript_version', 'client_confirm_transcript',
  'client_request_transcript_reorder', 'client_authorize_screenshot_view')
union all
select 'transcript read policies founder-only',
  case when count(*) = 2 and bool_and(position('is_member' in coalesce(qual, '')) = 0) then 'PASS' else 'FAIL' end
from pg_policies where schemaname = 'public' and tablename in ('case_transcripts', 'case_transcript_heads')
union all
select 'HOSTED-P1-P4-001 job and transcript kept',
  case when exists (select 1 from public.screenshot_extraction_jobs j join public.cases c on c.id = j.case_id where c.reference = 'HOSTED-P1-P4-001')
       then 'PASS' else 'INFO: case not on this database' end
union all
select 'business timeline hides transcript steps',
  case when position('TRANSCRIPT_CONFIRMED' in pg_get_functiondef('public.client_get_case(uuid)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all
select 'spending off', case when (select not enabled from private.ai_spend_config where id) and (select not enabled from private.extraction_spend_config where id = 1) then 'PASS' else 'FAIL' end;
