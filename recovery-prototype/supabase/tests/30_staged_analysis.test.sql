-- Stage 3C — independent, resumable analyst and reviewer stages: jobs, claims, fences, checkpoints, expiry, the global
-- stop, reviewer-only recovery, retention, worker tokens and privileges. pg_net is replaced by a recording stub (the real
-- extension is not installed locally); everything else is the real schema. Synthetic data only.
begin;
select tests.as_owner();
select tests.seed();
update private.ai_spend_config set enabled = true, budget_usd = 20, stop_at_usd = 18, case_attempts_24h = 10, case_attempts_total = 10, founder_attempts_24h = 50 where id;
insert into private.ai_model_prices (model, input_usd_per_mtok, output_usd_per_mtok, max_output_tokens, active, note)
values ('test-analyst', 1, 5, 1000, true, 'synthetic'), ('test-reviewer', 2, 10, 500, true, 'synthetic') on conflict (model) do update set active = true;

-- pg_net stand-in: records every request (url, headers) instead of sending it
create schema net;
create table net.calls (id bigserial primary key, url text, body jsonb, headers jsonb, timeout_ms integer, at timestamptz default clock_timestamp());
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
returns bigint language sql as $$ insert into net.calls (url, body, headers, timeout_ms) values (url, body, headers, timeout_milliseconds) returning id $$;

create function pg_temp.text_case(p_ref text) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
  values (tests.biz_a(), p_ref, 'Synthetic', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1) returning id into v;
  insert into public.case_messages (case_id, business_id, kind, body) values (v, tests.biz_a(), 'PASTED_CONVERSATION', 'Prospect: synthetic question about the price');
  return v;
end $$;
-- a started, reserved and queued staged analysis of a fresh case (as analyze-case does it)
create function pg_temp.queued(p_ref text) returns uuid language plpgsql as $$
declare v_c uuid := pg_temp.text_case(p_ref); v_a uuid;
begin
  perform tests.login(tests.founder());
  v_a := public.founder_start_analysis(v_c);
  perform tests.as_service();
  perform public.internal_reserve_ai_spend(v_a, 'test-analyst', 'test-reviewer');
  perform public.internal_job_enqueue(v_a);
  perform tests.as_owner();
  return v_a;
end $$;
create function pg_temp.job(p_a uuid) returns text language sql as $$
  select stage || ':' || state || ':' || coalesce(last_code, '-') from private.analysis_jobs where analysis_id = p_a $$;
create function pg_temp.ledger(p_a uuid) returns text language sql as $$
  select status || ':' || coalesce(settled_by, '-') from private.ai_spend_ledger where analysis_id = p_a $$;
create function pg_temp.analyst_value() returns jsonb language sql as $$
  select '{"analysis_status":"COMPLETE","classification":"GREEN","observations":[],"hypotheses":[],"recommendation":{"pursue":"PURSUE","strategy":"MOVE: RESOLVE","next_action":{"type":"SEND_MESSAGE","text":"Synthetic."}}}'::jsonb $$;

-- ================================================================ 1. nothing is sent while the scheduler is not configured
select pg_temp.queued('STG-0') as a0 \gset
select tests.ok((select count(*) = 0 from net.calls), 'kick switch OFF (default): enqueue sends nothing');
select tests.is(pg_temp.job(:'a0'), 'ANALYST:QUEUED:-', 'the analyst stage is queued');
select tests.is((select private.analysis_tick() ->> 'kicked'), 'false', 'the sweep does not kick while the switch is OFF');
update private.analysis_worker_config set worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker', kick_enabled = true where id;
select tests.throws($$update private.analysis_worker_config set worker_url = 'https://evil.example/functions/v1/analysis-worker' where id$$,
  'check', 'the worker URL must be a Supabase analysis-worker URL');

-- ================================================================ 2. the kick and its single-use token
select tests.is((select private.analysis_tick() ->> 'kicked'), 'true', 'the sweep kicks when a stage is due and none is running');
select tests.ok((select count(*) = 1 from net.calls where url like 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker'
                 and headers ->> 'x-rre-worker-token' ~ '^[0-9a-f]{64}$' and timeout_ms = 5000), 'one POST to the worker with a 64-hex token');
select headers ->> 'x-rre-worker-token' as tok from net.calls order by id desc limit 1 \gset
select tests.ok(not exists (select 1 from private.analysis_worker_tokens where token_sha256 = :'tok')
            and exists (select 1 from private.analysis_worker_tokens where token_sha256 = encode(sha256(convert_to(:'tok', 'UTF8')), 'hex')),
  'only the token''s SHA-256 is stored');
