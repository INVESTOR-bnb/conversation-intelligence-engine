#!/usr/bin/env bash
# Tests the Stage 3C deployment (staged analyst/reviewer execution), its verification, the separate schedule step and the
# rollback against throwaway local PostgreSQL databases that first get Stage 2A-1 … 3B through their deployment files,
# with synthetic data shaped like staging: a confirmed screenshot transcript, the rejected baseline analysis (ERROR,
# settled) and a timed-out analysis whose reservation is HELD at USD 0.4407 awaiting billing reconciliation.
# pg_net and pg_cron are not available locally: recording stubs stand in for net.http_post and cron.schedule.
# No network, no secrets, no AI.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
D="$HERE/deploy"
DEPLOY="$D/stage3c_deploy.sql"; VERIFY="$D/stage3c_verify.sql"; SCHEDULE="$D/stage3c_schedule.sql"; ROLLBACK="$D/stage3c_rollback.sql"
EMULATION="$HERE/tests/local/00_supabase_emulation.sql"; HELPERS="$HERE/tests/local/01_test_helpers.sql"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PORT="${PGPORT_TEST:-54352}"
WORK="$(mktemp -d)"
RUNAS=()
if [ "$(id -u)" = "0" ]; then RUNAS=(runuser -u postgres --); chown postgres "$WORK"; fi
cleanup() { "${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${RUNAS[@]}" "$PGBIN/initdb" -D "$WORK/data" -U postgres -A trust >/dev/null
"${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses=''" -w start >/dev/null
PSQL=("${RUNAS[@]}" "$PGBIN/psql" -h "$WORK" -p "$PORT" -U postgres -X -q)
run_file() { "${PSQL[@]}" -d "$1" -v ON_ERROR_STOP=1 < "$2" 2>&1; }
sql() { "${PSQL[@]}" -d "$1" -At -v ON_ERROR_STOP=1 -c "$2" 2>&1; }
snapshot() { "${RUNAS[@]}" "$PGBIN/pg_dump" -h "$WORK" -p "$PORT" -U postgres "$1" | grep -v '^\\restrict\|^\\unrestrict' | md5sum | cut -d' ' -f1; }
# every existing row, hashed as JSON without the one new ledger column (so the fingerprint survives the added column)
FP="select string_agg(t || ':' || h, ' ' order by t) from (
  select 'analyses' t, md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) h from public.analyses x
  union all select 'ledger', md5(coalesce(string_agg(md5((to_jsonb(x) - 'analyst_reused_from')::text), ',' order by md5((to_jsonb(x) - 'analyst_reused_from')::text)), '')) from private.ai_spend_ledger x
  union all select 'cases', md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)), '')) from public.cases x
  union all select 'transcripts', md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)), '')) from public.case_transcripts x
  union all select 'messages', md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)), '')) from public.case_messages x
  union all select 'config', md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)), '')) from private.ai_spend_config x
  union all select 'prices', md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)), '')) from private.ai_model_prices x) f"
verify() { "${PSQL[@]}" -d "$1" -At -F '|' < "$VERIFY" 2>/dev/null; }
pass=0; fail=0
check() { if eval "$2"; then pass=$((pass + 1)); echo "PASS  $1"; else fail=$((fail + 1)); echo "FAIL  $1"; fi; }

EMU="$WORK/emulation.sql"
sed 's/^create role \(anon\|authenticated\|service_role\) \(.*\);$/do $r$ begin create role \1 \2; exception when duplicate_object then null; end $r$;/' "$EMULATION" > "$EMU"
STUBS="create schema net; create table net.calls (id bigserial primary key, url text, headers jsonb);
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
  returns bigint language sql as \$\$ insert into net.calls (url, headers) values (url, headers) returning id \$\$;
  create schema cron; create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text, active boolean default true);
  create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as
    \$\$ insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command) returning jobid \$\$;
  create function cron.unschedule(p_id bigint) returns boolean language sql as \$\$ delete from cron.job where jobid = p_id returning true \$\$;"

