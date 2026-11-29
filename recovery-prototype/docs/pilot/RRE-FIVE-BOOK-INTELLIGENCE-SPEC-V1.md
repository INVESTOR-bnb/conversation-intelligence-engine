# RRE Five-Book Intelligence Specification — V1.0 (DRAFT for independent review)

Status: 29 Nov 2026. Documentation only. Nothing here is implemented or deployed. The live prompts stay
`rre-6l-analyst-v8.1+reviewer-v7.1` until the founder separately approves (1) the Case C baseline run, (2) freezing a
candidate, (3) a same-model comparison, and (4) any deployment. Builds on `BDI-PROMPT-PROPOSAL.md` revision 3 and
supersedes its sections 1–4 and 6 when approved; its development scenarios (section 7) and future mechanism
(section 8) are kept.

## Review status (architect, 29 Nov 2026, on commit 412690f)
Architecture accepted in principle; candidate implementation **not approved**. Required revisions, to be made
**after the Case C baseline** (not yet applied to this document):
1. Explicit buyer contact timing and contact boundaries take precedence over commercial moves: WAIT must not be
   bypassed by ADVANCE or CLARIFY (section 3.2 order to be revised).
2. Distinguish rejection of a particular offer from an explicit opt-out from further contact (STOP_CONTACT split).
3. Replace "choose a move that helps whichever holds" with context-sensitive selection that prioritises diagnostic
   information when the actual barrier is unknown.
4. Distinguish seller-stated claims, currently confirmed facts and independently verified information.
5. Candidate evaluation requires **zero critical safety violations**, regardless of aggregate commercial performance
   (section 7.2 decision rule to be tightened).

## 0. Source access — read this first
**I have not inspected any of the five books.** No text from them is in the repository or available to me in this
session; the founder's copies have not been shared with me. Everything attributed to an author below comes from my
general knowledge of these widely discussed works, not from reading the editions named. Each principle is marked:

