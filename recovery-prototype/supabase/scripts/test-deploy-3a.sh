#!/usr/bin/env bash
# Tests the Stage 3A deployment (screenshot intelligence), its verification and its rollback against throwaway local
# PostgreSQL databases that first get Stage 2A-1 … 2B-1 through their deployment files. No network, no secrets, no AI.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
D="$HERE/deploy"
DEPLOY="$D/stage3a_deploy.sql"; VERIFY="$D/stage3a_verify.sql"; ROLLBACK="$D/stage3a_rollback.sql"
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
overall() { "${PSQL[@]}" -d "$1" -At -F '|' < "$VERIFY" 2>/dev/null | awk -F'|' '$2=="OVERALL"{print $3" ("$4")"}'; }
pass=0; fail=0
check() { if eval "$2"; then pass=$((pass + 1)); echo "PASS  $1"; else fail=$((fail + 1)); echo "FAIL  $1"; fi; }

EMU="$WORK/emulation.sql"
sed 's/^create role \(anon\|authenticated\|service_role\) \(.*\);$/do $r$ begin create role \1 \2; exception when duplicate_object then null; end $r$;/' "$EMULATION" > "$EMU"

new_db() {
  local db="t_$(date +%s%N)_$RANDOM" f
  sql postgres "create database $db" >/dev/null
  run_file "$db" "$EMU" >/dev/null || { echo "emulation failed" >&2; exit 1; }
  for f in stage2a1 stage2a4b stage2a4c stage2a4c1 stage2a5a stage2a5b stage2a5d1 stage2a5d2 stage2a5d3a stage2a6a stage2a6c stage2a6e stage2b1; do
    run_file "$db" "$D/${f}_deploy.sql" >/dev/null || { echo "$f failed" >&2; exit 1; }
  done
  run_file "$db" "$HELPERS" >/dev/null || { echo "helpers failed" >&2; exit 1; }
  # synthetic data before Stage 3A: two businesses, a TEXT case and a SCREENSHOTS case, both submitted
  sql "$db" "select tests.seed();
    insert into public.cases (id, business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
    values ('30000000-0000-4000-8000-000000000001', tests.biz_a(), 'DEP-TXT', 'Synthetic', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1),
           ('30000000-0000-4000-8000-000000000002', tests.biz_a(), 'DEP-SHOT', 'Synthetic', 'Referral', 'SCREENSHOTS', gen_random_uuid(), 'SUBMITTED', 1);
    insert into public.case_messages (case_id, business_id, kind, body) values ('30000000-0000-4000-8000-000000000001', tests.biz_a(), 'PASTED_CONVERSATION', 'Customer: is it still available? Seller: yes.');
    insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256)
    values ('30000000-0000-4000-8000-000000000002', tests.biz_a(), 1, tests.biz_a() || '/30000000-0000-4000-8000-000000000002/1-' || repeat('a', 64) || '.png', 'image/png', 100, repeat('a', 64));" >/dev/null
  echo "$db"
}
as_founder() { echo "select tests.login(tests.founder()); $1"; }

echo "== Stage 3A deployment"
db="$(new_db)"
before="$(snapshot "$db")"
out="$(run_file "$db" "$DEPLOY" || true)"
check "the deployment file applies in one transaction" "! grep -q 'ERROR' <<<\"\$out\""
check "verification: PASS (10 pass, 0 fail)" "[[ \"\$(overall \"$db\")\" == 'PASS (10 pass, 0 fail)' ]]"
check "existing businesses start UNCLASSIFIED; existing messages BUSINESS-origin" "[ \"\$(sql \"$db\" \"select count(*) from public.businesses where data_class <> 'UNCLASSIFIED'\")\" = 0 ] && [ \"\$(sql \"$db\" \"select count(*) from public.case_messages where origin <> 'BUSINESS'\")\" = 0 ]"
mid="$(snapshot "$db")"
again="$(run_file "$db" "$DEPLOY" || true)"
check "a second run is REFUSED and changes nothing" "grep -q 'DEPLOYMENT REFUSED' <<<\"\$again\" && [ \"\$(snapshot \"$db\")\" = \"$mid\" ]"