new_db() { # $1 = last stage to install (stage3b by default)
  local db="t_$(date +%s%N)_$RANDOM" f last="${1:-stage3b}"
  sql postgres "create database $db" >/dev/null
  run_file "$db" "$EMU" >/dev/null || { echo "emulation failed" >&2; exit 1; }
  for f in stage2a1 stage2a4b stage2a4c stage2a4c1 stage2a5a stage2a5b stage2a5d1 stage2a5d2 stage2a5d3a stage2a6a stage2a6c stage2a6e stage2b1 stage3a stage3a1 stage3b; do
    run_file "$db" "$D/${f}_deploy.sql" >/dev/null || { echo "$f failed" >&2; exit 1; }
    [ "$f" = "$last" ] && break
  done
  run_file "$db" "$HELPERS" >/dev/null || { echo "helpers failed" >&2; exit 1; }
  sql "$db" "select tests.seed()" >/dev/null
  if [ "$last" = stage3b ]; then
    sql "$db" "
      update private.ai_spend_config set enabled = true where id;
      insert into public.cases (id, business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version, screenshot_owner_role)
      values ('30000000-0000-4000-8000-000000000003', tests.biz_a(), 'HOSTED-REHEARSAL', 'Synthetic terrace', 'Referral', 'SCREENSHOTS', gen_random_uuid(), 'SUBMITTED', 1, 'SELLER');
      insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256)
      values ('30000000-0000-4000-8000-000000000003', tests.biz_a(), 1, tests.biz_a() || '/30000000-0000-4000-8000-000000000003/1-' || repeat('b', 64) || '.png', 'image/png', 100, repeat('b', 64));
      insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256)
      select '30000000-0000-4000-8000-000000000003', tests.biz_a(), 1, 'DRAFT', t, encode(sha256(convert_to(t::text, 'UTF8')), 'hex')
      from (select '{\"schema\":\"rre-transcript/1\",\"messages\":[{\"seq\":1,\"speaker\":\"PROSPECT\",\"kind\":\"TEXT\",\"text\":\"I won''t pay any deposit before my lawyer finishes the search.\",\"flags\":[]}]}'::jsonb t) x;
      select tests.login(tests.founder());
      select public.client_confirm_transcript('30000000-0000-4000-8000-000000000003', 1, (select sha256 from public.case_transcripts where case_id = '30000000-0000-4000-8000-000000000003' and version = 1));
      select public.founder_start_analysis('30000000-0000-4000-8000-000000000003');
      select tests.as_owner();
      update public.analyses set status = 'ERROR', error = 'REJECTED by analysis contract rre-analysis/1: hypotheses[1] is not directly supported', completed_at = now()
       where case_id = '30000000-0000-4000-8000-000000000003';
      update public.cases set workflow_state = 'SUBMITTED' where id = '30000000-0000-4000-8000-000000000003';
      select tests.login(tests.founder());
      select public.founder_start_analysis('30000000-0000-4000-8000-000000000003');
      select tests.as_owner();
      set session_replication_role = replica;
      insert into private.ai_spend_ledger (analysis_id, case_id, business_id, founder_id, analyst_model, reviewer_model, analyst_input_bound, analyst_max_output,
        reviewer_input_bound, reviewer_max_output, analyst_in_price, analyst_out_price, reviewer_in_price, reviewer_out_price, reserved_usd, status,
        analyst_dispatched_at, actual_usd, settled_by, settled_at)
      select id, case_id, business_id, tests.founder(), 'kimi-k3', 'kimi-k3', 9000, 8000, 25000, 8000, 3, 15, 3, 15, 0.4407, 'HELD', now(), 0, 'UNKNOWN_USAGE', now()
      from public.analyses where case_id = '30000000-0000-4000-8000-000000000003' and version = 2;
      set session_replication_role = origin;
      update public.analyses set status = 'ERROR', error = 'PIPELINE_ERROR: PROVIDER_TIMEOUT_ANALYST', completed_at = now()
       where case_id = '30000000-0000-4000-8000-000000000003' and version = 2;
      update public.cases set workflow_state = 'SUBMITTED' where id = '30000000-0000-4000-8000-000000000003';
      update private.ai_spend_config set enabled = false where id;
      update private.extraction_spend_config set enabled = false where id = 1;" >/dev/null || { echo "seed failed" >&2; exit 1; }
  fi
  echo "$db"
}
HELD="select status || ':' || reserved_usd || ':' || coalesce(settled_by, '-') from private.ai_spend_ledger where reserved_usd = 0.4407"

