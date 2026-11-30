# Stage 3A — final offline hardening (architect approval after RECONSTRUCTION-CORRECTION)

**Status: offline only.**
- No paid request, no new authorisation, no allowance change (screenshot ledger USD 0.248023 remaining), no live migration, no deployment, no real customer data.
- The extraction, analyst and reviewer prompts are unchanged (analyst hash `103b332a…`). The frozen benchmark is unchanged.
- The official run-71 FAIL and the policy-2 diagnostic are unchanged and pinned.

## 1. Short-message conflict protection (`reconcile.ts`)

**The weakness.** A severe misreading of a short message — "Ok"/"No", "Yes"/"No", "Paid"/"Unpaid", "Can"/"Can't", "10m"/"1m" — is too dissimilar for the similarity rule. It used to appear as two unflagged messages.

**What counts as evidence now.** Speaker side, visible time and **position**:
- **Inside a proven overlap**, a pair at the same position with the same side and time is a `POSITIONAL` pair. It must be anchored by an agreeing neighbour in the run, and at least two pairs and the majority must still agree.
  - It is **never merged**: both readings stay as separate messages, linked `READING_CONFLICT` for a decision.
  - "They were all really sent" keeps both; nothing is lost.
- **Outside a proven overlap**, two messages from different screenshots are linked only when the bubble before or after them is the same message on both screenshots (neighbour anchor).
- **A timestamp alone never links or merges anything.** Tests pin that unrelated short messages at the same minute, with no anchor, are not linked. Similar wording without an anchor is flagged, never merged. Two messages on one screenshot are always two bubbles.

**A side effect, deliberate and evidence-anchored.** A cut-off first bubble whose neighbours agree exactly now *proves* the overlap. The rest merges; the fragment is kept right after its full message and linked `DUPLICATE_CANDIDATE`.
- Perfect P1–P4 reading: **27 candidates, 1 decision** (was 30 and 4).
- The run-71 answers are unchanged: **30 candidates, 4 groups, 26 after review, 0 unflagged**. P2's emoji misread breaks the anchor there.

**Tests:**
- 5 severe pairs × 3 placements (mid-overlap, end of screenshot, unprovable overlap), plus the unrelated-message controls.
- The randomised suite now includes severe misreadings: 400 conversations, 249 perturbed, 64 severe, 55 reordered. Zero unflagged duplicates; every conversation restored after review, or present exactly once when reordered.

## 2. Screenshot order correction

**Detection, evidence only.**
- Screenshot *j* gets an order conflict "comes before *i*" only when *j*'s end proves an overlap with *i*'s start, and not the reverse.
- With no overlap there is no claim; chronology is never guessed.
- Each draft records `screenshot_order` and `order_conflicts`.

**On the phone.**
- "Order of your screenshots" lists each screenshot with **↑ / ↓** (44 px touch targets) and **View**.
- The evidence appears as "Screenshot 2 seems to come before screenshot 1…", with a one-tap **"Move screenshot 2 before 1"**.
- Then **"Rebuild the transcript in this order"**, or **"The order is right"**.

**Rebuild without a provider.** The new Edge Function `rebuild-transcript` has **no provider key**:
- `client_request_transcript_reorder` checks, as the business: membership, case state, version staleness, an unconfirmed latest draft, a completed reading, and an order that is an exact permutation. Limit 20 reorders per case.
- The function rebuilds deterministically from the **stored readings** (`internal_extraction_results`).
- `internal_save_reordered_transcript` (service only) re-checks the order, saves a new reading-derived draft and audits `TRANSCRIPT_REORDERED`: upload order, previous order, new order, who.
- Upload positions (the evidence) never change. Every earlier draft is kept.

**Blocking.** `client_confirm_transcript` refuses while the reading's latest draft has order conflicts, unless the business rebuilt in a conflict-free order or explicitly confirmed the order (`order_confirmed: true`, saved and checked server-side).

## 3. Mobile browser end to end: the real interface plus server enforcement

