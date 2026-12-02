#!/usr/bin/env bash
# Stage 3C — deploys the analysis-worker Edge Function CODE to the Supabase STAGING project. Never runs on its own, never
# touches the database, spending or any setting, never writes a key.
#
# The worker is called only by the database (pg_net kick / pg_cron sweep), which carries no user session, so it is
# deployed with the platform JWT check OFF (verify_jwt = false, set for THIS function only in the throwaway project's
# config). Its own gate is a fresh single-use token created by the database for each kick (only its SHA-256 is stored,
# 3-minute expiry, redeemed exactly once); a request without one is refused (401) before anything else happens.
# analyze-case keeps its JWT check ON (deploy-analyze-case-2a6d.sh).
#
# Before anything is sent it checks, and refuses (exit 2) otherwise: the development branch, a clean checkout, Stage 3C
# present; interactively equal to the pushed branch, non-interactively exactly $GITHUB_SHA; the function code passes the
# source guard; the project reference confirmed; the access token shaped like a Supabase access token. It deploys ONLY
# analysis-worker (never every function, never --prune), bundled by Supabase (--use-api), from a throwaway directory. The
# token is passed only in the CLI's environment.
#
# Non-interactive mode (GitHub Actions only): RRE_NONINTERACTIVE=1 with CONFIRM_PROJECT_REF and SUPABASE_ACCESS_TOKEN.
set -euo pipefail

REF=aqwdwswpmbnzmkvyuqil
BRANCH=claude/revenue-recovery-engine-stage-1-8xg8vf
CLI=supabase@2.117.0
FN=analysis-worker

refuse() { echo "REFUSED (nothing deployed): $*" >&2; exit 2; }
[ "$#" = 0 ] || refuse "no options are accepted"
noninteractive=0
[ "${RRE_NONINTERACTIVE:-}" = 1 ] && noninteractive=1

[ -f "supabase/functions/$FN/index.ts" ] && [ -f supabase/functions/_shared/edge/workerHandler.ts ] || refuse "run this from recovery-prototype/ (Stage 3C code required)"
[ "$(git rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] || refuse "the checkout is not on $BRANCH"
[ -z "$(git status --porcelain)" ] || refuse "the checkout has uncommitted or untracked changes"
if [ "$noninteractive" = 1 ]; then
  [ -n "${GITHUB_SHA:-}" ] && [ "$(git rev-parse HEAD)" = "$GITHUB_SHA" ] || refuse "non-interactive mode: the checkout is not the commit this workflow run was started for"
else
  git fetch -q origin "$BRANCH" || refuse "could not fetch $BRANCH to compare"
  [ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$BRANCH")" ] || refuse "the checkout differs from the pushed branch (run: git pull --ff-only)"
fi
grep -q "x-rre-worker-token" supabase/functions/_shared/edge/workerHandler.ts || refuse "the worker's token gate is missing"
node supabase/scripts/function-source-guard.mjs supabase/functions >&2 || refuse "the function code failed the source guard (listed above)"

work="$(mktemp -d)"
token=''
trap 'token=""; rm -rf "$work"' EXIT
echo "Function:   $FN"
echo "Code:       this branch's code ($(git rev-parse --short HEAD))"
echo "Project:    $REF  (Supabase STAGING — the only project this script deploys to)"
echo "Settings:   UNCHANGED; platform JWT check OFF for this function only (single-use database token required); spending untouched"
if [ "$noninteractive" = 1 ]; then
  typed="${CONFIRM_PROJECT_REF:-}"
  token="${SUPABASE_ACCESS_TOKEN:-}"
else
  read -r -p "Type the project reference to confirm: " typed
fi
[ "$typed" = "$REF" ] || refuse "the project reference was not confirmed"
[ "$noninteractive" = 1 ] || { read -rs -p "Supabase access token (hidden): " token; echo; }
[[ "$token" =~ ^sbp_[A-Za-z0-9_]{20,}$ ]] || { token=''; refuse "that is not a Supabase personal access token (sbp_…)"; }

(cd "$work" && npx --yes "$CLI" init </dev/null >/dev/null) || refuse "the Supabase CLI could not prepare a project directory"
mkdir -p "$work/supabase/functions"
cp -R "supabase/functions/$FN" supabase/functions/_shared "$work/supabase/functions/"
printf '\n[functions.%s]\nverify_jwt = false\n' "$FN" >> "$work/supabase/config.toml"

cli() { SUPABASE_ACCESS_TOKEN="$token" npx --yes "$CLI" "$@" --project-ref "$REF" --workdir "$work"; }
echo "== Deploying $FN to $REF"
cli functions deploy "$FN" --use-api || { echo "DEPLOY FAILED: nothing else was changed. Send this output." >&2; exit 1; }
echo "Done: $FN deployed to $REF ($(git rev-parse --short HEAD)). Settings untouched. It does nothing until the database schedules kicks (deploy/stage3c_schedule.sql)."