select tests.as_service();
select tests.is(public.internal_worker_redeem(:'tok'), true, 'the token redeems once');
select tests.is(public.internal_worker_redeem(:'tok'), false, 'and never again (replay refused)');
select tests.is(public.internal_worker_redeem('not-a-token'), false, 'a malformed token is refused');
select tests.is(public.internal_worker_redeem(repeat('a', 64)), false, 'an unknown token is refused');
select tests.as_owner();
select private.analysis_kick('TEST');
select headers ->> 'x-rre-worker-token' as tok2 from net.calls order by id desc limit 1 \gset
update private.analysis_worker_tokens set expires_at = now() - interval '1 second' where used_at is null;
select tests.as_service();
select tests.is(public.internal_worker_redeem(:'tok2'), false, 'an expired token is refused');

-- ================================================================ 3. claims, fences and the dispatch record
select tests.throws(format($$select public.internal_ai_dispatch(%L, 'ANALYST')$$, :'a0'), 'FENCED', 'a staged analysis cannot dispatch outside its claimed job');
select public.internal_job_claim('inv-claim-0001') as c1 \gset
select tests.is((:'c1'::jsonb) ->> 'claimed', 'true', 'the worker claims the due stage');
select tests.is((:'c1'::jsonb) ->> 'stage', 'ANALYST', 'it is the analyst stage');
select ((:'c1'::jsonb) ->> 'fence')::bigint as f1 \gset
select tests.is((public.internal_job_claim('inv-claim-0002')) ->> 'code', 'BUSY', 'a duplicate invocation finds the stage running (BUSY)');
select tests.throws(format($$select public.internal_job_dispatch(%L, %s, 'ANALYST')$$, :'a0', :f1 + 1), 'FENCED', 'a wrong fence cannot dispatch');
select tests.throws(format($$select public.internal_job_dispatch(%L, %s, 'REVIEWER')$$, :'a0', :f1), 'role does not match', 'the role must match the claimed stage');
select tests.ok((public.internal_job_dispatch(:'a0', :f1, 'ANALYST')) ->> 'model' = 'test-analyst', 'the claim holder records the analyst dispatch');
select tests.throws(format($$select public.internal_job_dispatch(%L, %s, 'ANALYST')$$, :'a0', :f1), 'ALREADY_DISPATCHED', 'a second analyst dispatch is refused (no paid retry)');
select tests.throws(format($$select public.internal_job_defer(%L, %s, 5000, 'PROVIDER_BUSY')$$, :'a0', :f1), 'ALREADY_DISPATCHED', 'a dispatched stage cannot be given back');
select tests.throws(format($$select public.internal_job_checkpoint(%L, %s, %L::jsonb, now(), 'pv', 'test-analyst')$$, :'a0', :f1, pg_temp.analyst_value()),
  'usage must be reported', 'no checkpoint before the analyst usage is on the ledger');
select public.internal_ai_report_usage(:'a0', 'ANALYST', 900, 400);
select tests.throws(format($$select public.internal_job_checkpoint(%L, %s, %L::jsonb, now(), 'pv', 'another-model')$$, :'a0', :f1, pg_temp.analyst_value()),
  'invalid checkpoint', 'the checkpoint must name the reserved analyst model');
select tests.is((public.internal_job_checkpoint(:'a0', :f1, pg_temp.analyst_value(), now(), 'pv-test', 'test-analyst')) ->> 'stage', 'REVIEWER',
  'the checkpoint queues the reviewer stage');
select tests.as_owner();
select tests.is(pg_temp.job(:'a0'), 'REVIEWER:QUEUED:ANALYST_CHECKPOINTED', 'job: reviewer queued');
select tests.ok((select count(*) from net.calls where body ->> 'reason' = 'CHECKPOINT') = 1, 'the reviewer stage is kicked at once');
select tests.ok((select input_tokens = 900 and output_tokens = 400 and expires_at <= now() + interval '30 days'
                   and output_sha256 = encode(sha256(convert_to(analyst_output::text, 'UTF8')), 'hex')
                 from private.analysis_checkpoints where analysis_id = :'a0'), 'checkpoint: usage from the ledger, digest, 30-day expiry');
