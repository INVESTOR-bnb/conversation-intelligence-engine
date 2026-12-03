#!/usr/bin/env bash
# Tests the Stage 3D deployment (commercial decision delivery: rre-analysis/4, founder-approved timing, business view),
# its verification and its rollback against throwaway local PostgreSQL databases that first get Stage 2A-1 … 3C through
# their deployment files, with staging-shaped data (confirmed transcript, the rejected baseline, a timed-out analysis
# reconciled at its upper bound, an approved recommendation without timing). No network, no secrets, no AI.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
D="$HERE/deploy"
DEPLOY="$D/stage3d_deploy.sql"; VERIFY="$D/stage3d_verify.sql"; ROLLBACK="$D/stage3d_rollback.sql"
EMULATION="$HERE/tests/local/00_supabase_emulation.sql"; HELPERS="$HERE/tests/local/01_test_helpers.sql"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PORT="${PGPORT_TEST:-54353}"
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
NEW="'time_zone' - 'send_date' - 'send_time' - 'send_condition' - 'send_time_zone'"
FP2="select string_agg(t || ':' || h, ' ' order by t) from (
  select 'businesses' t, md5(coalesce(string_agg(md5((to_jsonb(x) - $NEW)::text), ',' order by md5((to_jsonb(x) - $NEW)::text)), '')) h from public.businesses x
  union all select 'approvals', md5(coalesce(string_agg(md5((to_jsonb(x) - $NEW)::text), ',' order by md5((to_jsonb(x) - $NEW)::text)), '')) from public.approvals x
  union all select 'recommendations', md5(coalesce(string_agg(md5((to_jsonb(x) - $NEW)::text), ',' order by md5((to_jsonb(x) - $NEW)::text)), '')) from public.client_recommendations x) f"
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

