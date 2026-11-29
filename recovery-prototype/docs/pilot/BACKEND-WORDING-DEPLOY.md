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
3. **Snapshot (read-only):** the deployed function must already be the reviewed version; records its version, a digest
   of the function settings, the spending state, and counts/md5 digests of every case, analysis, approval,
   recommendation, restriction and ledger row.
4. **Deploy:** `deploy-analyze-case-2a6d.sh` — only `analyze-case`, JWT check ON, settings untouched.
5. **Verify (read-only):** new function version; prompt version, model and the three timeouts present unchanged in the
   deployed code; the deployed wording equals the checked-out commit's; settings digest, spending state and the data
   fingerprint identical to the snapshot; a request without credentials is refused by the platform. No provider
   call, no analysis.
If step 5 fails after step 4, the code is deployed but nothing else was changed: report it and decide on rollback.

## Rollback (separate approval)
Commit a revert of the wording in `pipeline.ts` to the `75c8102` text, push, and run `paid-function-deploy` with
`expected_sha` = that commit. The verification reads the wording from the checked-out code, so it then requires the old
wording. Nothing else needs reverting (no data or settings were changed).