select tests.throws(format($$update private.analysis_checkpoints set prompt_version = 'x' where analysis_id = %L$$, :'a0'), 'IMMUTABLE', 'checkpoints are immutable');
select tests.as_service();
select tests.throws(format($$select public.internal_job_checkpoint(%L, %s, %L::jsonb, now(), 'pv', 'test-analyst')$$, :'a0', :f1, pg_temp.analyst_value()),
  'FENCED', 'the analyst worker''s fence is void once the stage moved on');

-- ================================================================ 4. reviewer stage: fenced checkpoint read, reviewer failure keeps the analyst work
select ((public.internal_job_claim('inv-claim-0003')) ->> 'fence')::bigint as f2 \gset
select tests.ok(:f2 > :f1, 'every claim takes a new fence');
select tests.throws(format($$select public.internal_job_checkpoint_read(%L, %s)$$, :'a0', :f1), 'FENCED', 'a stale worker cannot read the checkpoint');
select tests.is((public.internal_job_checkpoint_read(:'a0', :f2)) -> 'output', pg_temp.analyst_value(), 'the reviewer stage reads exactly the checkpointed answer');
select public.internal_job_dispatch(:'a0', :f2, 'REVIEWER');
select public.internal_ai_report_usage(:'a0', 'REVIEWER', 1500, 300);
select tests.throws(format($$select public.internal_job_finish(%L, %s, 'OK', 'ERROR'::public.analysis_status, p_error => 'x')$$, :'a0', :f2 + 7), 'FENCED',
  'a stale worker cannot finish');
select tests.is((public.internal_job_finish(:'a0', :f2, 'INVALID_OUTPUT_REVIEWER', 'ERROR', p_error => 'PIPELINE_ERROR: INVALID_OUTPUT_REVIEWER')) ->> 'job_state',
  'FAILED', 'a reviewer failure finishes the job as FAILED');
select tests.as_owner();
select tests.is((select status::text from public.analyses where id = :'a0'), 'ERROR', 'the analysis is recorded as ERROR (preserved)');
select tests.is(pg_temp.ledger(:'a0'), 'SETTLED:REPORTED_USAGE', 'both calls reported: the reservation settles at the reported usage');
select tests.ok(exists (select 1 from private.analysis_checkpoints where analysis_id = :'a0'), 'the analyst checkpoint is kept for recovery');
select tests.is((select workflow_state::text from public.cases c join public.analyses a on a.case_id = c.id where a.id = :'a0'), 'SUBMITTED', 'the case lock is released');

-- ================================================================ 5. reviewer-only recovery (founder-authorised, separate reservation, freshness)
select case_id as c0 from public.analyses where id = :'a0' \gset
select tests.login(tests.client_a());
select tests.throws(format($$select public.founder_retry_review(%L)$$, :'a0'), 'FORBIDDEN', 'a business user cannot start a recovery');
select tests.throws(format($$select public.founder_analysis_jobs(%L)$$, :'c0'), 'FORBIDDEN|permission denied',
  'a business user cannot see job states');
select tests.login(tests.founder());
select tests.ok((select (public.founder_analysis_jobs(case_id) -> 0 ->> 'retry_review_allowed')::boolean and public.founder_analysis_jobs(case_id) -> 0 ->> 'ui_state' = 'FAILED'
                 from public.analyses where id = :'a0'), 'the founder sees FAILED with a reviewer-only recovery offered');
select tests.as_owner();
update private.ai_spend_config set enabled = false where id;
select tests.login(tests.founder());
select tests.throws(format($$select public.founder_retry_review(%L)$$, :'a0'), 'SPENDING_DISABLED', 'spending OFF: the recovery is refused');
select tests.as_owner();
select tests.ok((select count(*) = 1 from public.analyses where case_id = (select case_id from public.analyses where id = :'a0')), '... and nothing was created');
update private.ai_spend_config set enabled = true where id;
select tests.login(tests.founder());
select public.founder_retry_review(:'a0') as r1 \gset
select tests.as_owner();
select tests.is(pg_temp.job(:'r1'), 'REVIEWER:QUEUED:-', 'the recovery queues ONLY a reviewer stage');
select tests.ok((select l.analyst_reused_from = :'a0'::uuid and l.analyst_in_price = 0 and l.analyst_out_price = 0 and l.status = 'RESERVED'
                   and l.reserved_usd = ceil((l.reviewer_input_bound * 2 + 500 * 10) / 1000000.0 * 10000) / 10000
                 from private.ai_spend_ledger l where l.analysis_id = :'r1'), 'its own reviewer-only reservation (no analyst cost)');
select tests.ok((select a.version = 2 and a.evidence_manifest = s.evidence_manifest and a.status = 'PENDING' from public.analyses a, public.analyses s
                 where a.id = :'r1' and s.id = :'a0'), 'a new analysis version on the same evidence snapshot');
