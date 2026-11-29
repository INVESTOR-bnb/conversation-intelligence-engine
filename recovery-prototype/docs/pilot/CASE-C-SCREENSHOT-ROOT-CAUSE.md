# Case C (VER-C-COMPLEX) — PIPELINE_ERROR: PAID_PROVIDER_TEXT_ONLY — root cause (read-only investigation)

Status: 29 Nov 2026. Investigation only: nothing implemented, deleted, modified or deployed; no further analysis run.

## 1. Root cause
The paid analysis is **text-only by design**, and the business workspace still offers a **Screenshots** submission
mode. VER-C-COMPLEX reached the pipeline with at least one screenshot, so the pipeline refused it on purpose before
spending anything.

| Layer | What happens | Code |
|---|---|---|
| Business form | Two exclusive modes, Text or Screenshots | `src/live/pages.tsx:620` (mode), `:630-668` (screenshot submit) |
| Case creation | A Screenshots case gets **no pasted-text message**: only images | `supabase/migrations/20261009120200_stage2a1_functions.sql:218-221` (text inserted only when `p_conversation_source = 'TEXT'`) |
| Founder screen | "Run paid analysis" is offered whatever the case's source | `src/live/pages.tsx:488` shows screenshots; no gate on the run action |
| Function config | Any paid provider (Kimi or Anthropic) sets `textOnly: true` | `supabase/functions/_shared/edge/handler.ts:188` |
| Pipeline | After the analysis row is created and evidence loaded, before any reservation: `if (config.textOnly && evidence.screenshots.length > 0) throw new PipelineFailure('PAID_PROVIDER_TEXT_ONLY')` | `supabase/functions/_shared/analysis-pipeline/pipeline.ts:157` |
| Failure record | Analysis stored as ERROR `PIPELINE_ERROR: PAID_PROVIDER_TEXT_ONLY`; case returns to its prior state | `pipeline.ts:395-403`; `20261018120000_stage2a5d3a_ai_spending.sql:488-507` |
| Message shown | "The AI model can only analyse pasted text, not screenshots. No analysis was started." | `src/live/workflow.ts:50` |
| Kimi provider | Sends text only | `supabase/functions/_shared/edge/kimiProvider.ts:21` |

Why the screenshot mode survived: screenshots were built and tested with the fake provider (Stage 2A-4c/5b); when
paid providers arrived (Stage 2A-6b), the safe server-side refusal was added, but the business form and the founder's
run button were never restricted to match. My own Case C readiness query (procedure step 2b) also checked messages
but not `conversation_source` or screenshots, so it did not catch this. That gap is mine.

## 2. Spending and provider calls (by code path; confirm with the query in section 4)
- **Kimi request: none.** The refusal happens before `reserve()` and before the first `call()` (pipeline.ts:157 vs 160-166).
- **Reservation: none created, so nothing settled or held.** No ledger row exists for a run refused here.
- **Rate limits: not consumed.** Founder and case limits count ledger rows (`stage2a5d3a_ai_spending.sql:308-317`).
- Committed spending should still be **USD 1.0506**. Covered by test `tests/unit/kimiProvider.spec.ts:363`
  ("screenshots are refused for the paid provider before any reservation or request": spend NONE, zero requests).

## 3. Can the failed case be corrected with pasted text?
Not in place. No function adds a pasted conversation to an existing case (text is written only at creation), and
editing evidence directly would break the evidence manifest and hashes the analysis contract relies on.
Recommended: **leave VER-C-COMPLEX exactly as it is** (case SUBMITTED, analysis v1 ERROR kept permanently as the audit
record of this finding) and submit a new text case, e.g. **VER-C-COMPLEX-T**, in **Text** mode with the architect's
original conversation text (the source of the screenshots), formatted with speaker and time on each line. Its single
baseline analysis needs a new, separate authorisation. Optionally, later, the founder can pause VER-C-COMPLEX so it
cannot be run again by mistake (a re-run would fail the same way at no cost).

