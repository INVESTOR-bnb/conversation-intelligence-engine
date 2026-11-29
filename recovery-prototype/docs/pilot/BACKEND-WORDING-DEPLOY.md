# Backend deployment readiness — rejected-recommendation wording only (for independent review)

**Status:** prepared, NOT deployed. Requires the founder's separate approval (and the `staging-paid` environment approval).

## What changes
Exactly one string in the `analyze-case` Edge Function (`supabase/functions/_shared/analysis-pipeline/pipeline.ts`,
`REJECTED_RECOMMENDATION.next_action.text`), plus its comment. Full function diff from the live backend (`75c8102`):
- old: "No contact. The independent adversarial review rejected the original recommendation, so its contact instructions
  and draft message were removed. See the review before deciding anything."
- new: "Draft withheld: the independent review rejected the recommended message, so it and its contact instructions were
  removed. This is not a decision about the prospect: see the review, then write a verified message, leave the case
  pending, or choose RED only if the evidence shows the prospect should not be contacted."

Effect: only analyses created after the deploy whose review rejects the recommendation store the new text. Stored
analyses (including VER-B-MEDIUM) are not rewritten; the deployed frontend already displays the new wording for them.

Unchanged (no file changed between `75c8102` and the deploy commit): analyst and reviewer prompts (`prompts.ts`, version
`rre-6l-analyst-v8.1+reviewer-v7.1`), model (`kimi-k3`), timeouts (analyst 80 s, reviewer 45 s, reserve 35 s, run 130 s;
`handler.ts`), the database contract and every migration, RLS, the platform JWT check, spending limits.

## How it is deployed: target `paid-function-deploy` (new, code-only)
`paid-activate`, the only previous way to deploy the function, also rewrites the Kimi settings, re-runs the spending
activation and may create a synthetic case, so it is not used. `paid-function-deploy`:
1. `paid-gate` (no secret): manual dispatch, this branch, `expected_sha` = branch head, protected environment.
2. `paid-staging` waits for the founder's approval of the `staging-paid` environment.
3. **Snapshot (read-only); refuses before anything is deployed unless:** the deployed function is the reviewed version;
   the **complete analyst and reviewer prompt text** of this commit (every literal text fragment of `prompts.ts`: both
   system prompts, the security preamble, the evidence wrappers and the task lines, about 13,700 characters) is present
   byte for byte in the code deployed now; model `kimi-k3`, timeouts 80/45/35 s and the 130 s run deadline (code default
   and cap 130000 ms; function setting `ANALYZE_DEADLINE_MS` unset or exactly 130000) are in place; no analysis is in
   progress (no PENDING analysis, no ANALYZING case, no RESERVED or HELD reservation). It then records the function
   version, a digest of the function settings, the spending state, and a **full-row fingerprint of every table in the
   `public` and `private` schemas** (per table: row count and an md5 over the md5 of each complete row, all columns).
4. **Deploy:** `deploy-analyze-case-2a6d.sh` — only `analyze-case`, JWT check ON, settings untouched.
5. **Verify (read-only):** new function version; the same prompt text, model, timeouts and deadline checks on the newly
   deployed code; the deployed rejected-recommendation wording equals the checked-out commit's; settings digest, spending
   state and every table fingerprint identical to the snapshot; a request without credentials is refused by the
   platform. No provider call, no analysis.

What the fingerprint does and does not cover: every row and every column of every base table in `public` and `private`
(cases, messages, screenshots, analyses, approvals, recommendations, restrictions, outcomes, notes, audit log,
businesses, members, spending configuration, prices, ledger). Not covered: Supabase's own `auth` and `storage` schemas
(sign-ins write there) and the function's code itself (checked separately above). Prompt check limit: it compares the
literal text of `prompts.ts`, not the code between the literals; `prompts.ts` is byte-identical between `75c8102` and
the deploy commit (git), and its text is proven identical to the deployed code before the deploy.

Concurrency: during the run (about 2 minutes after the environment approval) nobody may submit a case, approve, release,
analyse, record an outcome or change settings. Any such write changes a fingerprint, and the verification FAILS (a false
alarm, not damage). Viewing pages and signing in write nothing in these schemas. An analysis already running stops the
run before the deploy.
If step 5 fails after step 4, the code is deployed but nothing else was changed: report it and decide on rollback.

## Rollback (separate approval)
Commit a revert of the wording in `pipeline.ts` to the `75c8102` text, push, and run `paid-function-deploy` with
`expected_sha` = that commit. The verification reads the wording from the checked-out code, so it then requires the old
wording. Nothing else needs reverting (no data or settings were changed).