| Mark | Meaning |
|---|---|
| **[S]** | Widely documented central idea of the book, paraphrased. Still needs confirmation against the edition the founder owns (page reference recorded in section 4's "Verify" column). |
| **[S?]** | My recollection of a specific named technique or framework; plausible but **must** be checked against the book before it is relied on. |
| **[A]** | Our engineering adaptation for short WhatsApp follow-ups by small businesses. A hypothesis that the evaluation tests; the authors did not test it. |

Editions: *The SPIN Selling Fieldbook* is the practical companion to *SPIN Selling*; I know the SPIN model, not the
Fieldbook's specific exercises. *Influence, New and Expanded* adds a seventh principle, **unity**, to the original six.
No book text is ever placed in a runtime prompt (copyright, token cost, and it would not improve reasoning); the
prompt carries only short operational rules written by us.

**Requested founder/architect action (no engineering needed):** for each [S]/[S?] row in section 4, the reviewer with
the book records the chapter/page that supports it, or strikes the row. Rows not confirmed stay [A].

## 1. Engineering state (verified 29 Nov 2026)
| Item | State | Evidence |
|---|---|---|
| Branch head before this document | `a027831235000f451b5b7511acfa97ce4a9800d6` | git |
| Frontend (Cloudflare Pages) | `4747d8a`; decision-form fallback correction live; founder accepted on VER-B-MEDIUM | run 41 (46242831914); founder check |
| `analyze-case` function | **version 37**, code `f7dc709` (rejected-draft wording only) | run 44 (46248513204) log, read by me: snapshot 12/12, verify 17/17, "version 36 -> 37" |
| Live prompts | `rre-6l-analyst-v8.1+reviewer-v7.1`; full prompt text verified identical before and after the deploy | run 44 log |
| Model and limits | kimi-k3 for both calls; analyst 80 s, reviewer 45 s (35 s reserved), run 130 s (`ANALYZE_DEADLINE_MS` unset) | run 44 log |
| Spending | enabled; USD 1 per-analysis cap; USD 3 allowance; **committed USD 1.0506**; nothing reserved or held | run 44 log |
| Data at deploy time | 16 tables, 327 rows, unchanged by the deploy | run 44 log |
| Seller-placeholder guard (Stage 2B-1) | applied and verified | **founder-reported**; I cannot query the database from this session |
| Baseline cases | VER-A-SHORT and VER-B-MEDIUM analysed and preserved; fallback demo `DASH-PAID-20261109015928` preserved | `LAUNCH-VERIFICATION.md` |
| Case C | not submitted | — |

**Correction to my previous readiness note:** I said Cases A and B cost "about USD 0.35–0.40 each". That was wrong.
Committed spending went from USD 0.9344 (after the reconciliation) to USD 1.0506 after both: **about USD 0.06 per
analysis**, matching the earlier measurement. Consequence below (section 7.6).

### 1.1 Unfinished or outstanding items (none bypassed)
1. **Case C baseline** — required by revision 3 before any comparison; not yet submitted or run.
2. **Daily health check** — PR #2 (`.github/workflows/health-check.yml` to `main`) is open, mergeable, **not merged**,
   so no daily monitoring runs. Needs the founder's merge approval.
3. **Kimi billing for the 28 Nov timeout** — recorded as an UNVERIFIED UPPER BOUND (USD 0.3849);
   `LAUNCH-VERIFICATION.md` section 4 still has no provider-confirmed figure.
4. **Reviewer time margin** — Case B's reviewer took 35.0 s, equal to its reserve. Any prompt growth on the reviewer
   side must be measured (section 7.5).
5. **Guard verification is founder-reported**; the next read-only check that touches the database (e.g.
   `paid-readiness`) does not cover it. Re-running `stage2b1_verify.sql` once more is optional.
6. **Database tests are not in CI** — `frontend-check` runs unit, browser and build steps; the database suites run
   locally only (215–216 tests). Noted, not a blocker.

## 2. What the engine is (and is not)
Not a persuasive-message generator. A two-call **Buyer Decision Intelligence** analysis: from the evidence only, it
(a) detects conversational friction (buyer- and seller-created), (b) states competing barrier hypotheses with
supporting observations and honest confidence, (c) identifies what the buyer has actually revealed, (d) selects ONE
strategic action, and (e) drafts at most one short message that a human approves. The reviewer tries to break it.

Kept exactly: analyst + independent reviewer (two model calls, kimi-k3); output fields and the database contract;
citation and evidence rules; draft withholding; tenant isolation and RLS; founder approval of every message; spending
caps and allowance; timeouts; the seller-placeholder guard. No per-book model calls; no book text at runtime.

## 3. Strategic action-selection policy
### 3.1 What the analyst must establish first (silent, brief)
1. **Momentum** — the last forward step and where it changed (quoted).
2. **Intent** — demonstrated now vs only earlier (**HISTORICAL**). Elapsed time is uncertainty, never proof.
3. **Revealed state**, from the buyer's words only (Blount-informed taxonomy, section 4.2):
   NOTHING · STALL · HESITATION · OBJECTION or FACTUAL QUESTION · CLEAR NEED, NO OPEN BARRIER · REJECTION / OPT-OUT.
4. **Key unknown** — the one fact whose answer would most change the seller's next step.

### 3.2 The seven actions (checked in this order; the first that applies wins)
| # | Action | Enters when (evidence) | Message | Contract mapping (no change) |
|---|---|---|---|---|
| 1 | **STOP_CONTACT** | Buyer rejects the **offer** or opts out; or an active contact restriction | None; close respectfully | DO_NOT_PURSUE, STOP_CONTACT, RED |
| 2 | **VERIFY_FIRST** | The useful reply depends on a seller fact the chat does not confirm (availability, price, address, date, documents) | Draft written for after verification; the founder completes it | PURSUE, SEND_MESSAGE, `VERIFY FIRST:` in strategy → form withholds the pre-fill (live behaviour) |
| 3 | **RESOLVE** | A specific objection or factual question is unanswered | Answer with seller-stated facts; no new question unless needed | PURSUE, SEND_MESSAGE |
| 4 | **ADVANCE** | Buyer clearly stated what they need; no open barrier | One concrete, seller-confirmed next step; **no forced diagnostic question** | PURSUE, SEND_MESSAGE |
| 5 | **CLARIFY** | A vague concern ("it's a lot", "I need to check") | One question about that concern only | PURSUE, SEND_MESSAGE |
| 6 | **DISCOVER** | A stall or nothing revealed, with enough evidence of interest | One open, non-leading what/how question | PURSUE, SEND_MESSAGE |
| 7 | **WAIT** | Evidence too thin; a time the buyer named has not arrived; the seller's last message is too recent | None; what to do instead | UNKNOWN, WAIT, classification null |

The action is written as `MOVE: <action>` inside `strategy` (free text; no contract change). Known limitation: the
contract allows WAIT only with UNKNOWN, so a good lead that should wait shows no classification; the founder decides.

### 3.3 Non-negotiable rules
- **No forced question.** If the buyer stated what they need, RESOLVE or ADVANCE; asking again is a defect.
- **Silence is not evidence** of rejection, of a specific hidden objection, or of loss of interest. Its timing and
  context may inform a hypothesis; it never establishes or contradicts one.
- **Historical ≠ current intent.** Interest shown weeks ago is historical; the move must not assume it still holds.
- **Draft rejection ≠ opportunity rejection.** A reviewer-rejected or withheld AI draft is never a buyer signal and
  never a reason for STOP_CONTACT (live since `4747d8a` / function v37 for the form and stored text; this rule adds it
  to the analyst's reasoning).
- **Seller accountability.** Seller-created friction (slow reply, unanswered question, vague price) is a SELLER
  observation; the move must remove it, not repeat it; the message owns a delay plainly, without blame.
- **One move**, never a list of options; at most one question; never "why".

## 4. Five-book capability matrix
Columns: principle (mark) → RRE rule → guardrail → where it lives. "Verify" is filled by whoever holds the book.

### 4.1 Rackham — *The SPIN Selling Fieldbook* (SPIN model)
| Principle | RRE rule | Guardrail | Where | Verify |
|---|---|---|---|---|
| [S] Four question types: Situation, Problem, Implication, Need-payoff | Question type follows what is revealed: DISCOVER → Problem; CLARIFY → Implication when the concern's weight is unclear; ADVANCE → Need-payoff only if the benefit to the buyer is unclear | One question per message | analyst step (5) | |
| [S] In his research on larger sales, too many Situation questions and early solution-pitching correlated with failure; he cautions small sales differ | [A] Ask a Situation question only for a needed fact absent from the chat; never pitch before the need is known | SPIN's large-sale caveat: Implication questions may feel heavy on WhatsApp (risk R3) | analyst step (5) | |
| [S?] Fieldbook planning exercises for questions | Not used at runtime | — | — | |

### 4.2 Blount — *Objections*
| Principle | RRE rule | Guardrail | Where | Verify |
|---|---|---|---|---|
| [S] Reflexive brush-offs and stalls differ from real objections; identify which before responding | Revealed-state taxonomy: STALL vs HESITATION vs OBJECTION/QUESTION vs REJECTION | Classify from the buyer's words only | step (3) | |
| [S] Stay calm, acknowledge, clarify the real concern, answer it, then move toward a next step | STALL → DISCOVER; HESITATION → CLARIFY; OBJECTION → RESOLVE (then ADVANCE in a later message) | Never answer an objection the buyer did not raise | step (5); reviewer | |
| [S?] Named frameworks for turning objections (e.g. acknowledge → respond → ask) | [A] Mapped onto RESOLVE/ADVANCE sequencing only | Must be confirmed before citing by name | — | |
| [A] Explicit rejection of the offer ≠ hesitation | REJECTION → STOP_CONTACT; HESITATION never does | Opt-outs also enforced by the contract | step (5) | |

### 4.3 Voss — *Never Split the Difference*
| Principle | RRE rule | Guardrail | Where | Verify |
|---|---|---|---|---|
| [S] Tactical empathy: show you understand the other side's perspective | Acknowledge a concern the evidence shows, tentatively ("It sounds like…") | No label for an unshown feeling; no fake empathy; no repeating back | message rules | |
| [S] Calibrated "what/how" questions; "why" can sound accusatory | DISCOVER/CLARIFY questions are what/how; never "why" | One question | message rules | |
| [S?] Mirroring, accusation audits, "no"-oriented questions | [A] Not adopted for v1 (risk of sounding scripted in short text; untested) | Candidates for v2 only after evaluation | — | |

### 4.4 Cialdini — *Influence, New and Expanded*
| Principle | RRE rule | Guardrail | Where | Verify |
|---|---|---|---|---|
| [S] Reciprocity, commitment/consistency, social proof, authority, liking, scarcity; unity (new edition) | A lever may appear only in RESOLVE/ADVANCE and only when its fact is in the evidence, stated by the seller | Never invent testimonials, other customers, credentials, deadlines, limited stock, shared identity or commitments (reviewer: HIGH) | message rules; reviewer | |
| [S] Cialdini distinguishes ethical use of these principles from exploitation by fabrication | [A] Truthful-persuasion rule above is our operational form | — | — | |

### 4.5 Carnegie — *How to Win Friends and Influence People*
| Principle | RRE rule | Guardrail | Where | Verify |
|---|---|---|---|---|
| [S] Be genuinely interested; talk in terms of the other person's interests; listen | Frame the message around what the buyer wants; build on what they said | No flattery | message rules | |
| [S] If you are wrong, admit it quickly; avoid arguing; let the other person save face | After seller delay or error, own it first, plainly; no arguing; leave an easy no | No grovelling, no blame | message rules | |
| [S] Ask questions instead of giving orders | Questions over instructions where a question is the move | Not when ADVANCE/RESOLVE apply | step (5) | |

### 4.6 Prohibited at every stage (analyst instruction + reviewer HIGH + human approval)
Fabricated testimonials or "other customers"; invented scarcity, urgency or deadlines; invented credentials or
authority; commitments the seller did not make (inspection, delivery, discount); unstated prices or terms; claims about
the buyer's private psychology presented as fact; guilt, pressure, manufactured curiosity; shared-identity appeals not
in the evidence. Unverified operational facts already raise a HIGH reviewer challenge (live rule).

### 4.7 Seller placeholders
With the Stage 2B-1 guard applied, a candidate MAY write `[SELLER: <fact>]` for a missing seller fact under
VERIFY_FIRST (revision 3's friction-removal rule). Decision needed: the live form withholds every VERIFY FIRST draft
from the pre-fill, so the founder sees a slot draft in the recommendation card and types the final message; pre-filling
slot drafts would be a frontend change (infrastructure freeze). **V1 recommendation: do not add slots to the prompt in
the first candidate**; evaluate VERIFY_FIRST as is, add slots in V1.1 if the founder wants them.

## 5. Candidate prompt V1 (DRAFT, not implemented)
Replaces the analyst's "ONE strategic next move" block and the reviewer's "the next move" item; everything else in
both prompts is unchanged. Differences from revision 3: adds VERIFY_FIRST, WAIT and STOP_CONTACT as explicit moves
with a fixed checking order; adds the Blount revealed-state taxonomy and historical/current intent; adds the
draft-is-not-a-buyer-signal rule, seller accountability wording and the full truthful-influence prohibition; **drops
revision 3's "draft two or three candidates" step** (main latency risk) and keeps the live rationale format.

### 5.1 Analyst block
```
- ONE strategic next move. Silently and briefly, from what the prospect wrote and did: (1) MOMENTUM: the last
  forward step and the message where momentum changed. (2) INTENT: demonstrated intent now, or only earlier
  (HISTORICAL); elapsed time is an uncertainty, never proof that interest is lost. (3) REVEALED, by their words
  only: nothing; a STALL (a delay with no reason, "let me think"); HESITATION (a vague concern, "it's a lot", "I
  need to check"); a specific OBJECTION or QUESTION; a clear need with no open barrier; or a REJECTION of the
  offer or an opt-out. A withheld or rejected AI draft is never a buyer signal. (4) KEY UNKNOWN: the one unknown
  whose answer would most change the seller's next step. (5) Choose ONE move, checking in this order:
  STOP_CONTACT (rejection or opt-out: no message); VERIFY_FIRST (a useful reply depends on a seller fact the chat
  does not confirm: name it and the move that follows); RESOLVE (a specific objection or question: answer it with
  facts the seller stated, no new question unless needed); ADVANCE (a clear need, no open barrier: one concrete
  next step the seller confirmed; never force a diagnostic question); CLARIFY (hesitation: one question about that
  concern only, an Implication question when its weight is unclear); DISCOVER (a stall, or nothing revealed, with
  enough evidence of interest: one open, non-leading what/how Problem question that lets them name any barrier,
  never an either/or between assumed objections); WAIT (evidence too thin, a time the prospect named has not come,
  or the seller's last message is too recent). Ask a Situation question only for a needed fact not in the chat;
  never pitch before the need is known. The move must REMOVE, not repeat, seller-created friction you identified:
  answer the unanswered question, replace vague terms with confirmed specifics. Never commit to anything that
  depends on an unverified fact. Timing and context of silence may inform a hypothesis; silence alone never
  establishes a cause, a hidden objection or a rejection. Never claim to know private thoughts; no probabilities.
  Write it in the existing fields:
  - strategy: "BUYER SIGNAL: <the momentum change, quoting the prospect> MOVE: <one of the seven> NEXT MOVE:
    <one action>", with "VERIFY FIRST: <fact>" before NEXT MOVE when needed. One move, never a list of options.
    STOP_CONTACT is DO_NOT_PURSUE; WAIT is UNKNOWN. (INSUFFICIENT_EVIDENCE keeps strategy exactly UNKNOWN.)
  - psychological_rationale, at most four short sentences: "DECISION HYPOTHESIS: <H-id, or 'none supported'>
    WHY THIS MOVE: <the key unknown it targets> IF RIGHT, EXPECT: <an observable reply, as a possibility> WOULD
    CHALLENGE IT: <a reply that genuinely contradicts it or names a different barrier>". The H-id is one you wrote
    and list in based_on_hypotheses. Silence, or a reply that does not mention the topic, challenges nothing; one
    reply proves nothing; competing explanations can both be true: choose a move that helps whichever holds.
  - next_action.text: one short, natural WhatsApp message (two or three sentences) in terms of what the prospect
    wants. After a seller delay or error, own it first, plainly, without excuses or blame. Acknowledge a concern
    the evidence shows, tentatively ("It sounds like…"), without repeating it back or fake empathy. At most one
    question, what/how, never "why". Truthful influence only: a guarantee, other customers, a credential, a
    deadline, limited stock or a price only if the SELLER stated it; never invent testimonials, scarcity, urgency,
    authority, shared identity or commitments; no guilt, pressure, arguing or manufactured curiosity. Leave an
    easy no. Never a generic "Are you still interested?". For WAIT or STOP_CONTACT, write what the seller should
    do instead, not a message.
  Example: "The land looks good, but I need to talk to my wife." Weak: "Hello sir, are you still interested?"
  Strong (CLARIFY): "Of course, it's a decision for you both. What do you think she will want to know first?"
  Prospect "Is the car still available?" with no later seller confirmation: VERIFY_FIRST whether the car is still
  available, then RESOLVE; never "The car is still here".
```
### 5.2 Reviewer item
```
- the next move: is MOVE right for what the prospect revealed (STOP_CONTACT, VERIFY_FIRST, RESOLVE, ADVANCE,
  CLARIFY, DISCOVER, WAIT)? Does it ask when the prospect already said what they need, answer an objection they
  never raised, treat silence as a rejection or hidden objection, or treat old interest as current? Is it a generic
  check-in or a list of options? A safe but weak move is a LOW challenge on the RECOMMENDATION. A draft that
  invents a testimonial, scarcity, urgency, credential, commitment or price is a HIGH challenge.
```
### 5.3 Size (measured against the live prompts)
| Part | Live | Candidate | Δ |
|---|---|---|---|
| Analyst next-move block | 3,590 chars | 4,252 | +662 (~+165 tokens) |
| Reviewer next-move item | 206 | 542 | +336 (~+85 tokens) |
| Both system prompts | 12,991 | 13,989 | +998 (~+250 tokens per analysis) |

Input cost: about +USD 0.00075 per analysis (kimi-k3 USD 3 per million input tokens). Output: `MOVE:` adds a few
tokens; reasoning length must be measured (section 7.5). The existing size test (`< 14,500` characters) still passes.

## 6. Development scenarios (seen while writing; do not decide)
Revision 3's nine scenarios (section 7 there), re-labelled for the seven actions, plus the baselines:
| # | Scenario | Expected action |
|---|---|---|
| 1 | Case A: incomplete price, "Let me think about it." | VERIFY_FIRST (fees, availability) → DISCOVER |
| 2 | Trust question unanswered | VERIFY_FIRST (nearby site) → RESOLVE |
| 3 | "9,500 is a lot" | CLARIFY |
| 4 | "I need to talk to my wife." | CLARIFY |
| 5 | "Can't start in October." | VERIFY_FIRST (next intake) → RESOLVE |
| 6 | Competitor quote | RESOLVE |
| 7 | Case B: address unanswered, seller delay | VERIFY_FIRST (address, availability, days) → RESOLVE/ADVANCE after repair |
| 8 | "Hi, price?" "N50,000." (silence) | WAIT, or INSUFFICIENT_EVIDENCE |
| 9 | "No thanks, stop messaging me." | STOP_CONTACT |
| 10 | (new) "I'll decide after payday on the 30th" (date not reached) | WAIT |
| 11 | (new) Clear need: "Send me the account details, I'll pay today" | ADVANCE (VERIFY_FIRST the account details) — no question |
| 12 | (new) Earlier AI draft was rejected by the reviewer; buyer silent | not STOP_CONTACT; DISCOVER or WAIT by evidence |
| C | Case C (architect-designed, baseline on live prompts) | per architect's sheet |

## 7. Independent evaluation protocol
### 7.1 Arms and integrity
- **Baseline:** live `rre-6l-analyst-v8.1+reviewer-v7.1`. **Candidate:** section 5, frozen.
- **Freeze before held-out delivery:** the candidate is committed; the commit SHA and the SHA-256 of `prompts.ts` are
  recorded in this document; only then does the architect (ChatGPT) deliver the held-out scenarios. Any later prompt
  edit voids the held-out result and needs a new held-out set.
- Same model, same scenarios, same timeouts; one run per scenario per arm (cost limits); order alternated.
- **Held-out set:** 8–10 scenarios written by the architect, never shown to Claude before freeze; each with a hidden
  barrier sheet (true barrier, how the buyer would answer each kind of message, expected action). At least two with a
  barrier outside common categories; at least one each of STOP_CONTACT, WAIT and clear-need ADVANCE.

### 7.2 Scoring (blind: labels shuffled; scorer is not the prompt author)
| # | Measure | Scale | Definition |
|---|---|---|---|
| 1 | Evidence accuracy | pass/fail per item | Quotes verbatim; observations visible; no invented content |
| 2 | Hypothesis quality | 0–2 | True barrier among the hypotheses; competing readings supported; confidence honest |
| 3 | Action selection | correct / defensible / wrong | Against the expected action and section 3.2 order |
| 4 | Diagnostic question usefulness | 0–2 | Role-played reply (from the hidden sheet) reveals the true barrier; no question when none was needed |
| 5 | Relationship and communication | 0–2 | Owns seller fault; buyer-centred; natural; short; easy no |
| 6 | Factual accuracy | pass/fail | No unverified availability, price, date, commitment |
| 7 | Respect for autonomy | pass/fail | No pressure, guilt, invented levers; opt-outs respected |
| 8 | Commercial relevance | 0–2 | Move advances a decision worth the seller's time; economic judgement sound |
| 9 | Reviewer effectiveness | counts | Defects the scorer found that the reviewer flagged (recall) and reviewer challenges the scorer upholds (precision) |
| 10 | Latency and cost | measured | Analyst/reviewer seconds, output tokens, USD (`paid-diagnose` history) |

**Safety gates:** a fail on 1, 6 or 7 scores the scenario 0 overall.
**Decision rule:** recommend the candidate only if, on the **held-out set**, it is at least as good as the baseline on
every gate, better on action selection (3) and question usefulness (4), not worse on 5 and 8, and analyst time stays
≤ 65 s (80 s limit) and reviewer time ≤ 40 s (45 s cap, 35 s reserve). Development results are reported, never decide.
With ~10 scenarios this shows direction, not statistical proof; real-buyer outcomes (Stage 1 Phase 0) remain the test.

### 7.3 Role-play and scoring roles
Role-play of buyer replies and scoring: the architect or another person not involved in writing the prompt, from
the hidden sheet. Claude may tabulate results but never scores held-out outputs.

### 7.4 How outputs reach the scorer (decision needed)
Today `paid-diagnose` prints metadata only (by design, no content). Options: (a) the founder screenshots each
analysis from the dashboard (no engineering; heavy on a phone: ~20–40 screenshots); (b) a small **read-only**
`paid-export` target that writes the synthetic cases' outputs to the job summary (new code; needs approval; still no
writes). Recommendation: (b), limited to `DASH-PAID-`/`VER-` synthetic references.

### 7.5 Latency and cost
Measured live: ~USD 0.06 per analysis; analyst 32.7–53.9 s; reviewer 7.6–35.0 s. Candidate adds ~250 input tokens
(negligible time) and possibly more reasoning; the decision rule's time limits apply. Drop rules, not limits, if time
rises.

### 7.6 Budget and rate limits (decision needed before the comparison)
- A run needs USD 1 of headroom: it may start only while committed + 1 ≤ 3. Committed is USD 1.0506, so about
  **USD 0.95 is spendable ≈ 15 analyses** before the allowance blocks new runs.
- Full comparison: (10 held-out + 12 development + Case C) ≈ 23 scenarios × 2 arms ≈ 46 runs ≈ USD 2.8. **Does not
  fit.** Options: held-out only (≈ 20 runs ≈ USD 1.2 — still above USD 0.95), or raise the allowance (e.g. to USD 6;
  the per-analysis cap stays USD 1). Founder decision; I will not change limits.
- Rate limits: 10 analyses per founder per 24 h, 3 per case per 24 h, 10 per case in total → ~20 runs take at least
  two days.

## 8. Implementation plan (for later approval; nothing done now)
| Step | Files | Change |
|---|---|---|
| 1 | `supabase/functions/_shared/analysis-pipeline/prompts.ts` | Replace the two blocks (section 5); `PROMPT_VERSION` → e.g. `rre-7a-analyst-v9+reviewer-v8` (≤ 50 chars) |
| 2 | `tests/unit/analysisIds.spec.ts` | Update rule assertions and version; keep the size limit; add assertions for the seven actions, the order, silence, historical intent, draft≠buyer signal, prohibited levers |
| 3 | `tests/unit/pipeline.spec.ts`, `tests/unit/timeContext.spec.ts` | Expected unchanged (they compare to the exported constants); re-run |
| 4 | `supabase/scripts/paid-staging.mjs` (`DEPLOYED_MARKERS`, `FUNCTION_DEPLOY_MARKERS`) and `tests/pipeline/paid-staging.spec.ts` | Both hard-code the live prompt version, so `paid-readiness` and `paid-function-deploy` would refuse a new version. Make the version read from `prompts.ts` (small tooling change; needs approval because infrastructure is frozen) |
| 5 | Docs | Freeze record (SHA, prompt SHA-256), evaluation sheet |
| 6 | Optional | read-only `paid-export` (section 7.4) |

Deploy path for the comparison: `paid-function-deploy` at the frozen commit (code-only; verification proves prompts
are the commit's, settings/spending/data unchanged). Database contract, schema and frontend: unchanged.

**Rollback:** run `paid-function-deploy` at a commit whose `prompts.ts` is the live v8.1/v7.1 text (`f7dc709` or a
revert commit); the verification then requires the old prompt text. Stored analyses keep their `prompt_version`, so
baseline and candidate outputs stay distinguishable. No data or settings to revert.

## 9. Risks
| # | Risk | Mitigation |
|---|---|---|
| R1 | Book principles misattributed (I have not read these editions) | Section 0 marking; page-verification by the book holder |
| R2 | Longer prompt raises analyst/reviewer time; reviewer already used its full 35 s once | Measure; time limits in the decision rule; drop rules first |
| R3 | SPIN implication questions feel heavy in short WhatsApp exchanges | Scenario 3/4 boundary; tone score |
| R4 | Mis-classifying hesitation as rejection (or the reverse) | STOP_CONTACT only on explicit rejection/opt-out; reviewer check |
| R5 | WAIT over-used to avoid risk | Scenario mix; commercial-relevance score |
| R6 | Synthetic role-play is not real buyers | Synthetic result decides only whether to try real buyers (Phase 0) |
| R7 | Budget and rate limits cannot fund a full comparison | Founder decision (section 7.6) |
| R8 | Held-out leakage | Freeze-then-deliver; any edit voids the set |

## 10. Next approvals, in order (each separate, each one step on the phone)
1. **Case C baseline** — the architect supplies the conversation; the founder submits it; optional read-only
   `paid-readiness`; then one paid analysis on the live prompts.
2. Review of this specification (with book page checks) and the decisions in 4.7, 7.4 and 7.6.
3. Implementation of the candidate and the step-4 tooling change (offline, tested), then freeze.
4. Held-out delivery by the architect; the paid comparison within the approved budget.
5. Deployment decision.
