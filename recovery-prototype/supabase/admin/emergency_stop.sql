-- EMERGENCY STOP — switch off every paid AI path in this project, in one atomic statement.
-- Independent of the GitHub workflow and of SUPABASE_ACCESS_TOKEN (the read-only token cannot write; this does not need
-- it): the founder runs it in the Supabase Dashboard SQL Editor while signed in (works in a phone browser).
--   * analysis:   private.ai_spend_config.enabled = false   → every new reservation refuses with SPENDING_DISABLED
--   * extraction: private.extraction_spend_config.enabled = false (Stage 3A, if installed)
--                 → new jobs refuse with EXTRACTION_DISABLED and running jobs stop at their next image claim
--   * staged analyses (Stage 3C, if installed): queued analyst/reviewer stages are stopped now (recorded as ERROR,
--                 nothing dispatched); a claimed stage cannot record a new dispatch while spending is OFF
-- A provider request already dispatched (at most one analysis step or one screenshot) finishes and is recorded.
-- Nothing is deleted. Re-enabling is a separate, deliberate founder action. Safe to run more than once.
do $stop$
begin
  update private.ai_spend_config set enabled = false where id;
  if to_regclass('private.extraction_spend_config') is not null then
    execute 'update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1';
  end if;
  if to_regprocedure('private.analysis_queue_cleanup()') is not null then
    perform private.analysis_queue_cleanup();
  end if;
  insert into public.audit_log (actor, actor_role, action, details)
  values (null, 'SYSTEM', 'EMERGENCY_STOP', jsonb_build_object('analysis_enabled', false, 'extraction_enabled', false, 'via', 'supabase/admin/emergency_stop.sql'));
end
$stop$;

-- What is switched on now (both must read false):
select 'analysis' as path, enabled from private.ai_spend_config where id
union all
select 'extraction', enabled from private.extraction_spend_config where id = 1;
