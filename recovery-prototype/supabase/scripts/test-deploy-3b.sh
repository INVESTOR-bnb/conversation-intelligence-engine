#!/usr/bin/env bash
# Tests the Stage 3B deployment (Buyer Decision Intelligence contract), its verification and its rollback against
# throwaway local PostgreSQL databases that first get Stage 2A-1 … 3A-1 through their deployment files, with synthetic
# data shaped like staging: a confirmed screenshot transcript, a rejected baseline analysis (ERROR, settled spend).
# No network, no secrets, no AI.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
D="$HERE/deploy"
DEPLOY="$D/stage3b_deploy.sql"; VERIFY="$D/stage3b_verify.sql"; ROLLBACK="$D/stage3b_rollback.sql"
EMULATION="$HERE/tests/local/00_supabase_emulation.sql"; HELPERS="$HERE/tests/local/01_test_helpers.sql"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PORT="${PGPORT_TEST:-54351}"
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
# every data row except the audit log (the deployment adds exactly one audit row)
data() { "${RUNAS[@]}" "$PGBIN/pg_dump" -h "$WORK" -p "$PORT" -U postgres --data-only --exclude-table=public.audit_log "$1" | grep -v '^\\restrict\|^\\unrestrict\|^--' | md5sum | cut -d' ' -f1; }
verify() { "${PSQL[@]}" -d "$1" -At -F '|' < "$VERIFY" 2>/dev/null; }
pass=0; fail=0
check() { if eval "$2"; then pass=$((pass + 1)); echo "PASS  $1"; else fail=$((fail + 1)); echo "FAIL  $1"; fi; }

EMU="$WORK/emulation.sql"
sed 's/^create role \(anon\|authenticated\|service_role\) \(.*\);$/do $r$ begin create role \1 \2; exception when duplicate_object then null; end $r$;/' "$EMULATION" > "$EMU"

new_db() { # $1 = last stage to install (stage3a1 by default)
  local db="t_$(date +%s%N)_$RANDOM" f last="${1:-stage3a1}"
  sql postgres "create database $db" >/dev/null
  run_file "$db" "$EMU" >/dev/null || { echo "emulation failed" >&2; exit 1; }
  for f in stage2a1 stage2a4b stage2a4c stage2a4c1 stage2a5a stage2a5b stage2a5d1 stage2a5d2 stage2a5d3a stage2a6a stage2a6c stage2a6e stage2b1 stage3a stage3a1; do
    run_file "$db" "$D/${f}_deploy.sql" >/dev/null || { echo "$f failed" >&2; exit 1; }
    [ "$f" = "$last" ] && break
  done
  run_file "$db" "$HELPERS" >/dev/null || { echo "helpers failed" >&2; exit 1; }
  sql "$db" "select tests.seed()" >/dev/null
  if [ "$last" = stage3a1 ]; then
    # a confirmed screenshot transcript and a rejected baseline analysis with settled spend, like HOSTED-P1-P4-001
    sql "$db" "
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
      update public.analyses set status = 'ERROR', error = 'REJECTED by analysis contract rre-analysis/1: hypotheses[1] is not directly supported by a quoted prospect statement; label it HYPOTHESIS', completed_at = now()
       where case_id = '30000000-0000-4000-8000-000000000003';
      update public.cases set workflow_state = 'SUBMITTED' where id = '30000000-0000-4000-8000-000000000003';
      update private.ai_spend_config set enabled = false where id;
      update private.extraction_spend_config set enabled = false where id = 1;" >/dev/null || { echo "seed failed" >&2; exit 1; }
  fi
  echo "$db"
}

