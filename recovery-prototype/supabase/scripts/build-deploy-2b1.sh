#!/usr/bin/env bash
# Builds supabase/deploy/stage2b1_deploy.sql: the Stage 2B-1 migration (seller-placeholder guard),
# byte-for-byte, wrapped in ONE transaction with a preflight and a post-install self-check.
# Run with --check to verify the committed file is up to date.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$HERE/deploy/stage2b1_deploy.sql"
MIGRATION=20261129120000_stage2b1_seller_slot_guard.sql

generate() {
  local hash; hash="$(sha256sum "$HERE/migrations/$MIGRATION" | cut -d' ' -f1)"
  cat <<HEADER
-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 2B-1 DEPLOYMENT (single transaction)
-- GENERATED FILE — do not edit. Rebuild: supabase/scripts/build-deploy-2b1.sh
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query.
-- Adds TWO CHECK constraints so that no approval or business-facing recommendation can
-- contain a seller-fill placeholder such as "[SELLER: inspection address]":
--   public.approvals.approvals_no_seller_slot
--   public.client_recommendations.client_recommendations_no_seller_slot
-- Changes no function, policy, privilege, trigger, setting, spending value or record
-- (the self-check proves it), except one audit-log entry recording this deployment.
-- All-or-nothing. Contains no credentials. Refuses, changing nothing, if any existing
-- record contains a placeholder or if the guard already exists.
-- Undo: deploy/stage2b1_rollback.sql. Check: deploy/stage2b1_verify.sql.
--
-- Source migration (sha256):
--   $MIGRATION  $hash
-- ===================================================================

begin;

HEADER
  cat "$HERE/deploy/parts-2b1/10_preflight.sql"
  echo
  echo "-- >>>>>>>>>>>>>>>>>>>> BEGIN MIGRATION $MIGRATION >>>>>>>>>>>>>>>>>>>>"
  cat "$HERE/migrations/$MIGRATION"
  echo "-- <<<<<<<<<<<<<<<<<<<< END MIGRATION $MIGRATION <<<<<<<<<<<<<<<<<<<<"
  echo
  cat "$HERE/deploy/parts-2b1/90_postcheck.sql"
  echo
  echo "insert into public.audit_log (actor, actor_role, action, details)"
  echo "values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '2B-1', 'migrations', jsonb_build_array("
  echo "  jsonb_build_object('file', '$MIGRATION', 'sha256', '$hash'))));"
  echo
  echo "commit;"
  echo "-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run."
}

if [ "${1:-}" = "--check" ]; then
  if diff -q <(generate) "$OUT" >/dev/null; then echo "deploy file is up to date"; else echo "deploy file is OUT OF DATE: run supabase/scripts/build-deploy-2b1.sh"; exit 1; fi
else
  generate > "$OUT"; echo "wrote $OUT"
fi