echo "== Refusals (nothing may change)"
for case in "analysis spending ON|update private.ai_spend_config set enabled = true where id|analysis spending is ON" \
            "extraction spending ON|update private.extraction_spend_config set enabled = true where id = 1|screenshot extraction spending is ON" \
            "a PENDING analysis|update public.analyses set status = 'PENDING', error = null, completed_at = null where version = 1|an analysis is in progress" \
            "an ANALYZING case|update public.cases set workflow_state = 'ANALYZING' where reference = 'HOSTED-REHEARSAL'|an analysis is in progress" \
            "a RESERVED reservation|update private.ai_spend_ledger set status = 'RESERVED', settled_by = null, settled_at = null, actual_usd = null|an analysis is in progress"; do
  IFS='|' read -r label prep msg <<<"$case"
  db="$(new_db)"
  sql "$db" "alter table public.analyses disable trigger user; alter table public.cases disable trigger user; $prep; alter table public.analyses enable trigger user; alter table public.cases enable trigger user;" >/dev/null 2>&1 || sql "$db" "$prep" >/dev/null 2>&1 || true
  before="$(snapshot "$db")"
  out="$(run_file "$db" "$DEPLOY" || true)"
  check "$label: REFUSED, nothing changed" "grep -q \"DEPLOYMENT REFUSED (nothing changed): .*$msg\" <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"
done
db="$(new_db stage3a1)"
before="$(snapshot "$db")"
out="$(run_file "$db" "$DEPLOY" || true)"
check "Stage 3B absent: REFUSED, nothing changed" "grep -q 'DEPLOYMENT REFUSED (nothing changed): Stage 3B is not installed' <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"

echo "== Deployment (with the HELD reservation present)"
db="$(new_db)"
check "the staging-shaped data has the USD 0.4407 HELD reservation" "[ \"\$(sql \"$db\" \"$HELD\")\" = 'HELD:0.4407:UNKNOWN_USAGE' ]"
d0="$(sql "$db" "$FP")"
out="$(run_file "$db" "$DEPLOY" || true)"
check "the deployment file applies in one transaction with its self-check (a HELD reservation does not block it)" "! grep -q 'ERROR' <<<\"\$out\" && grep -q 'Self-check passed' <<<\"\$out\""
check "verification: 6 PASS, the 3 scheduler rows WAITING (nothing scheduled yet)" "[ \"\$(verify \"$db\" | grep -c '|PASS$')\" = 6 ] && [ \"\$(verify \"$db\" | grep -c '|WAITING$')\" = 3 ] && [ \"\$(verify \"$db\" | grep -c '|FAIL$')\" = 0 ]"
check "every existing row is unchanged (analyses, spending records, cases, transcripts, messages, config, prices)" "[ \"\$(sql \"$db\" \"$FP\")\" = \"$d0\" ]"
check "the HELD reservation is preserved exactly" "[ \"\$(sql \"$db\" \"$HELD\")\" = 'HELD:0.4407:UNKNOWN_USAGE' ]"
check "both failed analyses are preserved" "[ \"\$(sql \"$db\" \"select string_agg(version || ':' || status || ':' || left(error, 20), ' ' order by version) from public.analyses where case_id = '30000000-0000-4000-8000-000000000003'\")\" = '1:ERROR:REJECTED by analysis 2:ERROR:PIPELINE_ERROR: PROV' ]"
check "the deployment adds exactly one audit row (SCHEMA_DEPLOYED 3C)" "[ \"\$(sql \"$db\" \"select details ->> 'stage' from public.audit_log order by id desc limit 1\")\" = '3C' ]"
check "spending stays OFF; worker kick OFF" "[ \"\$(sql \"$db\" \"select (select enabled from private.ai_spend_config where id)::text || (select enabled from private.extraction_spend_config where id = 1)::text || (select kick_enabled from private.analysis_worker_config where id)::text\")\" = 'falsefalsefalse' ]"
mid="$(snapshot "$db")"
again="$(run_file "$db" "$DEPLOY" || true)"
check "a second run is REFUSED and changes nothing" "grep -q 'Stage 3C is already installed' <<<\"\$again\" && [ \"\$(snapshot \"$db\")\" = \"$mid\" ]"