`tests/review/transcript-review.spec.ts`:
- Viewport **390×844, touch, mobile**.
- The **real built app**, with all its Supabase traffic routed to the **real local PostgreSQL**. Each query runs as the signed-in user, so RLS, grants and the confirmation rules decide.
- Edge Function calls are answered by the **real handlers**.
- Screenshots are read by the **real extraction step** against a local mock of the provider that replays archived answers (run 71) or synthetic ones.

| # | Test | Covers |
|---|---|---|
| 1 | Choose the correct reading of a ₦10m/₦1m conflict | Selecting a reading; genuine "Ok" ×2 kept with no decision asked; Confirm disabled; **database refusal of a confirmation sent from the page**; confirmation after resolution; the analysis manifest points at the confirmed transcript message only |
| 2 | Run-71 readings on the phone | Keep one copy of each repeat; **Save → reload → decisions still there** ("Checked by you", remaining count); correct the 😄 and 👏🏾 readings; confirm. The confirmed text has 26 messages, both "Ok", no rejected reading; the analysis manifest is the head message |
| 3 | Screenshots uploaded out of order | Evidence shown; Confirm blocked; page-sent confirmation refused by the database; one-tap move; rebuild with **no provider request**; screenshot order [2,1]; 16 messages; audit trail; upload order unchanged; first draft kept; confirm |
| 4 | "The order is right" | Explicit decision, saved, survives reopening, checked by the database |
| 5 | A later correction is confirmed | The analysis reads only the **newest** confirmed transcript; the superseded one never reaches it |

**Where it runs:**
- In `supabase/scripts/test-pipeline-db.sh`, in both install modes: migrations, and the generated deploy file.
- The free CI workflow now installs Chromium for it.

**One limit.** The fake analysis provider's canned answer quotes another conversation, so the database's analysis contract refuses to *record* it. The tests therefore assert what the analysis **received** (the evidence manifest frozen at its start), not a completed analysis.

## 4. Validation tooling: policy 2 supported, history unchanged

- An authorisation may name a fixture subset (in manifest order, each once) and `scoring_policy`. **No policy given means policy 1**, so run 71's authorisation semantics are unchanged. An unknown policy is refused.
- Policy 2 scores an authorised subset. For example, P2–P4 is measured against the **21** approved messages those screenshots cover.
- `score-archive.mjs` scores an archived checkpoint file offline. It reproduces the official run-71 result (policy 1: FAIL, 6 critical) and the policy-2 diagnostic (FAIL, 1 critical).
- Fixed: the runner printed "6 image(s)" whatever the authorisation covered.
- **No authorisation was created.** The ledger's `active_authorization` is still null.

## 5. Operational safety

See `docs/pilot/STAGE-3A-STAGING-DEPLOYMENT-PLAN.md`:
- the read-only preflight target `paid-stage3a-preflight`;
- the inlined spending sum, so the read-only token works;
- the deployment sequence, which needs a time-boxed write token — the read-only token cannot deploy;
- the **verified emergency stop** (`supabase/admin/emergency_stop.sql`, test 25, plus the secret-removal fail-closed tests).

## Remaining risks

1. **A misreading on a message that only one screenshot shows is undetectable** by any reconstruction (run-71 P4 #25). Only the business's check of every message catches it.
2. **Detection still depends on an anchor.** A severe misreading next to *another* misreading has no agreeing neighbour and may stay unlinked. The randomised suite applies one perturbation per boundary.
3. **The server enforces that a decision or an order statement was made, not that it is correct.**
4. **Order evidence needs an overlap.** Screenshots that do not overlap at all can be out of order without any warning, by design. The business sees the order list and can still move them.
5. **The browser suite cannot show a completed analysis** (fake provider output vs contract). It proves the evidence the analysis received.
6. **The read-only role is modelled from run 70** (table reads succeed, private function refused, writes refused). Supabase's exact role may differ in detail; the preflight run is the live proof.
7. **Not deployed.** The deploy target (`paid-stage3a-deploy`) is deliberately not built until the sequence is approved. Hosted runtime behaviour (`EdgeRuntime.waitUntil`, scheduler), authentic Android captures and the voice note remain deferred.
