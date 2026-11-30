-- Stage 3A deployment, step "spending off" (before the migration). Switches off analysis spending and — if Stage 3A
-- is already installed — screenshot extraction. One atomic block; changes nothing else (provider settings, prices and
-- the Kimi key stay as they are). Idempotent. Re-enabling is a separate, approved founder action after the deployment.
do $off$
declare
  v_n integer;
begin
  update private.ai_spend_config set enabled = false, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_SPENDING_OFF: the analysis spending configuration update changed % rows', v_n; end if;
  if to_regclass('private.extraction_spend_config') is not null then
    execute 'update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1';
  end if;
  insert into public.audit_log (actor, actor_role, action, details)
  values (null, 'SYSTEM', 'DEPLOY_SPENDING_OFF', jsonb_build_object('stage', '3A', 'analysis_enabled', false, 'extraction_enabled', false));
end
$off$;
