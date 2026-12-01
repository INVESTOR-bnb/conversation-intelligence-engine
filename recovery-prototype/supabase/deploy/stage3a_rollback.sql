-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3A ROLLBACK (single transaction)
-- Switches screenshot extraction OFF and withdraws the extraction, viewing and transcript-editing functions from
-- every API role. It KEEPS, by design (architect requirement): every transcript version and head, every transcript
-- message, every analysis and its manifest, every job, image checkpoint, raw answer and ledger amount, the privacy
-- gate (data classes, processor approvals), and the analysis refusals TRANSCRIPT_NOT_CONFIRMED and
-- PROCESSOR_NOT_APPROVED — so unconfirmed screenshots can never be analysed after a rollback either.
-- The provider lease/scheduler functions stay available (the Stage 3A analyze-case code needs them; redeploy
-- analyze-case v37 first if the analysis itself must be rolled back — v37 refuses manifest v3 safely).
-- Refuses, changing nothing, if Stage 3A is not applied or is already rolled back. The self-check proves no record
-- was added or removed (except one audit-log entry).
-- ===================================================================

begin;

do $preflight$
begin
  if to_regclass('public.case_transcripts') is null then
    raise exception 'ROLLBACK REFUSED (nothing changed): Stage 3A is not applied.';
  end if;
  if not has_function_privilege('authenticated', 'public.founder_request_extraction(uuid, uuid)', 'EXECUTE') then
    raise exception 'ROLLBACK REFUSED (nothing changed): Stage 3A is already rolled back.';
  end if;
  perform set_config('rre.counts_before', (
    select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text,
      ';' order by t.table_schema, t.table_name)
    from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'
      and (t.table_schema, t.table_name) <> ('public', 'audit_log')), true);
end
$preflight$;

update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1;

revoke execute on function
  public.founder_request_extraction(uuid, uuid), public.founder_retry_extraction_image(uuid),
  public.client_authorize_screenshot_view(uuid), public.client_save_transcript_version(uuid, integer, jsonb, text),
  public.client_confirm_transcript(uuid, integer, text), public.client_set_screenshot_owner_role(uuid, text),
  public.client_request_transcript_reorder(uuid, integer[], integer)
  from authenticated;
revoke execute on function
  public.internal_claim_extraction_image(uuid, text), public.internal_reserve_extraction_image(uuid, text, integer),
  public.internal_record_extraction_image(uuid, text, boolean, boolean, text, integer, integer, integer, text, text),
  public.internal_extraction_results(uuid), public.internal_save_extraction_transcript(uuid, jsonb),
  public.internal_save_reordered_transcript(uuid, uuid, integer[], integer, jsonb, uuid),
  public.internal_job_estimate_targets(uuid), public.internal_record_preflight_estimate(uuid, integer), public.internal_check_job_budget(uuid)
  from service_role;

do $postcheck$
declare
  v_problems text[] := '{}';
  v_after text;
begin
  select string_agg(t.table_schema || '.' || t.table_name || '=' ||
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text,
      ';' order by t.table_schema, t.table_name)
    into v_after
  from information_schema.tables t where t.table_schema in ('public', 'private') and t.table_type = 'BASE TABLE'
    and (t.table_schema, t.table_name) <> ('public', 'audit_log');
  if v_after is distinct from current_setting('rre.counts_before', true) then
    v_problems := array_append(v_problems, 'a record was added or removed');
  end if;
  if position('TRANSCRIPT_NOT_CONFIRMED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) = 0
     or position('PROCESSOR_NOT_APPROVED' in (select prosrc from pg_proc where oid = 'public.founder_start_analysis(uuid)'::regprocedure)) = 0 then
    v_problems := array_append(v_problems, 'an analysis refusal is missing');
  end if;
  if (select enabled from private.extraction_spend_config where id = 1) then
    v_problems := array_append(v_problems, 'extraction is still enabled');
  end if;
  if not has_function_privilege('authenticated', 'public.client_transcript_state(uuid)', 'EXECUTE') then
    v_problems := array_append(v_problems, 'businesses can no longer read their transcripts');
  end if;
  if cardinality(v_problems) > 0 then
    raise exception 'ROLLBACK ABORTED (nothing changed): %', array_to_string(v_problems, '; ');
  end if;
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'SCHEMA_ROLLED_BACK', jsonb_build_object('stage', '3A', 'kept', 'transcripts, messages, analyses, jobs, ledger, privacy gate, analysis refusals'));

commit;
-- END OF ROLLBACK FILE — if this line is missing, the copy is incomplete: do not run.