select tests.as_service();
select ((public.internal_job_claim('inv-claim-0004')) ->> 'fence')::bigint as f3 \gset
select tests.throws(format($$select public.internal_job_dispatch(%L, %s, 'ANALYST')$$, :'r1', :f3), 'role does not match', 'the recovery never dispatches an analyst call');
select tests.ok((public.internal_job_checkpoint_read(:'r1', :f3)) ->> 'reused' = 'true', 'it reviews the reused checkpoint');
select public.internal_job_dispatch(:'r1', :f3, 'REVIEWER');
select public.internal_ai_report_usage(:'r1', 'REVIEWER', 1200, 200);
select public.internal_job_finish(:'r1', :f3, 'SCHEMA_INVALID_REVIEWER', 'ERROR', p_error => 'PIPELINE_ERROR: SCHEMA_INVALID_REVIEWER');
select tests.as_owner();
select tests.ok((select status = 'SETTLED' and actual_usd = ceil((1200 * 2 + 200 * 10) / 1000000.0 * 10000) / 10000 from private.ai_spend_ledger where analysis_id = :'r1'),
  'the recovery settles at the reviewer usage only');
-- evidence changed after the failure: recovery refused
update public.cases set evidence_version = evidence_version + 1 where id = (select case_id from public.analyses where id = :'r1');
select tests.login(tests.founder());
select tests.throws(format($$select public.founder_retry_review(%L)$$, :'r1'), 'STALE_EVIDENCE', 'changed evidence: no reviewer-only recovery');
select tests.throws(format($$select public.founder_retry_review(%L)$$, :'a0'), 'NOT_LATEST|STALE', 'only the latest analysis can be recovered');

-- ================================================================ 6. lost workers: expired claims
select tests.as_owner();
select pg_temp.queued('STG-1') as a1 \gset
select tests.as_service();
select ((public.internal_job_claim('inv-claim-0005')) ->> 'fence')::bigint as f4 \gset
select tests.as_owner();
update private.analysis_jobs set claim_expires_at = clock_timestamp() - interval '1 second' where analysis_id = :'a1';
select private.analysis_tick();
select tests.is(pg_temp.job(:'a1'), 'ANALYST:QUEUED:CLAIM_EXPIRED', 'a lost worker that dispatched nothing: the stage is queued again (free)');
select tests.as_service();
select tests.throws(format($$select public.internal_job_dispatch(%L, %s, 'ANALYST')$$, :'a1', :f4), 'FENCED', 'the lost worker can no longer dispatch');
select ((public.internal_job_claim('inv-claim-0006')) ->> 'fence')::bigint as f5 \gset
select public.internal_job_dispatch(:'a1', :f5, 'ANALYST');
select tests.as_owner();
update private.analysis_jobs set claim_expires_at = clock_timestamp() - interval '1 second' where analysis_id = :'a1';
select private.analysis_tick();
select tests.is(pg_temp.job(:'a1'), 'ANALYST:INTERRUPTED:INTERRUPTED_ANALYST', 'a lost worker after its dispatch: INTERRUPTED, never re-sent');
select tests.ok((select status = 'ERROR' and error = 'PIPELINE_ERROR: INTERRUPTED_ANALYST' from public.analyses where id = :'a1'), 'the analysis is recorded as ERROR');
select tests.is(pg_temp.ledger(:'a1'), 'HELD:UNKNOWN_USAGE', 'the ambiguous dispatched request stays HELD for reconciliation');
select tests.as_service();
select tests.ok((public.internal_job_claim('inv-claim-0007')) ->> 'code' = 'IDLE', 'nothing is re-queued');
select public.internal_ai_report_usage(:'a1', 'ANALYST', 700, 300);
select tests.as_owner();
select tests.ok((select status = 'HELD' and analyst_input_tokens = 700 from private.ai_spend_ledger where analysis_id = :'a1'),
  'a late usage report is still recorded on the HELD row (helps reconciliation); nothing else changes');
