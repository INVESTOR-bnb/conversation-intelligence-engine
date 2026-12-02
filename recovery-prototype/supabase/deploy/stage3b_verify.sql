-- Stage 3B check (read-only). Every row must read PASS.
select '2A contract kept and wrapped' as check_name,
  case when to_regprocedure('private.analysis_output_problems_2a(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)') is not null
        and position('bdi_output_problems' in pg_get_functiondef('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end as status
union all
select 'transcript attribution function', case when to_regprocedure('private.ac_transcript_speakers(uuid, text)') is not null then 'PASS' else 'FAIL' end
union all
select 'future header corrected', case when position('confirmed by the founder' in pg_get_functiondef('private.render_transcript(jsonb, integer, integer, timestamptz)'::regprocedure)) > 0 then 'PASS' else 'FAIL' end
union all
select 'no API role can call the contract',
  case when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('analysis_output_problems', 'analysis_output_problems_2a', 'bdi_output_problems', 'ac_transcript_speakers')
         and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or has_function_privilege('service_role', p.oid, 'EXECUTE'))) then 'PASS' else 'FAIL' end
union all
select 'spending off', case when (select not enabled from private.ai_spend_config where id) and (select not enabled from private.extraction_spend_config where id = 1) then 'PASS' else 'FAIL' end;
