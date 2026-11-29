# Case B (VER-B-MEDIUM) — root-cause investigation

**Status 29 Nov 2026:** the fallback correction (sections 3 and 5) is implemented offline in commit
`7650e2d249bdd5c31ab70653afce779d2090ad6c` — not deployed. The prompt additions (section 4) remain a proposal, kept
separate in `BDI-PROMPT-PROPOSAL.md`. The authoritative placeholder guard is a proposed database change
(migration `20261129120000_stage2b1_seller_slot_guard.sql`, deployment file `supabase/deploy/stage2b1_deploy.sql`), prepared and tested, not applied until the founder applies it.

Commit inspected: `ee1d7516384e160296a5aa2db33c3ffa7730678f` (live function = `75c8102`, same pipeline and UI code).

## 1. Why a rejected draft ends as RED with "never contact again" — the exact path
1. **Analyst** returns PURSUE + SEND_MESSAGE with a draft that commits to an inspection whose availability was not
   verified (failure 3).
2. **Reviewer** raises a HIGH challenge on the RECOMMENDATION and returns `REJECT_RECOMMENDATION` — correct.
3. **Merge** — `supabase/functions/_shared/analysis-pipeline/pipeline.ts:559-564`: on `REJECT_RECOMMENDATION`,
   unless the analyst said DO_NOT_PURSUE, the whole recommendation is replaced by `REJECTED_RECOMMENDATION`
   (`pipeline.ts:97-107`: pursue UNKNOWN, WAIT, text **"No contact. The independent adversarial review rejected the
   original recommendation…"**) and the classification is set to **null**. The draft is dropped (correct).
4. **Database contract** (`20261017120000_stage2a5d2_adversarial_review.sql:427-436`) requires exactly this form after a
   rejection (no PURSUE, no message). It does **not** set RED and creates **no** contact restriction.
5. **Founder screen** — `src/live/analysis.ts:251`: a rejected review returns `{ text: null, withheld: … }` without
   marking it as "needs a verified message" (unlike the VERIFY FIRST and MEDIUM/HIGH cases at lines 256-261).
6. **Decision form default** — `src/live/workflowUi.tsx:132`:
   `restricted ? 'RED' : pm.needsVerifiedMessage ? ai ?? 'YELLOW' : !proposal ? 'RED' : ai ?? 'YELLOW'`.
   No proposal and no "needs verified message" flag → **RED pre-selected**.
7. **RED texts** — `workflowUi.tsx:133` fills the business-facing texts from `src/live/workflow.ts:78`:
   "Further contact with this prospect is not recommended." / **"Do not contact this prospect again about this
   enquiry."** If the founder releases, the business receives that instruction.

**Root cause:** the decision form treats "no usable draft" as "reject the prospect" (`workflowUi.tsx:132`), and the
rejected-recommendation text says "No contact" (`pipeline.ts:104`). The pipeline, reviewer and contract behaved as
designed; RED is a **UI default**, not a database decision (releasing it still requires the founder's taps).
The same default also pre-selects RED for **insufficient-evidence** analyses (no draft, classification null).

## 2. The five situations, and what each should mean
| Situation | How the system knows | Should the form default to | Business text |
|---|---|---|---|
| Explicit refusal / opt-out | Active `contact_restrictions` row | **RED, forced** (unchanged) | Do not contact |
| Analyst judged not worth pursuing | `ai_classification = 'RED'` (DO_NOT_PURSUE with reasons) | **RED, editable** (unchanged) | Not recommended |
| Insufficient evidence | status `INSUFFICIENT_EVIDENCE`, classification null | **YELLOW, empty message** + notice | Founder writes a clarifying message, or chooses RED/wait |
| Unverified operational fact | VERIFY FIRST in strategy | **AI classification, empty message** (current, correct) | Founder writes the verified message |
| Rejected or unsafe draft | review `REJECT_RECOMMENDATION`, pursue ≠ DO_NOT_PURSUE | **YELLOW, empty message** + notice "the draft was rejected, not the prospect" | Founder writes a safe message, or chooses RED deliberately |

## 3. Proposed correction (smallest; no contract, schema, reviewer or spending change)
1. `src/live/analysis.ts:251` — return `needsVerifiedMessage: true` (with the same withheld text) for a rejected
   review, so the form treats it like the other "write a verified message" cases.
2. `src/live/workflowUi.tsx:132` — default rule:
   `restricted ? 'RED' : ai === 'RED' ? 'RED' : proposal ? (ai ?? 'YELLOW') : 'YELLOW'`, message empty whenever there
   is no proposal; RED only for a restriction or an analyst DO_NOT_PURSUE. The existing validation already blocks a
   YELLOW approval with an empty message, so the founder must write one.
3. Decision-card notice for a rejected review: "The independent review rejected the draft message, not the
   prospect. Write a verified message, or choose RED only if the evidence shows the prospect should not be contacted."
4. `pipeline.ts:104-105` — reword `REJECTED_RECOMMENDATION.next_action.text` to: "Draft withheld: the independent
   review rejected the recommended message. This is not a decision about the prospect; see the review, then write a
   verified message or decide RED only if the evidence supports it." (Text only; the contract checks the type.)
Effect: a rejected draft stays withheld everywhere (pipeline, contract and screen unchanged in that respect), while a
recoverable prospect keeps a YELLOW human-review path. Requires a frontend deploy and a staging function deploy, each
with founder approval.

## 4. Analyst failures 1–3: causes in the live prompt, and whether the BDI candidate prevents them
| Failure | Cause (live prompt, `prompts.ts`) | BDI candidate (ee1d751) |
|---|---|---|
| 1. Identified the unanswered address as friction, then withheld it again | Conflict: the unverified-facts rule (line 80) requires a draft "true either way (**no placeholders, no claim**)". The address is not in the chat, so the safest compliant draft leaves the buyer's question unanswered — repeating the friction | **Not prevented.** RESOLVE says "VERIFY FIRST and answer after", but the draft still cannot contain the address; and my own development scenario 7 expected message omits the address too (same flaw) |
| 2. H1 cites the prospect's silence as contradicting evidence | No rule says the silence being explained cannot be cited for or against a hypothesis about why; silence rules exist only for predictions (lines 95, 105, 140) | **Not prevented** (same gap) |
| 3. Unverified inspection commitment | Rules exist (VERIFY FIRST, no unconfirmed day/time); the model broke them; the reviewer caught it | Same rules; not strengthened |

Proposed additions (both prompts; about +450 characters):
- "The next move must **remove, not repeat**, the seller-created friction you identified: answer the unanswered
  question, replace vague terms with confirmed specifics, never end with a generic check-in. When the answer is a
  seller fact not in the chat (an address, a confirmed day, an amount), write it as a slot the seller must fill, such
  as **[SELLER: inspection address]**, and add it to VERIFY FIRST; never drop the question."
- (Revised per review) "Timing and context of the prospect's silence (for example after which message, and how long)
  may inform a hypothesis, but silence alone never establishes or contradicts its proposed cause."
- "Never commit in the draft to anything (an inspection, a viewing, delivery) that depends on an unverified fact."
- Slot guard (implemented in the form; authoritative version proposed): the founder form blocks approval while the
  message, situation or next step contains `[SELLER:`; the Stage 2B-1 migration adds table CHECK
  constraints on `approvals` and `client_recommendations`, the only tables a business reads, written only by
  `founder_approve` / `founder_stop_contact` (signed-in users have no insert policy), so no path, including a direct
  RPC call, can release a slot. Read-only preflight for existing rows: `supabase/proposed/preflight_seller_slots.sql`. Slots must not be introduced into any prompt until that change is approved and deployed.
- Update development scenario 7 to: "Sorry for the slow reply. The bus is at [SELLER: address]. Which weekday suits
  your mechanic?" with VERIFY FIRST: bus unsold, address, inspection days.

## 5. Regression tests (to add with the correction)
1. Unit `analysis.spec`: a `REJECT_RECOMMENDATION` review returns `needsVerifiedMessage: true` and the withheld text.
2. Live UI `workflow.spec`: rejected review → YELLOW pre-selected, message empty, notice "rejected the draft message,
   not the prospect", RED texts not pre-filled; approve blocked until a message is written; RED still selectable.
3. Live UI: active restriction → RED forced (unchanged); analyst DO_NOT_PURSUE (+ rejection) → RED default (unchanged).
4. Live UI: insufficient evidence → YELLOW default, empty message.
5. DB contract: the reworded `REJECTED_RECOMMENDATION` still passes; contains no "No contact".
6. Prompt tests: friction-removal rule, silence-as-evidence rule, no-commitment rule, `[SELLER:` slot rule.
7. Live UI: approval blocked while the message contains `[SELLER:`.
8. Case B regression (synthetic): analyst output with a rejected draft → stored as withheld, form YELLOW.
