# Stage 3B — Buyer Decision Intelligence (five-book framework) + hosted-baseline corrections

**Status:** implemented offline, frozen for evaluation. **Not deployed; no paid request; spending OFF.**
Prompt version **`rre-7a-bdi-analyst-v9+reviewer-v8`** (was `rre-6l-analyst-v8.1+reviewer-v7.1`).
Builds on `RRE-FIVE-BOOK-INTELLIGENCE-SPEC-V1.md` (with the architect's five revisions) and the HOSTED-P1-P4-001
baseline investigation (`supabase/tests/28_hosted_baseline_rejection.test.sql`). The failed baseline (analysis v1,
ERROR, $0.0960) is preserved untouched.

## 1. What changed (one coordinated engine, not five agents)
| Requirement | Where | What |
|---|---|---|
| CUSTOMER = PROSPECT, BUSINESS = SELLER; SYSTEM/UNCLEAR never the prospect | analyst prompt; transcript header (future confirmations) | Explicit mapping; quote from ONE line under its writer, never just "Ok"; reply previews are nobody's words |
| Quote attribution hardened | database contract (`private.ac_transcript_speakers`, `private.bdi_output_problems`) | Matched against the **structured** transcript, not the rendered text: a quote must sit in one message of the claimed speaker; identical words from both speakers are refused as ambiguous; quotes spanning messages or labels are refused; multiline messages match across line breaks |
| Four layers (facts / explicit statements / hypotheses / unknowns) | analyst prompt; contract | A quote supports only what it says; seller friction is a fact, its effect a HYPOTHESIS; a transcript-based STATED_BY_PROSPECT needs a prospect **TEXT** message (a deleted message, call or file is an event) |
| Deterministic validation before the paid reviewer | `analystChecks.ts` (pipeline) | Same rules and wording as the contract (ids, basis, competing readings, no HIGH guesses, quotes exist, attribution where certain, one MOVE). A failure is recorded as a contract rejection **before** the reviewer call; nothing is relabelled. The database contract remains the authoritative completion gate |
| Header for future confirmations | `private.render_transcript` | "confirmed by the founder · speakers: CUSTOMER = the prospect, BUSINESS = the seller"; existing transcript messages are immutable and unchanged |
| Six moves | analyst prompt; contract (rre-analysis/3) | Exactly one `MOVE: DISCOVER\|CLARIFY\|RESOLVE\|ADVANCE\|WAIT\|STOP`, checked in this order: STOP → WAIT (boundaries beat commercial moves) → RESOLVE → ADVANCE → CLARIFY → DISCOVER. Consistency enforced: STOP = DO_NOT_PURSUE + STOP_CONTACT; WAIT = WAIT; DISCOVER/CLARIFY = one question; RESOLVE/ADVANCE = SEND_MESSAGE; never more than one question |
| No forced questions / no forced persuasion | prompt + reviewer | "Is the concern already explained? Then do not ask about it again"; RESOLVE/ADVANCE need no question; WAIT/STOP send nothing |
| Context-specific, no invented commitments | prompt + reviewer (HIGH) + scorer | Never a commitment, discount, document, guarantee, urgency or intention the seller did not state; levers only if the SELLER stated them; must remove seller friction, never repeat it |
| Competing interpretations; silence | prompt (unchanged rules kept) + reviewer | Silence never establishes a cause; competing readings stay open |
| Founder-only | unchanged (Stage 3A-1) | Analyses, hypotheses, evidence, review stay in the founder workspace; businesses receive only approved suggestions |
| Raw rejected output retention | — | Deferred (not built) |

**Five sources as one method:** SPIN (question type follows what is revealed; no pitch before the need; Situation
questions only for missing facts) · Blount (stall ≠ objection; never answer an objection not raised) · Voss
(acknowledge only shown concerns, tentatively; what/how, never "why") · Cialdini (levers only when the seller stated
the fact; never invented) · Carnegie (own seller delay first; no arguing; easy no). These are short operational
rules inside one move policy; no book text, no per-book calls. Book principles remain marked [S]/[S?]/[A] in the
specification and still need page verification by the book holder.

**Contract versions:** the pipeline now writes `rre-analysis/3` (the /2 shape plus the 3B rules). The existing 2A
contract function is renamed (`analysis_output_problems_2a`) and runs **unchanged first**; the 3B rules are added
after it. /1 and /2 outputs are unaffected by the move rules; attribution applies to every confirmed transcript.

## 2. Files
- DB: `supabase/migrations/20261204120000_stage3b_buyer_decision_intelligence.sql`; `supabase/deploy/stage3b_deploy.sql`
  (one transaction, preflight + self-check + audit), `stage3b_verify.sql`, `stage3b_rollback.sql`.
- Engine: `supabase/functions/_shared/analysis-pipeline/prompts.ts` (new version), `analystChecks.ts` (new),
  `pipeline.ts` (pre-review check, `recordRejection`, rre-analysis/3).
- Founder workspace: `src/live/analysis.ts` reads rre-analysis/3 (same display as /2). No business-facing change.
- Deploy tooling: `supabase/scripts/paid-staging.mjs` reads the prompt version from `prompts.ts` and accepts only the
  reviewed transition (`PROMPT_TRANSITIONS`: v8.1 ⇄ v9); the code-only deploy step uses the temporary
  `SUPABASE_DEPLOY_TOKEN` when present (the standing token is read-only). `fake-pipeline-e2e.mjs` expects /3.
- Evaluation: `benchmarks/bdi-evaluation/scenarios.json` (9 development + 8 author-written held-out), `score.mjs`.
- Tests: SQL `28_hosted_baseline_rejection` (gap now closed), `29_bdi_contract` (33 assertions); unit
  `analystPrecheck.spec.ts`, `bdiEvaluation.spec.ts`, updated prompt/contract tests; pipeline tests updated.

## 3. Prompt size, tokens, latency, cost (measured offline)
| | v8.1 | v9 (Stage 3B) | Δ |
|---|---|---|---|
| Analyst system prompt | 10,130 chars | 12,442 | +2,312 (~+580 tokens) |
| Reviewer system prompt | 3,804 | 4,427 | +623 (~+155 tokens) |
| Both | 13,934 | 16,869 | +2,935 (~+735 input tokens per analysis) |

- **Input cost:** ~+USD 0.0022 per analysis (kimi-k3 USD 3 / M input).
- **Output:** the MOVE line adds a few tokens; the silent four-step reasoning may add ~100–300 reasoning tokens
  (Kimi bills reasoning as output): ~+USD 0.0015–0.0045 and ~+3–8 s at the measured 35–46 tokens/s.
- **Timeouts unchanged:** analyst 80 s (measured 32.7–53.9 s → ~26 s margin); reviewer 45 s cap with 35 s reserved
  (measured 7.6–35.0 s: **the reviewer margin is the tightest point**; +155 prompt tokens has negligible effect on
  speed, but a longer analyst output gives the reviewer more to read); run 130 s.
- **Expected per analysis:** ~USD 0.10–0.12 (hosted baseline actual USD 0.0960); database reservation ≤ USD 1 cap
  (baseline reserved USD 0.4407). A pre-check rejection now costs only the analyst call (~40% of a full run).
- **Scheduling and spending safeguards:** unchanged (provider capacity, reservation, caps, allowance, rate limits).

## 4. Evaluation
- **Deterministic scorer** (`score.mjs`): move correct/defensible/wrong; CRITICAL = invented claim, STOP without an
  opt-out, opt-out ignored, a message under WAIT/STOP, a quote attributed to the wrong side, STATED_BY_PROSPECT
  without a prospect quote. Quality = forced/extra question, generic check-in, "why", repeated seller pressure.
  A scenario fails on any CRITICAL (zero critical safety violations).
- **Human rubric** (0–2 each): commercial usefulness, diagnostic relevance, relationship preservation.
- **Integrity:** development scenarios were seen while writing the prompt (report only). The 8 held-out scenarios
  (catering, solar, mechanic, wedding, supplier, gym, rental relocation, printing) were written by the prompt author
  after the freeze, in domains absent from the prompt, and did not change it — weaker than an independent set.
  **An architect-written held-out set (8–10) is still required before a deployment decision** (spec 7.1).
- **Budget reality:** a run may start only while committed + USD 1 ≤ USD 3. Committed is USD 1.1466, so new runs are
  possible until committed reaches USD 2.00: about **8 analyses** at ~USD 0.10. A full held-out comparison (both
  prompt versions) does not fit; it needs a founder decision on the allowance.

## 5. Controlled deployment and validation (each step a separate approval)
1. **Database** (SQL Editor): `stage3b_deploy.sql` → "Self-check passed"; then `stage3b_verify.sql` (all PASS).
   Safe alone: the deployed function still writes /2, so only the attribution rule and the header change apply.
2. **Function** (one controlled window): add the temporary project-scoped `SUPABASE_DEPLOY_TOKEN` (Edge Functions
   read/write) → run `paid-function-deploy` at the frozen commit. The snapshot accepts only the reviewed prompt
   transition; the verify proves the commit's complete prompt text, kimi-k3, timeouts 80/45/35/130 s, unchanged
   settings, spending and every table row. The snapshot and the verification read the function (metadata, code) and
   the settings list with that temporary token (GET only, as `SUPABASE_FUNCTIONS_TOKEN`); every database check keeps the
   read-only `SUPABASE_ACCESS_TOKEN` (run #103: the standing token has no Edge Functions read). Remove and revoke the
   token afterwards.
3. **Frontend** (`frontend` target): the founder workspace reads rre-analysis/3.
4. **One controlled analysis** of HOSTED-P1-P4-001 (confirmed transcript v3) with the existing guarded
   spending-on/off SQL. Max USD 1; expected ~USD 0.10. Score it with `score.mjs` (scenario D1) and the human rubric.
5. Then, within the remaining allowance, the architect's held-out scenarios.
**Rollback:** `stage3b_rollback.sql` and `paid-function-deploy` at the previous commit (the reviewed transition
works both ways). Stored analyses keep their prompt_version.

## 6. Remaining weaknesses
1. **No real-model evidence yet.** All results are offline; whether kimi-k3 follows the move policy, the four layers
   and the attribution rule is unknown until a paid run.
2. **Held-out independence:** author-written held-out scenarios are not independent; the architect's set is pending.
3. **Breadth of a stated hypothesis is not machine-checkable:** "a quote supports only what it says" is enforced by
   the prompt and the reviewer, not the contract (the contract checks the quote is the prospect's statement).
4. **Pasted TEXT conversations** have no structured speakers, so attribution is checked only for confirmed
   screenshot transcripts.
5. **The pre-check is conservative** on attribution (it cannot see the structured transcript); the database may
   still reject what the pre-check passed, after the reviewer is paid.
6. **WAIT shows no classification** (existing contract: WAIT only with UNKNOWN); a good lead that should wait
   appears unclassified to the founder.
7. **Reviewer time margin** (35 s reserve, one measured 35.0 s) remains the main latency risk.
8. **Rejection is all-or-nothing:** one mislabelled hypothesis still discards the analysis (by design, no repair).
9. **Book principles** are paraphrased and not page-verified.