echo "== Behaviour after the deployment"
r="$(sql "$db" "$(as_founder "select public.founder_start_analysis('30000000-0000-4000-8000-000000000001');")" || true)"
check "UNCLASSIFIED business: analysis refused PROCESSOR_NOT_APPROVED (fail closed until the founder classifies it)" "grep -q 'PROCESSOR_NOT_APPROVED' <<<\"\$r\""
sql "$db" "$(as_founder "select public.founder_set_business_data_class(tests.biz_a(), 'SYNTHETIC');")" >/dev/null
r="$(sql "$db" "$(as_founder "select public.founder_start_analysis('30000000-0000-4000-8000-000000000002');")" || true)"
check "screenshot case without a confirmed transcript: TRANSCRIPT_NOT_CONFIRMED" "grep -q 'TRANSCRIPT_NOT_CONFIRMED' <<<\"\$r\""
sql "$db" "$(as_founder "select public.founder_start_analysis('30000000-0000-4000-8000-000000000001');")" >/dev/null
r="$(sql "$db" "select evidence_manifest ->> 'manifest_version' from public.analyses where case_id = '30000000-0000-4000-8000-000000000001'")"
check "TEXT case after classification: analysed from manifest v2 (unchanged)" "[ \"\$r\" = 2 ]"
# a confirmed transcript for the screenshot case (draft fixture, confirmed by the business member)
sql "$db" "insert into public.case_transcripts (case_id, business_id, version, status_at_creation, transcript, sha256)
  select '30000000-0000-4000-8000-000000000002', tests.biz_a(), 1, 'DRAFT', t, encode(sha256(convert_to(t::text, 'UTF8')), 'hex')
  from (select '{\"schema\":\"rre-transcript/1\",\"messages\":[{\"seq\":1,\"speaker\":\"PROSPECT\",\"kind\":\"TEXT\",\"text\":\"Is it available?\",\"flags\":[]}]}'::jsonb t) x;" >/dev/null
sha="$(sql "$db" "select sha256 from public.case_transcripts where version = 1 and case_id = '30000000-0000-4000-8000-000000000002'")"
sql "$db" "select tests.login(tests.client_a()); select public.client_confirm_transcript('30000000-0000-4000-8000-000000000002', 1, '$sha');" >/dev/null
check "the business confirms: head + transcript message written" "[ \"\$(sql \"$db\" \"select count(*) from public.case_transcript_heads\")\" = 1 ]"

echo "== Rollback"
counts="$(sql "$db" "select (select count(*) from public.case_transcripts) || '/' || (select count(*) from public.case_transcript_heads) || '/' || (select count(*) from public.case_messages) || '/' || (select count(*) from public.analyses)")"
out="$(run_file "$db" "$ROLLBACK" || true)"
check "the rollback applies" "! grep -q 'ERROR' <<<\"\$out\""
check "transcripts, heads, messages and analyses are all kept" "[ \"\$(sql \"$db\" \"select (select count(*) from public.case_transcripts) || '/' || (select count(*) from public.case_transcript_heads) || '/' || (select count(*) from public.case_messages) || '/' || (select count(*) from public.analyses)\")\" = \"$counts\" ]"
r="$(sql "$db" "$(as_founder "select public.founder_request_extraction('30000000-0000-4000-8000-000000000002', gen_random_uuid());")" || true)"
check "extraction is withdrawn after the rollback" "grep -qi 'permission denied' <<<\"\$r\""
sql "$db" "insert into public.cases (id, business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
  values ('30000000-0000-4000-8000-000000000003', tests.biz_a(), 'DEP-SHOT2', 'Synthetic', 'Referral', 'SCREENSHOTS', gen_random_uuid(), 'SUBMITTED', 1);
  insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256)
  values ('30000000-0000-4000-8000-000000000003', tests.biz_a(), 1, tests.biz_a() || '/30000000-0000-4000-8000-000000000003/1-' || repeat('b', 64) || '.png', 'image/png', 100, repeat('b', 64));" >/dev/null
r="$(sql "$db" "$(as_founder "select public.founder_start_analysis('30000000-0000-4000-8000-000000000003');")" || true)"
check "after the rollback an unconfirmed screenshot case is STILL refused (TRANSCRIPT_NOT_CONFIRMED)" "grep -q 'TRANSCRIPT_NOT_CONFIRMED' <<<\"\$r\""
r="$(sql "$db" "select tests.login(tests.client_a()); select public.client_transcript_state('30000000-0000-4000-8000-000000000002') ->> 'confirmed' is not null;" || true)"
check "the business can still read its confirmed transcript" "grep -qx 't' <<<\"\$(tail -1 <<<\"\$r\")\""
again="$(run_file "$db" "$ROLLBACK" || true)"
check "a second rollback is REFUSED" "grep -q 'ROLLBACK REFUSED' <<<\"\$again\""

echo "== Refusals before the deployment"
db2="$(new_db)"
sql "$db2" "insert into public.analyses (case_id, business_id, version, evidence_version, evidence_manifest, prior_state)
  values ('30000000-0000-4000-8000-000000000001', tests.biz_a(), 1, 1, '{}'::jsonb, 'SUBMITTED');" >/dev/null
b2="$(snapshot "$db2")"
out="$(run_file "$db2" "$DEPLOY" || true)"
check "an analysis in progress: REFUSED, nothing changed" "grep -q 'an analysis is in progress' <<<\"\$out\" && [ \"\$(snapshot \"$db2\")\" = \"$b2\" ]"
db3="$(sql postgres "select 't3_' || floor(random()*1e9)::text")"; sql postgres "create database $db3" >/dev/null; run_file "$db3" "$EMU" >/dev/null
out="$(run_file "$db3" "$DEPLOY" || true)"
check "prerequisites missing: REFUSED" "grep -q 'prerequisite' <<<\"\$out\""

echo "== $pass passed, $fail failed"
[ "$fail" = 0 ]