## 4. Read-only confirmation query (Supabase SQL Editor)
```sql
select c.reference, c.conversation_source, c.workflow_state, c.evidence_version,
  (select count(*) from public.case_messages m where m.case_id = c.id and m.kind = 'PASTED_CONVERSATION') as pasted_text_messages,
  (select count(*) from public.case_screenshots s where s.case_id = c.id) as screenshots,
  a.version, a.status, a.error, a.model, a.input_tokens, a.output_tokens, a.estimated_cost_usd,
  (select count(*) from private.ai_spend_ledger l where l.analysis_id = a.id) as ledger_rows,
  private.ai_committed_usd() as committed_usd
from public.cases c left join public.analyses a on a.case_id = c.id
where c.reference = 'VER-C-COMPLEX'
order by a.version;
```
Expected: `SCREENSHOTS`, `SUBMITTED`, pasted_text_messages 0, screenshots ≥ 1, one analysis v1 ERROR
`PIPELINE_ERROR: PAID_PROVIDER_TEXT_ONLY`, tokens 0 or empty, cost 0 or empty, ledger_rows 0, committed_usd 1.0506.

## 5. Screenshot-to-text options
Figures are indicative; prices and model capabilities must be checked with each provider before any decision.
Whether kimi-k3 accepts images: **I don't know**; the current integration sends text only.

| Option | Accuracy (chat screenshots) | Speaker attribution | Privacy | Cost (indicative) | Latency |
|---|---|---|---|---|---|
| Cloud OCR (Google Vision, AWS Textract, Azure Read) | High for clean printed text; weaker on emoji, Pidgin/Yoruba spellings, cropped bubbles | Not native: inferred from bubble position (left/right) via bounding boxes | Images go to another processor: DPA, NDPA review, sub-processor disclosure | ~USD 1–2 per 1,000 images | 1–3 s per image |
| Self-hosted OCR (Tesseract, PaddleOCR) on a separate worker | Lower; needs tuning | Same heuristics | Best: no third party | Hosting only | Seconds; cannot run inside the Edge Function comfortably |
| Multimodal model transcription | Strong on layout, speakers, timestamps | Native, usually good | Images go to the model provider | Roughly USD 0.005–0.03 per image | 5–15 s per batch |
| Human transcription (business pastes text) | Exact | Exact | No new processor | Free | Business effort |

Main accuracy risk for any automated option: silently "corrected" or invented text. The analysis requires quotes copied
character for character, so any extracted transcript must be confirmed by a person before analysis.

## 6. Proposed evidence-processing architecture (long term; separate approval)
1. **Upload** (existing): tenant-scoped storage and RLS, hashes recorded.
2. **Extraction job, separate from analysis** (own function, own spend category and cap; never inside the 130 s
   analysis run): per message `{seq, speaker: SELLER|PROSPECT|UNCLEAR, text (verbatim), timestamp_raw,
   timestamp_parsed|null, date_separator, source: {screenshot_position, region}, confidence, flags}` (illegible,
   cropped, media placeholder, deleted message, overlap between screenshots), ordered by screenshot order then
   position; duplicates across overlapping screenshots removed and flagged; unparsed dates kept raw.
3. **Human confirmation:** the business (or founder) checks the transcript beside the images and corrects speaker or
   text; the confirmed transcript is stored with its hash and links to the source screenshots.
4. **Analysis on confirmed text only** (the paid analyst stays text-only); uncertainty flags passed as data; the analyst
   may not quote low-confidence or UNCLEAR segments as evidence.
5. **Isolation and retention:** one case per job, service access scoped to that case, outputs under the same RLS,
   images deletable after confirmation, transcript follows case retention.
Needs a schema/contract change (an extracted-transcript evidence kind), a new function and spending rules: each a
separate approval.

## 7. Recommendations
**Immediate safeguard (small frontend change; needs approval because infrastructure is frozen):**
- Business form: while paid analysis is text-only, hide or disable the Screenshots mode, with the line "Paste the
  conversation text; screenshots cannot be analysed yet."
- Founder screen: for a Screenshots case, disable "Run paid analysis" and say why (no ERROR row, no confusion).
- Procedure fix (docs): readiness query 2b also checks `conversation_source = 'TEXT'` and pasted_text_messages ≥ 1.
- Server refusal stays as it is (already safe and tested).

**Long term:** the extraction architecture in section 6, starting with an offline accuracy comparison (OCR vs
multimodal vs human) on synthetic screenshots, scoring characters, speaker attribution, order and timestamps.

**Next approval step:** run the read-only query in section 4 and send a screenshot; then decide whether to submit
VER-C-COMPLEX-T as text (and later authorise its single baseline analysis).
