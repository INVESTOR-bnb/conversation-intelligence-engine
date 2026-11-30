#!/usr/bin/env bash
# Builds supabase/deploy/stage3a_deploy.sql: the Stage 3A migration (screenshot intelligence), byte-for-byte, wrapped
# in ONE transaction with a preflight and a post-install self-check. Run with --check to verify the committed file.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$HERE/deploy/stage3a_deploy.sql"
MIGRATION=20261202120000_stage3a_screenshot_extraction.sql

generate() {
  local hash; hash="$(sha256sum "$HERE/migrations/$MIGRATION" | cut -d' ' -f1)"
  cat <<HEADER
-- ===================================================================
-- REVENUE RECOVERY ENGINE — STAGE 3A DEPLOYMENT (single transaction)
-- GENERATED FILE — do not edit. Rebuild: supabase/scripts/build-deploy-3a.sh
--
-- Run ONCE in the Supabase SQL Editor of the STAGING project, as one query, ONLY after separate approval.
-- Adds screenshot intelligence (Revision 2): privacy gate (businesses.data_class, processor approvals — none
-- approved), screenshot ownership, extraction jobs and checkpoints, separate extraction spending (OFF, USD 0),
-- provider-wide lease and request scheduling shared with the analysis, immutable transcripts with an atomic
-- confirmation, evidence manifest v3, and the analysis refusals TRANSCRIPT_NOT_CONFIRMED / PROCESSOR_NOT_APPROVED.
-- AFTER IT: the founder must classify the synthetic test business (founder_set_business_data_class … 'SYNTHETIC')
-- before its next analysis — every existing business starts UNCLASSIFIED and is refused (fail closed).
-- Deploy the analyze-case function (Stage 3A code) only AFTER this file; the function needs the lease functions.
-- All-or-nothing. Contains no credentials. Refuses, changing nothing, if already applied or a prerequisite is missing.
-- Undo: deploy/stage3a_rollback.sql (keeps every transcript, message, analysis and refusal).
-- Check: deploy/stage3a_verify.sql.
--
-- Source migration (sha256):
--   $MIGRATION  $hash
-- ===================================================================

begin;

HEADER
  cat "$HERE/deploy/parts-3a/10_preflight.sql"
  echo
  echo "-- >>>>>>>>>>>>>>>>>>>> BEGIN MIGRATION $MIGRATION >>>>>>>>>>>>>>>>>>>>"
  cat "$HERE/migrations/$MIGRATION"
  echo "-- <<<<<<<<<<<<<<<<<<<< END MIGRATION $MIGRATION <<<<<<<<<<<<<<<<<<<<"
  echo
  cat "$HERE/deploy/parts-3a/90_postcheck.sql"
  echo
  echo "insert into public.audit_log (actor, actor_role, action, details)"
  echo "values (null, 'SYSTEM', 'SCHEMA_DEPLOYED', jsonb_build_object('stage', '3A', 'migrations', jsonb_build_array("
  echo "  jsonb_build_object('file', '$MIGRATION', 'sha256', '$hash'))));"
  echo
  echo "commit;"
  echo "-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run."
}

if [ "${1:-}" = "--check" ]; then
  if diff -q <(generate) "$OUT" >/dev/null; then echo "deploy file is up to date"; else echo "deploy file is OUT OF DATE: run supabase/scripts/build-deploy-3a.sh"; exit 1; fi
else
  generate > "$OUT"; echo "wrote $OUT"
fi
