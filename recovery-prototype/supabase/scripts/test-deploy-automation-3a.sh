#!/usr/bin/env bash
# Offline rehearsal of the controlled Stage 3A deployment (supabase/scripts/stage3a-deploy.mjs) against a throwaway
# local PostgreSQL in the PRE-Stage-3A state of staging (every migration except Stage 3A, synthetic data shaped like
# run 75: three businesses, an invited sandbox account, a completed analysis, VER-C-COMPLEX, analysis spending ON). The Management API, the
# Supabase CLI and the functions gateway are local fakes (tests/pipeline/stage3aDeploy.spec.ts); the read-only token
# runs every check inside read-only transactions as a read-only role. Each scenario uses a fresh copy of the database.
# No network, no credential, no provider.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$(cd "$HERE/.." && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PORT="${PGPORT_TEST:-54351}"
WORK="$(mktemp -d)"
RUNAS=()
if [ "$(id -u)" = "0" ]; then RUNAS=(runuser -u postgres --); chown postgres "$WORK"; fi
cleanup() { "${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${RUNAS[@]}" "$PGBIN/initdb" -D "$WORK/data" -U postgres -A trust >/dev/null
"${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses='' -c max_connections=80" -w start >/dev/null
P=("$PGBIN/psql" -h "$WORK" -p "$PORT" -U postgres -X -q -v ON_ERROR_STOP=1)
"${P[@]}" -d postgres -c "create database base" >/dev/null
load() { "${P[@]}" -d base < "$1" >/dev/null || { echo "failed: $1"; exit 1; }; }
load "$HERE/tests/local/00_supabase_emulation.sql"
for f in "$HERE"/migrations/*.sql; do case "$f" in *_stage3a_*|*_stage3a1_*|*_stage3b_*|*_stage3c_*|*_stage3d_*) continue;; esac; load "$f"; done
load "$HERE/tests/local/01_test_helpers.sql"
"${P[@]}" -d base >/dev/null <<'SQL'
select tests.seed();
-- shaped like staging at run 75 (synthetic): analysis spending ON, a completed analysis, VER-C-COMPLEX, three businesses
update private.ai_spend_config set enabled = true, budget_usd = 3, stop_at_usd = 3 where id;
insert into public.businesses (id, name) values ('10000000-0000-4000-8000-0000000000c3', 'Tester');
select tests.case_in_review(tests.client_a());
insert into public.cases (business_id, reference, product_service, lead_source, conversation_source, idempotency_key, workflow_state, evidence_version)
values (tests.biz_a(), 'VER-C-COMPLEX', 'Synthetic terrace', 'Referral', 'SCREENSHOTS', gen_random_uuid(), 'SUBMITTED', 1),
       (tests.biz_b(), 'B-TEXT-1', 'Synthetic course', 'Referral', 'TEXT', gen_random_uuid(), 'SUBMITTED', 1);
insert into public.case_messages (case_id, business_id, kind, body)
select id, business_id, 'PASTED_CONVERSATION', 'Prospect: synthetic conversation of ' || reference from public.cases where reference in ('VER-C-COMPLEX', 'B-TEXT-1');
insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
select id, business_id, p, format('%s/%s/%s-%s.png', business_id, id, p, repeat(p::text, 64)), 'image/png', 1000, repeat(p::text, 64), tests.client_a()
from public.cases, unnest(array[1, 2]) p where reference = 'VER-C-COMPLEX';
-- the invited synthetic sandbox account: confirmed, password set, signed in once, in NO business yet
insert into auth.users (id, email, email_confirmed_at, last_sign_in_at, encrypted_password)
values ('00000000-0000-4000-8000-0000000005a5', 'sandbox@synthetic.test', now(), now(), 'x');
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'rre_readonly_probe') then
    create role rre_readonly_probe nologin bypassrls; grant pg_read_all_data to rre_readonly_probe;
  end if;
end $$;
SQL
cd "$APP"
REHEARSAL_PGHOST="$WORK" REHEARSAL_PGPORT="$PORT" REHEARSAL_PSQL="$PGBIN/psql" npx playwright test --config playwright.pipeline.config.ts tests/pipeline/stage3aDeploy.spec.ts "$@"
