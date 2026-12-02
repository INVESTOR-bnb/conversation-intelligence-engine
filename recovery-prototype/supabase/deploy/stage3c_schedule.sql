-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3C SCHEDULE (single transaction; needs its own approval, AFTER stage3c_deploy.sql and
-- AFTER the analysis-worker function is deployed and verified)
--
-- Installs pg_net and pg_cron (if absent), sets the worker URL, switches the worker kick ON and schedules the minute sweep
-- (expire lost claims, stop queued stages while spending is OFF, purge expired checkpoints, kick the worker when a stage
-- is due). Spending is NOT touched and must be OFF: with spending OFF no paid request can be dispatched. Contains no
-- credential: every kick carries a fresh single-use token created in the database. Undo: deploy/stage3c_rollback.sql
-- (it unschedules the sweep), or set kick_enabled = false.
-- ===================================================================

begin;

do $preflight$
begin
  if to_regclass('private.analysis_jobs') is null then
    raise exception 'SCHEDULE REFUSED (nothing changed): Stage 3C is not installed';
  end if;
  if (select enabled from private.ai_spend_config where id) or (select enabled from private.extraction_spend_config where id = 1) then
    raise exception 'SCHEDULE REFUSED (nothing changed): spending is ON; switch it off first';
  end if;
  if exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then
    raise exception 'SCHEDULE REFUSED (nothing changed): a staged analysis is queued or running';
  end if;
  -- pg_net delivers the kicks after commit; pg_cron runs the minute sweep (both available on the Free plan)
  if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    create extension if not exists pg_net;
  end if;
  if to_regclass('cron.job') is null then
    create extension if not exists pg_cron;
  end if;
end
$preflight$;

update private.analysis_worker_config
set worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker', kick_enabled = true, updated_at = now()
where id;

select cron.unschedule(jobid) from cron.job where jobname = 'rre-analysis-tick';
select cron.schedule('rre-analysis-tick', '* * * * *', 'select private.analysis_tick()');

do $postcheck$
begin
  if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    raise exception 'SCHEDULE ROLLED BACK (nothing changed): pg_net''s net.http_post(url, body, params, headers, timeout_milliseconds) was not found; the kicks would be silent no-ops';
  end if;
  if (select count(*) from cron.job where jobname = 'rre-analysis-tick' and schedule = '* * * * *' and command = 'select private.analysis_tick()') <> 1 then
    raise exception 'SCHEDULE ROLLED BACK (nothing changed): the minute sweep is not scheduled exactly once';
  end if;
  if (select enabled from private.ai_spend_config where id) or (select enabled from private.extraction_spend_config where id = 1) then
    raise exception 'SCHEDULE ROLLED BACK (nothing changed): spending changed';
  end if;
  raise notice 'Schedule applied: worker kick ON, minute sweep scheduled; spending OFF.';
end
$postcheck$;

insert into public.audit_log (actor, actor_role, action, details)
values (null, 'SYSTEM', 'ANALYSIS_SCHEDULER_ON', jsonb_build_object('stage', '3C', 'sweep', 'rre-analysis-tick', 'schedule', '* * * * *'));

commit;