-- three expiries without any dispatch: stopped, no paid request ever made
select pg_temp.queued('STG-2') as a2 \gset
select tests.as_service(); select public.internal_job_claim('inv-claim-0008'); select tests.as_owner();
update private.analysis_jobs set claim_expires_at = clock_timestamp() - interval '1 second' where analysis_id = :'a2'; select private.analysis_tick();
select tests.as_service(); select public.internal_job_claim('inv-claim-0009'); select tests.as_owner();
update private.analysis_jobs set claim_expires_at = clock_timestamp() - interval '1 second' where analysis_id = :'a2'; select private.analysis_tick();
select tests.as_service(); select public.internal_job_claim('inv-claim-0010'); select tests.as_owner();
update private.analysis_jobs set claim_expires_at = clock_timestamp() - interval '1 second' where analysis_id = :'a2'; select private.analysis_tick();
select tests.is(pg_temp.job(:'a2'), 'ANALYST:FAILED:CLAIM_EXPIRED', 'repeated lost claims without dispatch: stopped');
select tests.is(pg_temp.ledger(:'a2'), 'SETTLED:NO_DISPATCH', '... at USD 0');

-- ================================================================ 7. scheduling deferral (no dispatch) and the global stop
select pg_temp.queued('STG-3') as a3 \gset
select tests.as_service();
select ((public.internal_job_claim('inv-claim-0011')) ->> 'fence')::bigint as f6 \gset
select tests.is((public.internal_job_defer(:'a3', :f6, 45000, 'PROVIDER_BUSY')) ->> 'state', 'QUEUED', 'a busy provider: the stage is given back without dispatch');
select tests.as_owner();
select tests.ok((select next_attempt_at > now() + interval '40 seconds' and deferrals = 1 from private.analysis_jobs where analysis_id = :'a3'), 'it waits in the queue, not in the worker');
select tests.as_service();
select tests.is((public.internal_job_claim('inv-claim-0012')) ->> 'code', 'IDLE', 'a deferred stage is not claimable before its time');
select tests.as_owner();
update private.analysis_jobs set next_attempt_at = now() where analysis_id = :'a3';
select tests.as_service();
select ((public.internal_job_claim('inv-claim-0013')) ->> 'fence')::bigint as f7 \gset
select tests.as_owner();
update private.ai_spend_config set enabled = false where id; -- the emergency stop, mid-job
select tests.as_service();
select tests.throws(format($$select public.internal_job_dispatch(%L, %s, 'ANALYST')$$, :'a3', :f7), 'SPENDING_DISABLED', 'spending OFF: no new paid dispatch, even for a claimed stage');
select public.internal_job_finish(:'a3', :f7, 'SPENDING_DISABLED', 'ERROR', p_error => 'PIPELINE_ERROR: DISPATCH_FAILED_ANALYST');
select tests.as_owner();
select tests.is(pg_temp.ledger(:'a3'), 'SETTLED:NO_DISPATCH', 'stopped before any dispatch: USD 0');
update private.ai_spend_config set enabled = true where id;
select pg_temp.queued('STG-4') as a4 \gset
update private.ai_spend_config set enabled = false where id;
select private.analysis_tick();
select tests.is(pg_temp.job(:'a4'), 'ANALYST:FAILED:SPENDING_DISABLED', 'spending OFF: the sweep stops queued stages without any worker');
select tests.ok((select status = 'ERROR' from public.analyses where id = :'a4'), '... and records the analysis as ERROR (lock released)');
update private.ai_spend_config set enabled = true where id;
-- the legacy (inline) path obeys the same stop
select pg_temp.text_case('STG-5') as c5 \gset
select tests.login(tests.founder());
select public.founder_start_analysis(:'c5') as a5 \gset
select tests.as_service();
select public.internal_reserve_ai_spend(:'a5', 'test-analyst', 'test-reviewer');
select tests.as_owner(); update private.ai_spend_config set enabled = false where id; select tests.as_service();
select tests.throws(format($$select public.internal_ai_dispatch(%L, 'ANALYST')$$, :'a5'), 'SPENDING_DISABLED', 'the inline path cannot dispatch while spending is OFF either');
select tests.as_owner(); update private.ai_spend_config set enabled = true where id;
select tests.login(tests.founder()); select public.founder_abandon_analysis(:'a5'); select tests.as_owner();

-- ================================================================ 8. queue timeout, retention, one running stage
select pg_temp.queued('STG-6') as a6 \gset
update private.analysis_jobs set queued_since = now() - interval '31 minutes' where analysis_id = :'a6';
select private.analysis_tick();
select tests.is(pg_temp.job(:'a6'), 'ANALYST:FAILED:QUEUE_TIMEOUT', 'a stage queued for more than 30 minutes is stopped (no dispatch)');
insert into private.analysis_checkpoints (analysis_id, case_id, business_id, analyst_output, output_sha256, reference_time, prompt_version, model,
  input_tokens, output_tokens, created_at, expires_at)
