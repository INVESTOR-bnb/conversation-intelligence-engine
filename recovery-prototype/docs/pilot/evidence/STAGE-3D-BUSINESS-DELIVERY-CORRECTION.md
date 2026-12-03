# Stage 3D — business-facing delivery correction (frontend only, 3 Dec 2026)

Authorised as the smallest frontend-only correction after the live D3 check found that the business screen showed a
founder-written "Situation", a free-text "Next step" and a GREEN/YELLOW/RED badge.

## What changed

**Business screen** (live `ClientCasePage`; offline demo `ClientCaseScreen` and status pill):
- No situation summary.
- No GREEN or YELLOW badge.
- RED/STOP shows only "Do not contact this prospect.", with no message.
- Kept unchanged:
  - the approved message;
  - the approved date, optional time and zone, or the condition, with the send-only-if-no-reply notice;
  - Copy, Open in WhatsApp, "I sent it", and submitting the prospect's reply;
  - stale-recommendation protection (database).
- The instruction is **derived on display** from the approved classification and timing. The stored legacy texts are
  never rendered, so free text released before this change cannot reappear.

**Founder decision** (live `FounderDecision`; offline demo `AdminDecision`):
- The editable Situation and Next step fields are removed.
- The founder reviews the intelligence, approves the message and approves its timing.
- The preview shows the exact instruction the business will see.

**Deterministic instruction** (`src/domain/businessInstruction.ts`):

| Action | When | Instruction |
|---|---|---|
| Immediate contact | no approved date or condition | "Send the recommended message only if the prospect has not already responded." |
| WAIT | an approved date or condition | "Send the recommended message at the approved time or when the approved condition occurs, only if the prospect has not already responded." |
| STOP | RED | "Do not contact this prospect." |

## Backward compatibility (database contract unchanged)

- `founder_approve` still requires `p_deal_situation` (1–500 characters) and `p_next_action` (1–300 characters).
  - Every approval now sends the fixed neutral `deal_situation` "Recommendation approved by the founder." and the
    deterministic instruction as `next_action`.
  - Neither ever contains analysis, diagnosis, hypotheses or review content.
- **Not an API security boundary.** `deal_situation`, `next_action` and `classification` remain readable by the business
  through the existing API (`client_list_cases`, `client_get_case`), including the free text of any recommendation
  released before this change. The screens simply do not render them.
- Removing these fields from the business projection is deferred to a future, separately justified migration. None of
  the 12 cases awaiting review has been approved, so no free text has been released since D1.

## Not changed

- Prompts, schemas, Edge Functions, the database, deploy files and the frozen evaluation files.
- `held-out.mjs check`: 9 frozen files unchanged.
- The candidate is unchanged: `rre-7c-eval-analyst-v11+reviewer-v10`, `rre-analysis/4`, `kimi-k3`.
