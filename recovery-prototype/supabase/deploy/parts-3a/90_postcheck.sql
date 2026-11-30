-- ===================================================================
-- POST-INSTALL SELF-CHECK — still inside the transaction; any problem rolls everything back.
-- Proves: every Stage 3A object exists with RLS; screenshot extraction is OFF with a USD 0 allowance; no processor
-- is approved for real data; every existing business is UNCLASSIFIED (the founder classifies the synthetic ones);
-- existing messages are BUSINESS-origin; the provider limit is the verified 3 per 60 s; the analysis start refuses
-- unconfirmed screenshot cases and unapproved processing; internal functions are service-only; and no existing
-- record was added or removed.
-- ===================================================================
do $postcheck$
declare
  v_problems text[] := '{}';
  v_after text;
begin
  if to_regclass('public.case_transcripts') is null or to_regclass('public.case_transcript_heads') is null
     or to_regclass('public.screenshot_extraction_jobs') is null or to_regclass('public.screenshot_extraction_images') is null
     or to_regclass('private.screenshot_extraction_raw') is null or to_regclass('private.provider_capacity') is null
     or to_regclass('private.provider_request_log') is null or to_regclass('private.processor_approvals') is null
     or to_regclass('private.extraction_spend_config') is null then
    v_problems := array_append(v_problems, 'a Stage 3A table is missing');
  end if;
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where (n.nspname, c.relname) in (('public', 'case_transcripts'), ('public', 'case_transcript_heads'), ('public', 'screenshot_extraction_jobs'),
                    ('public', 'screenshot_extraction_images'), ('private', 'screenshot_extraction_raw'), ('private', 'provider_capacity'),
                    ('private', 'provider_request_log'), ('private', 'processor_approvals'), ('private', 'extraction_spend_config'))
               and not c.relrowsecurity) then
    v_problems := array_append(v_problems, 'row security is not enabled on every Stage 3A table');
  end if;
  if (select enabled or monthly_allowance_usd <> 0 from private.extraction_spend_config where id = 1) then
    v_problems := array_append(v_problems, 'screenshot extraction must start switched OFF with a USD 0 allowance');
  end if;
  if exists (select 1 from private.processor_approvals where real_data_approved) or (select count(*) from private.processor_approvals) <> 2 then
    v_problems := array_append(v_problems, 'no processor may be approved for real data');
  end if;
  if exists (select 1 from public.businesses where data_class <> 'UNCLASSIFIED') then
    v_problems := array_append(v_problems, 'existing businesses must start UNCLASSIFIED');
  end if;
  if exists (select 1 from public.case_messages where origin <> 'BUSINESS' or transcript_id is not null) then
    v_problems := array_append(v_problems, 'existing messages must stay BUSINESS-origin');
  end if;
  if (select rpm <> 3 or window_seconds <> 60 or holder_id is not null from private.provider_capacity where provider = 'kimi') then
    v_problems := array_append(v_problems, 'the provider limit must be the verified 3 starts per 60 s, with no holder');
  end if;
  if position('TRANSCRIPT_NOT_CONFIRMED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) = 0
     or position('PROCESSOR_NOT_APPROVED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) = 0 then
    v_problems := array_append(v_problems, 'founder_start_analysis lacks a Stage 3A refusal');
  end if;
  if has_function_privilege('authenticated', 'public.internal_claim_extraction_image(uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.internal_schedule_provider_request(text, text, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.client_confirm_transcript(uuid, integer, text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.internal_acquire_provider_owner(text, text, text, integer)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.client_confirm_transcript(uuid, integer, text)', 'EXECUTE') then
    v_problems := array_append(v_problems, 'function privileges are not the reviewed ones');
  end if;
  select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text,
      ';' order by t.table_schema, t.table_name)
    into v_after
  from information_schema.tables t
  where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'
    and (t.table_schema, t.table_name) not in (('public', 'case_transcripts'), ('public', 'case_transcript_heads'), ('public', 'screenshot_extraction_jobs'),
         ('public', 'screenshot_extraction_images'), ('private', 'screenshot_extraction_raw'), ('private', 'provider_capacity'),
         ('private', 'provider_request_log'), ('private', 'processor_approvals'), ('private', 'extraction_spend_config'));
  if v_after is distinct from current_setting('rre.counts_before', true) then
    v_problems := array_append(v_problems, 'an existing record was added or removed');
  end if;
  if cardinality(v_problems) > 0 then
    raise exception 'DEPLOYMENT ROLLED BACK (nothing changed): %', array_to_string(v_problems, '; ');
  end if;
end
$postcheck$;