new_db() { # $1 = last stage to install (stage3c by default)
  local db="t_$(date +%s%N)_$RANDOM" f last="${1:-stage3c}"
  sql postgres "create database $db" >/dev/null
  run_file "$db" "$EMU" >/dev/null || { echo "emulation failed" >&2; exit 1; }
  for f in stage2a1 stage2a4b stage2a4c stage2a4c1 stage2a5a stage2a5b stage2a5d1 stage2a5d2 stage2a5d3a stage2a6a stage2a6c stage2a6e stage2b1 stage3a stage3a1 stage3b stage3c; do
    run_file "$db" "$D/${f}_deploy.sql" >/dev/null || { echo "$f failed" >&2; exit 1; }
    [ "$f" = "$last" ] && break
  done
  run_file "$db" "$HELPERS" >/dev/null || { echo "helpers failed" >&2; exit 1; }
  sql "$db" "select tests.seed()" >/dev/null
  if [ "$last" = stage3c ]; then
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


# an approved recommendation (no timing) on a second case, as approvals exist on staging
seed_approval() {
  sql "$1" "insert into public.cases (id, business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
      values ('30000000-0000-4000-8000-000000000009', tests.biz_a(), 'APPROVED-1', 'Synthetic car', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1);
    insert into public.case_messages (case_id, business_id, kind, body) values ('30000000-0000-4000-8000-000000000009', tests.biz_a(), 'PASTED_CONVERSATION', 'Prospect: hello');
    insert into public.analyses (id, case_id, business_id, version, evidence_version, evidence_manifest, prior_state, status, ai_classification, ai_proposed_message, completed_at)
      values ('40000000-0000-4000-8000-000000000009', '30000000-0000-4000-8000-000000000009', tests.biz_a(), 1, 1, '{}', 'SUBMITTED', 'COMPLETE', 'GREEN', 'Hello again.', now());
    insert into public.approvals (case_id, business_id, analysis_id, founder_id, evidence_version, approval_type, ai_classification, classification, ai_proposed_message, approved_message, deal_situation, next_action)
      values ('30000000-0000-4000-8000-000000000009', tests.biz_a(), '40000000-0000-4000-8000-000000000009', tests.founder(), 1, 'UNCHANGED', 'GREEN', 'GREEN', 'Hello again.', 'Hello again.', 'x', 'y');
    insert into public.client_recommendations (case_id, business_id, approval_id, classification, deal_situation, next_action, approved_message)
      select case_id, business_id, id, classification, deal_situation, next_action, approved_message from public.approvals where case_id = '30000000-0000-4000-8000-000000000009';
    update public.cases set workflow_state = 'CLIENT_ACTION_REQUIRED' where id = '30000000-0000-4000-8000-000000000009';" >/dev/null || { echo "approval seed failed" >&2; exit 1; }
}

echo "== Refusals (nothing may change)"
for case in "analysis spending ON|update private.ai_spend_config set enabled = true where id|spending is ON" \
            "a PENDING analysis|update public.analyses set status = 'PENDING', error = null, completed_at = null where version = 1|an analysis is in progress" \
            "a queued staged analysis|insert into private.analysis_jobs (analysis_id, case_id, business_id, stage, state) select id, case_id, business_id, 'ANALYST', 'QUEUED' from public.analyses where version = 1|an analysis is in progress"; do
  IFS='|' read -r label prep msg <<<"$case"
  db="$(new_db)"
  sql "$db" "alter table public.analyses disable trigger user; $prep; alter table public.analyses enable trigger user;" >/dev/null 2>&1 || sql "$db" "$prep" >/dev/null 2>&1 || true
  before="$(snapshot "$db")"
  out="$(run_file "$db" "$DEPLOY" || true)"
  check "$label: REFUSED, nothing changed" "grep -q \"DEPLOYMENT REFUSED (nothing changed): .*$msg\" <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"
done
db="$(new_db stage3b)"
before="$(snapshot "$db")"
out="$(run_file "$db" "$DEPLOY" || true)"
check "Stage 3C absent: REFUSED, nothing changed" "grep -q 'DEPLOYMENT REFUSED (nothing changed): Stage 3C is not installed' <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"

echo "== Deployment"
db="$(new_db)"; seed_approval "$db"
d0="$(sql "$db" "$FP")"; e0="$(sql "$db" "$FP2")"
out="$(run_file "$db" "$DEPLOY" || true)"
check "the deployment file applies in one transaction with its self-check" "! grep -q 'ERROR' <<<\"\$out\" && grep -q 'Self-check passed' <<<\"\$out\""
check "verification: all 10 rows PASS (and 0 held recommendations)" "[ \"\$(verify \"$db\" | grep -c '|PASS$')\" = 10 ] && [ \"\$(verify \"$db\" | grep -v '|PASS$')\" = 0 ]"
check "every existing row is unchanged (analyses, spending, cases, transcripts, messages, config, prices)" "[ \"\$(sql \"$db\" \"$FP\")\" = \"$d0\" ]"
check "existing businesses, approvals and recommendations unchanged apart from the new (empty or default) columns" "[ \"\$(sql \"$db\" \"$FP2\")\" = \"$e0\" ]"
check "existing businesses get Africa/Lagos; the existing recommendation has no timing and stays actionable" "[ \"\$(sql \"$db\" \"select string_agg(distinct time_zone, ',') from public.businesses\")\" = 'Africa/Lagos' ] && [ \"\$(sql \"$db\" \"select tests.login(tests.client_a()); select (public.client_get_case('30000000-0000-4000-8000-000000000009')) ->> 'status'\" | tail -1)\" = 'ACTION_REQUIRED' ]"
check "the HELD-then-reconciled history and both failed analyses are preserved" "[ \"\$(sql \"$db\" \"select count(*) from public.analyses where case_id = '30000000-0000-4000-8000-000000000003' and status = 'ERROR'\")\" = 2 ]"
check "spending stays OFF; one audit row (SCHEMA_DEPLOYED 3D)" "[ \"\$(sql \"$db\" \"select (select enabled from private.ai_spend_config where id)::text || (select details ->> 'stage' from public.audit_log order by id desc limit 1)\")\" = 'false3D' ]"
mid="$(snapshot "$db")"
again="$(run_file "$db" "$DEPLOY" || true)"
check "a second run is REFUSED and changes nothing" "grep -q 'Stage 3D is already installed' <<<\"\$again\" && [ \"\$(snapshot \"$db\")\" = \"$mid\" ]"

echo "== Rollback"
sql "$db" "update public.client_recommendations set send_condition = 'when he is back', send_time_zone = 'Africa/Lagos' where case_id = '30000000-0000-4000-8000-000000000009'" >/dev/null
before="$(snapshot "$db")"
out="$(run_file "$db" "$ROLLBACK" || true)"
check "an open recommendation with an approved sending time blocks the rollback (nothing changed)" "grep -q 'ROLLBACK REFUSED (nothing changed): a business has an open recommendation' <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"
sql "$db" "update public.client_recommendations set send_condition = null, send_time_zone = null where case_id = '30000000-0000-4000-8000-000000000009'" >/dev/null
out="$(run_file "$db" "$ROLLBACK" || true)"
check "the rollback applies; existing rows unchanged" "! grep -q 'ERROR' <<<\"\$out\" && [ \"\$(sql \"$db\" \"$FP\")\" = \"$d0\" ]"
check "after the rollback: the earlier founder_approve and client columns are back, the /4 rules gone" "[ \"\$(sql \"$db\" \"select (to_regprocedure('public.founder_approve(uuid, uuid, integer, public.classification, text, text, text, public.approval_type)') is not null)::text || (to_regprocedure('private.cd_output_problems(public.analyses, public.analysis_status, jsonb, text)') is null)::text || (position('send_date' in pg_get_function_result('public.client_list_cases()'::regprocedure)) = 0)::text\")\" = 'truetruetrue' ]"
out="$(run_file "$db" "$DEPLOY" || true)"
check "Stage 3D can be deployed again after a rollback" "grep -q 'Self-check passed' <<<\"\$out\""


echo "== 3D-2: an earlier WAIT released without a time"
sql "$db" "update public.analyses set output = '{\"contract_version\": \"rre-analysis/3\", \"recommendation\": {\"next_action\": {\"type\": \"WAIT\", \"text\": \"Wait.\"}}}' where id = '40000000-0000-4000-8000-000000000009'" >/dev/null
check "it is held: the business sees UNDER_REVIEW and no message; verification counts 1" "[ \"\$(sql \"$db\" \"select tests.login(tests.client_a()); select coalesce((public.client_get_case('30000000-0000-4000-8000-000000000009')) ->> 'approved_message', 'none') || ':' || ((public.client_get_case('30000000-0000-4000-8000-000000000009')) ->> 'status')\" | tail -1)\" = 'none:UNDER_REVIEW' ] && [ \"\$(verify \"$db\" | tail -1)\" = 1 ]"
before="$(snapshot "$db")"
out="$(run_file "$db" "$ROLLBACK" || true)"
check "a held recommendation blocks the rollback (it would read \"send now\" again; nothing changed)" "grep -q 'ROLLBACK REFUSED (nothing changed): an earlier WAIT recommendation is held' <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"

echo "== $pass passed, $fail failed"
[ "$fail" = 0 ]