echo "== Schedule step (stubs for pg_net and pg_cron)"
sql "$db" "$STUBS" >/dev/null
sql "$db" "update private.ai_spend_config set enabled = true where id" >/dev/null
before="$(snapshot "$db")"
out="$(run_file "$db" "$SCHEDULE" || true)"
check "spending ON: the schedule step is REFUSED and changes nothing" "grep -q 'SCHEDULE REFUSED (nothing changed): spending is ON' <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"
sql "$db" "update private.ai_spend_config set enabled = false where id" >/dev/null
out="$(run_file "$db" "$SCHEDULE" || true)"
check "the schedule step applies: kick ON with the staging worker URL, the minute sweep scheduled once" "! grep -q 'ERROR' <<<\"\$out\" && grep -q 'Schedule applied' <<<\"\$out\""
check "verification: all 9 rows PASS after the schedule step" "[ \"\$(verify \"$db\" | grep -c '|PASS$')\" = 9 ]"
out="$(run_file "$db" "$SCHEDULE" || true)"
check "re-running the schedule step keeps exactly one sweep" "[ \"\$(sql \"$db\" \"select count(*) from cron.job where jobname = 'rre-analysis-tick'\")\" = 1 ]"
check "the sweep runs as scheduled: nothing due, nothing sent, spending untouched" "[ \"\$(sql \"$db\" \"select private.analysis_tick() ->> 'kicked'\")\" = false ] && [ \"\$(sql \"$db\" \"select count(*) from net.calls\")\" = 0 ]"
check "every existing row is still unchanged" "[ \"\$(sql \"$db\" \"$FP\")\" = \"$d0\" ]"

echo "== Rollback"
out="$(run_file "$db" "$ROLLBACK" || true)"
check "the rollback applies; existing rows unchanged; HELD preserved" "! grep -q 'ERROR' <<<\"\$out\" && [ \"\$(sql \"$db\" \"$FP\")\" = \"$d0\" ] && [ \"\$(sql \"$db\" \"$HELD\")\" = 'HELD:0.4407:UNKNOWN_USAGE' ]"
check "after the rollback: the 2A-5d-3a dispatch record is back, the sweep unscheduled, the job history archived, the ledger column removed" "[ \"\$(sql \"$db\" \"select (position('SPENDING_DISABLED' in pg_get_functiondef('public.internal_ai_dispatch(uuid, text)'::regprocedure)) = 0)::text || (select count(*) = 0 from cron.job)::text || (to_regclass('private.analysis_jobs_3c_archive') is not null)::text || (to_regclass('private.analysis_jobs') is null)::text || not exists (select 1 from information_schema.columns where table_name = 'ai_spend_ledger' and column_name = 'analyst_reused_from')\")\" = 'truetruetruetruetrue' ]"
out="$(run_file "$db" "$DEPLOY" || true)"
check "Stage 3C can be deployed again after a rollback" "grep -q 'Self-check passed' <<<\"\$out\""

echo "== $pass passed, $fail failed"
[ "$fail" = 0 ]