select :'a6', case_id, business_id, '{}'::jsonb, encode(sha256(convert_to('{}', 'UTF8')), 'hex'), now() - interval '31 days', 'pv', 'test-analyst', 1, 1,
  now() - interval '31 days', now() - interval '1 day' from public.analyses where id = :'a6';
select tests.is((private.analysis_tick() ->> 'checkpoints_purged')::int, 1, 'expired checkpoints are purged by the sweep (30-day retention)');
select tests.throws($$insert into private.analysis_checkpoints (analysis_id, case_id, business_id, analyst_output, output_sha256, reference_time, prompt_version, model,
  input_tokens, output_tokens, expires_at) select id, case_id, business_id, '{}', repeat('a', 64), now(), 'pv', 'm', 1, 1, now() + interval '31 days'
  from public.analyses limit 1$$, 'check', 'a checkpoint cannot be kept longer than 30 days');
select pg_temp.queued('STG-7') as a7 \gset
select pg_temp.queued('STG-8') as a8 \gset
select tests.as_service();
select ((public.internal_job_claim('inv-claim-0014')) ->> 'fence')::bigint as f8 \gset
select tests.as_owner();
select tests.throws($$update private.analysis_jobs set state = 'RUNNING', claimed_by = 'inv-claim-x0001', claimed_at = now(), claim_expires_at = now() + interval '1 minute'
  where state = 'QUEUED'$$, 'unique|duplicate', 'at most one RUNNING stage project-wide (unique index)');
select count(*) as kicks_before from net.calls where body ->> 'reason' = 'NEXT' \gset
select tests.as_service();
select public.internal_job_finish(:'a7', :f8, 'TEST_STOP', 'ERROR', p_error => 'PIPELINE_ERROR: TEST_STOP');
select tests.as_owner();
select tests.ok((select count(*) from net.calls where body ->> 'reason' = 'NEXT') = :kicks_before + 1, 'finishing a stage kicks the next queued analysis at once (not only at the minute sweep)');

-- ================================================================ 9. the emergency stop (admin/emergency_stop.sql)
select tests.as_owner();
update private.analysis_jobs set state = 'FAILED', last_code = 'TEST_RESET', claimed_by = null, claimed_at = null, claim_expires_at = null where state = 'RUNNING';
select pg_temp.queued('STG-9') as a9 \gset
\ir ../admin/emergency_stop.sql
select tests.is(pg_temp.job(:'a9'), 'ANALYST:FAILED:SPENDING_DISABLED', 'the emergency stop stops queued stages at once');
select tests.ok((select status = 'ERROR' from public.analyses where id = :'a9') and pg_temp.ledger(:'a9') = 'SETTLED:NO_DISPATCH', '... nothing dispatched, USD 0');
update private.ai_spend_config set enabled = true where id;

-- ================================================================ 10. privileges
select tests.ok(not has_table_privilege('authenticated', 'private.analysis_checkpoints', 'SELECT')
            and not has_table_privilege('anon', 'private.analysis_checkpoints', 'SELECT')
            and not has_table_privilege('service_role', 'private.analysis_checkpoints', 'SELECT')
            and not has_table_privilege('service_role', 'private.analysis_jobs', 'UPDATE')
            and not has_table_privilege('authenticated', 'private.analysis_worker_tokens', 'SELECT'), 'no API role reads or writes the private tables');
select tests.ok(not has_function_privilege('authenticated', 'public.internal_job_claim(text)', 'EXECUTE')
            and not has_function_privilege('anon', 'public.internal_worker_redeem(text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'public.internal_job_checkpoint_read(uuid, bigint)', 'EXECUTE')
            and has_function_privilege('service_role', 'public.internal_job_claim(text)', 'EXECUTE'), 'the worker functions are service-role only');
select tests.ok(not has_function_privilege('service_role', 'private.analysis_tick()', 'EXECUTE')
            and not has_function_privilege('authenticated', 'private.analysis_kick(text)', 'EXECUTE')
            and not has_function_privilege('service_role', 'private.job_record_error(uuid, text)', 'EXECUTE'), 'the sweep and kick are owner-only');
select tests.login(tests.client_a());
select tests.throws($$select public.internal_job_claim('inv-claim-0015')$$, 'permission denied|FORBIDDEN', 'a business user cannot claim');
select tests.as_anon();
select tests.throws($$select public.internal_worker_redeem('x')$$, 'permission denied|FORBIDDEN', 'anonymous callers cannot redeem tokens');
rollback;