echo "== Refusals (nothing may change)"
for case in "analysis spending ON|update private.ai_spend_config set enabled = true where id|analysis spending is ON" \
            "extraction spending ON|update private.extraction_spend_config set enabled = true where id = 1|screenshot extraction spending is ON" \
            "a PENDING analysis|update public.analyses set status = 'PENDING', error = null, completed_at = null|an analysis is in progress" \
            "an ANALYZING case|update public.cases set workflow_state = 'ANALYZING' where reference = 'HOSTED-REHEARSAL'|an analysis is in progress" \
            "an unsettled (HELD) reservation|set session_replication_role = replica; insert into private.ai_spend_ledger (analysis_id, case_id, business_id, founder_id, analyst_model, reviewer_model, analyst_input_bound, analyst_max_output, reviewer_input_bound, reviewer_max_output, analyst_in_price, analyst_out_price, reviewer_in_price, reviewer_out_price, reserved_usd, status) select id, case_id, business_id, tests.founder(), 'kimi-k3', 'kimi-k3', 1000, 8000, 1000, 8000, 3, 15, 3, 15, 0.4407, 'HELD' from public.analyses limit 1|an analysis is in progress"; do
  IFS='|' read -r label prep msg <<<"$case"
  db="$(new_db)"
  sql "$db" "alter table public.analyses disable trigger user; alter table public.cases disable trigger user; $prep; alter table public.analyses enable trigger user; alter table public.cases enable trigger user;" >/dev/null 2>&1 || sql "$db" "$prep" >/dev/null 2>&1 || true
  before="$(snapshot "$db")"
  out="$(run_file "$db" "$DEPLOY" || true)"
  check "$label: REFUSED, nothing changed" "grep -q \"DEPLOYMENT REFUSED (nothing changed): .*$msg\" <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"
done
db="$(new_db stage3a)"
before="$(snapshot "$db")"
out="$(run_file "$db" "$DEPLOY" || true)"
check "Stage 3A-1 absent: REFUSED, nothing changed" "grep -q 'DEPLOYMENT REFUSED (nothing changed): Stage 3A-1 is not installed' <<<\"\$out\" && [ \"\$(snapshot \"$db\")\" = \"$before\" ]"

echo "== Deployment"
db="$(new_db)"
d0="$(data "$db")"
audit0="$(sql "$db" "select count(*) from public.audit_log")"
out="$(run_file "$db" "$DEPLOY" || true)"
check "the deployment file applies in one transaction with its self-check" "! grep -q 'ERROR' <<<\"\$out\" && grep -q 'Self-check passed' <<<\"\$out\""
check "verification: every row PASS" "[ \"\$(verify \"$db\" | grep -vc '|PASS$')\" = 0 ] && [ \"\$(verify \"$db\" | grep -c '|PASS$')\" = 5 ]"
check "every existing data row is unchanged (transcripts, messages, analyses incl. the rejected baseline, spending, cases, checkpoints)" "[ \"\$(data \"$db\")\" = \"$d0\" ]"
check "exactly one audit row added (SCHEMA_DEPLOYED 3B)" "[ \"\$(sql \"$db\" \"select count(*) from public.audit_log\")\" = \"$((audit0 + 1))\" ] && [ \"\$(sql \"$db\" \"select details ->> 'stage' from public.audit_log order by at desc limit 1\")\" = '3B' ]"
check "the rejected baseline analysis is untouched" "[ \"\$(sql \"$db\" \"select status || ':' || left(error, 44) from public.analyses where case_id = '30000000-0000-4000-8000-000000000003'\")\" = 'ERROR:REJECTED by analysis contract rre-analysis/1' ]"
check "the confirmed transcript message keeps its old header (immutable history)" "[ \"\$(sql \"$db\" \"select count(*) from public.case_messages where origin = 'CONFIRMED_TRANSCRIPT' and body like '%confirmed by the founder%'\")\" = 0 ]"
check "spending stays OFF" "[ \"\$(sql \"$db\" \"select (select enabled from private.ai_spend_config where id)::text || (select enabled from private.extraction_spend_config where id = 1)::text\")\" = 'falsefalse' ]"
mid="$(snapshot "$db")"
again="$(run_file "$db" "$DEPLOY" || true)"
check "a second run is REFUSED and changes nothing" "grep -q 'Stage 3B is already installed' <<<\"\$again\" && [ \"\$(snapshot \"$db\")\" = \"$mid\" ]"

echo "== Rollback"
out="$(run_file "$db" "$ROLLBACK" || true)"
check "the rollback applies; data rows unchanged" "! grep -q 'ERROR' <<<\"\$out\" && [ \"\$(data \"$db\")\" = \"$d0\" ]"
check "after the rollback the 2A contract is back under its name, the 3B functions are gone" "[ \"\$(sql \"$db\" \"select (to_regprocedure('private.analysis_output_problems_2a(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)') is null)::text || (to_regprocedure('private.bdi_output_problems(public.analyses, public.analysis_status, jsonb)') is null)::text || (to_regprocedure('private.analysis_output_problems(public.analyses, public.analysis_status, jsonb, public.classification, text, jsonb)') is not null)::text\")\" = 'truetruetrue' ]"

echo "== $pass passed, $fail failed"
[ "$fail" = 0 ]
