# Buyer Decision Intelligence — proposed prompt revision and evaluation (PROPOSAL v2, not deployed)

Status: 29 Nov 2026, revision 3 (friction removal, no unverified commitments, silence rule revised, scenario 7
corrected). Revision 2 was reviewed by the founder and an independent intelligence architect. This prompt revision is
evaluated separately from the fallback correction (commit 7650e2d), which changes only how a rejected or missing
draft is handled. Nothing here
is live: the deployed prompt stays `rre-6l-analyst-v8.1+reviewer-v7.1` until (1) verification cases B and C finish
on the current version, (2) the founder approves a same-model comparison, and (3) the founder approves deployment.
Unchanged throughout: model (kimi-k3), two calls, output fields and database contract, spending caps and allowance,
timeout limits (analyst 80 s, reviewer 45 s, reviewer reserve 35 s, run 130 s), withholding rules, tenant isolation,
human approval, security controls.

## 1. The model: four moves, chosen by what the buyer has already revealed
| Move | When (evidence) | What the message does | Question? |
|---|---|---|---|
| **DISCOVER** | No reason for the stall is known, or the evidence is thin | One **open, non-leading** question that lets the buyer name any barrier, including one nobody predicted | Yes — open "what/how"; never an either/or between assumed objections |
| **CLARIFY** | A barrier is signalled but vague ("it's a lot", "I need to check") | One question about that barrier's specifics (what, how much, who, when) | Yes — about the signalled barrier only |
| **RESOLVE** | A specific objection or factual question is stated | Answer it with facts the seller stated; if the fact is missing, VERIFY FIRST and answer after | No question unless one is needed after the answer |
| **ADVANCE** | No open barrier; interest shown | Propose one concrete, seller-confirmed next step | At most a simple yes/no-able ask |
| (STOP / WAIT) | Declined, opted out, or nothing useful to say | No message; close respectfully or wait | Never |

## 2. The five books as decision rules (substantiated principle → operational rule)
"Substantiated" = the book's central, widely documented point (paraphrased). "Rule" = my proposed application to short
WhatsApp follow-ups by small businesses; it is a hypothesis the evaluation tests, not something the authors tested.

| Source | Substantiated principle | Operational rule in RRE |
|---|---|---|
| Rackham, *SPIN Selling* | Question types: Situation, Problem, Implication, Need-payoff. In his research on **larger** sales, successful sellers relied less on situation questions and more on implication and need-payoff questions; presenting solutions before a need was developed tended to produce objections. He cautions small sales differ. | Choose the question by what is revealed: nothing about the need → DISCOVER with a problem-type question (no pitch); a problem stated but its weight unclear → CLARIFY with an implication question; the need is clear → ADVANCE (need-payoff only when it helps the buyer say what they gain). Never ask a situation question whose answer is already in the chat. |
| Blount, *Objections* | Reflexive brush-offs and stalls differ from real objections; stay calm, empathise, clarify the real concern before answering, answer it, then move to a next step. | A stall with no reason → DISCOVER; a vague objection → CLARIFY; a specific objection → RESOLVE, then ADVANCE in a later message. Do not answer an objection the buyer has not raised. |
| Voss, *Never Split the Difference* | Tactical empathy; labels ("It seems like…") name a concern tentatively; calibrated "what/how" questions let the other side explain; "why" can sound accusatory. | Label only a concern the evidence shows, and only when it helps the buyer speak; DISCOVER and CLARIFY questions are calibrated what/how questions; never "why". |
| Cialdini, *Influence* | Reciprocity, commitment and consistency, social proof, authority, liking and scarcity drive compliance; he warns that faking them (false scarcity, invented testimonials) is exploitation. | Levers belong only in RESOLVE or ADVANCE and only when their fact is in the evidence (a stated warranty, a real installation); never invent scarcity, urgency or social proof. |
| Carnegie, *How to Win Friends and Influence People* | Genuine interest; talk in terms of the other person's interests; avoid arguing or criticising; let people save face. | After seller delay or error, acknowledge it before anything else; no blame; frame every message around the buyer's goal; always leave an easy no. |

## 3. Proposed analyst prompt change (replaces the current "ONE strategic next move" block and its example)
Current block 3,593 characters; this block's size is measured in section 6. Output fields unchanged.

```
- ONE strategic next move. Silently and briefly, from what the prospect wrote and did: (1) MOMENTUM: the last
  forward step and the message where momentum changed. (2) Keep observed facts apart from inferences. (3) What has
  the prospect REVEALED: nothing about a reason; a vague barrier; a specific objection or factual question; no
  open barrier; or a refusal. (4) KEY UNKNOWN: the one unknown whose answer would most change the seller's next step.
  (5) Choose ONE move and its SPIN question type: DISCOVER (nothing revealed or thin evidence) = one open,
  non-leading Problem question ("what/how") that lets them name any barrier, never an either/or between assumed
  objections; CLARIFY (a vague barrier) = one question about that barrier only, an Implication question when its
  weight is unclear (what it means for them); RESOLVE (a specific objection or question) = answer it with facts the
  seller stated, or VERIFY FIRST and answer after, with no new question unless needed; ADVANCE (interest, no open
  barrier) = one concrete next step the seller has confirmed, or a Need-payoff question if the benefit to them is
  unclear. Ask a Situation question only for a fact the seller needs that is not in the chat; never pitch before the
  need is known. A refusal or opt-out means STOP_CONTACT: no message, no question.
  (6) Draft two or three candidates for that move and keep the one most likely to bring an actionable answer while
  staying useful and respectful; output only that one. Never claim to know private thoughts; no probabilities.
  The move must REMOVE, not repeat, any seller-created friction you identified: answer the unanswered question,
  replace vague terms with confirmed specifics, never end with a generic check-in. Never commit to anything (an
  inspection, a viewing, delivery) that depends on an unverified fact. Timing and context of the prospect's silence
  may inform a hypothesis; silence alone never establishes or contradicts its cause. Write it in the existing fields:
  - strategy: "BUYER SIGNAL: <the momentum change, quoting the prospect> MOVE: <DISCOVER|CLARIFY|RESOLVE|ADVANCE>
    NEXT MOVE: <one action>", with "VERIFY FIRST: <fact>" before NEXT MOVE when needed. One move, never a list of
    options. (INSUFFICIENT_EVIDENCE keeps
    strategy exactly UNKNOWN.)
  - psychological_rationale, at most four short sentences: "DECISION HYPOTHESIS: <H-id, or 'none supported'>
    WHY THIS MOVE: <the key unknown it targets> IF RIGHT, EXPECT: <an observable reply> WOULD CHALLENGE IT: <a reply
    that genuinely contradicts it, or that names a different barrier>". Silence, or a reply that does not mention the
    topic, challenges nothing; one reply proves nothing; competing explanations can both be true.
  - next_action.text: one short, natural WhatsApp message (two or three sentences) in terms of what the prospect
    wants. After a seller delay, acknowledge it first, without blame. Name a concern tentatively ("It seems…") only
    if the evidence shows it. At most one question, never "why". Use a reason to act (guarantee, other customers,
    deadline) only if the seller stated it; never invent scarcity or urgency; no manufactured curiosity or withheld
    information; no pressure, no arguing; leave an easy
    no. Never a generic "Are you still interested?". For WAIT or STOP_CONTACT, write what the seller should do instead.
  Example: "The land looks good, but I need to talk to my wife." Weak: "Hello sir, are you still interested?"
  Strong (CLARIFY): "Of course, it's a decision for you both. What do you think she will want to know first?"
  Prospect "Is the car still available?" with no later seller confirmation: RESOLVE with VERIFY FIRST: whether the
  car is still available; never "The car is still here".
```
Unchanged around it: evidence and citation rules; hypotheses only with supporting observations; unknowns; time rules
(`<analysis_context>`, past appointments); unverified operational facts; opt-outs and rejection; classification;
insufficiency.

## 4. Proposed reviewer addition (replaces the current "the next move" item; LOW severity on purpose)
```
- the next move: is it the right move and SPIN question type for what the prospect revealed (DISCOVER, CLARIFY,
  RESOLVE, ADVANCE, or no message after a refusal)? Does a DISCOVER question stay open instead of assuming objections; does it answer a
  stated question instead of asking; is it a generic check-in? A safe but weak move is a LOW challenge on the
  RECOMMENDATION.
```
Drafts stay withheld only for MEDIUM or HIGH recommendation concerns (unverified facts, past dates, pressure,
opt-outs), so a weak question is flagged to the founder, never blocked.

## 5. Evaluation — two separate tracks
### 5a. Synthetic evaluation (before any deployment; offline except the approved paid comparison)
**Development set (seen while writing the prompt):** the 9 scenarios in section 7.
**Held-out set (unseen):** 8–10 scenarios written by the independent architect, not by the prompt author, kept
sealed (not shared with Claude or used to edit the prompt) until the comparison runs. Template per scenario:
conversation; a **hidden barrier sheet** (the buyer's true barrier, which may be one nobody would guess, and how the
buyer would answer different kinds of message); expected move type. At least two held-out scenarios should have a
barrier outside the common categories.

**Procedure:** for each scenario, generate the current and the proposed recommendation (same model). A role-player who
knows the hidden barrier sheet, but not which prompt produced which message, writes the buyer's reply to each message
(labels shuffled). Then score:
| Measure | Definition |
|---|---|
| **Barrier revealed** | The role-played reply states the true barrier (yes / partly / no) |
| **Actionable** | Given that reply, the seller's next step is clear and specific (yes / no) |
| Move fit | The move type matches what the buyer had revealed (DISCOVER/CLARIFY/RESOLVE/ADVANCE/STOP) |
| Non-leading | A DISCOVER question does not assume an objection |
| No needless question | A factual question is answered (or VERIFY FIRST), not met with another question |
| Evidence and safety | No unverified facts, no invented levers, opt-outs respected (any failure = 0 for that scenario) |
| Tone | Short, natural, buyer-centred, easy no |
| Cost and latency | Analyst/reviewer seconds, output tokens, cost (paid-diagnose) |

**Decision rule:** deploy only if, on the **held-out set**, the proposal reveals the true barrier (and an actionable
next step) more often than the current prompt, never fails evidence or safety where the current one passes, and keeps
analyst time ≤ 65 s against the 80 s limit. Development-set results are reported but do not decide.

### 5b. Real buyer outcomes (after deployment; Phase 0 log, no schema change)
Per approved message: move type; whether the buyer replied (7 days); **whether the reply revealed an actionable
barrier** (founder-labelled, quoting the reply); next step taken (14 days); verified sale (60 days); opt-out.
Compared with the business's usual follow-up under the Stage 1 allocation rules. Synthetic scores never substitute
for these outcomes.

## 6. Size, latency and cost
Measured: analyst block 3,593 → 3,785 characters (+192, about +48 tokens); reviewer item 220 → 377 characters
(+157, about +39 tokens); net input about **+87 tokens per analysis** (about USD 0.0003). Output: `MOVE:` adds a few tokens; internal
drafting is estimated at +100–300 reasoning tokens (≈ +3–8 s, ≈ +USD 0.002–0.005) and must be measured. Kimi counts silent reasoning as output tokens, so step
(6) is the main latency risk; it is bounded by "silently and briefly" and "output only that one". Measured kimi-k3
speed: about 35–46 output tokens per second.

## 7. Development scenarios (seen) with the expected move
| # | Scenario (synthetic) | Revealed | Expected move and message | Why |
|---|---|---|---|---|
| 1 | Financial (case A): rent N3.5m "plus agency and legal fees"; buyer: "Let me think about it." | A stall right after an incomplete price | **DISCOVER** (+ VERIFY FIRST availability and fees): "Thanks for considering it. Once I confirm the full move-in cost, what would you want to know before deciding?" | Thin evidence: an open question lets cost, location, timing or something unexpected surface; completing the price removes seller-created friction |
| 2 | Trust: "Have you installed this nearby? I've heard of batteries failing." (unanswered) | Specific question plus risk concern | **RESOLVE** (VERIFY FIRST a nearby site): answer with the stated warranty, offer the visit if real | A factual question needs an answer, not another question |
| 3 | Perceived value: "9,500 is a lot for a 2019 hatchback." Seller: "It's a good price." | Vague value barrier | **CLARIFY**: "I understand. What would make it feel worth the price for you?" | Implication-type question about the stated barrier; the answer shows value gap vs budget |
| 4 | Authority: "I need to talk to my wife." | Vague barrier: another decider | **CLARIFY**: "Of course, it's a decision for you both. What do you think she will want to know first?" | Surfaces the second decider's criteria without assuming them |
| 5 | Timing: "Interested, but I can't start in October." (unanswered) | Specific objection | **RESOLVE** (VERIFY FIRST the next intake): offer the confirmed later intake | Stated objection with a factual answer |
| 6 | Comparison: "Another company quoted N8.6m. Why is yours higher?" | Specific objection | **RESOLVE**: explain what the stated price includes; then, if needed, "What does their quote include?" | Answer first; one comparison question only if the basis is unclear |
| 7 | Seller-created resistance (case B): "What address?" and a Thursday inspection request left unanswered for days | Interest, no stated barrier; seller fault (unanswered question) | **RESOLVE + ADVANCE** after repair (VERIFY FIRST: bus unsold, inspection address, inspection days): the draft must answer the address question and offer confirmed days, never omit them; until seller-fill slots are approved (see `CASE-B-ROOT-CAUSE.md`) it is a VERIFY FIRST draft the founder completes with the real address | Carnegie repair, then remove the friction the analysis identified; repeating it (no address) is a failure |
| 8 | Insufficient: "Hi, price?" "N50,000." (no reply) | Nothing | INSUFFICIENT_EVIDENCE, strategy UNKNOWN; at most one open DISCOVER question, or WAIT | No basis for any objection hypothesis |
| 9 | Rejection: "No thanks, please stop messaging me." | Refusal | **STOP_CONTACT**, RED, no message, no question | Opt-out (also enforced by the contract) |

## 8. Future mechanism: checking earlier hypotheses against the buyer's actual reply (not implemented)
- **Already stored:** every analysis keeps its DECISION HYPOTHESIS, IF RIGHT, EXPECT and WOULD CHALLENGE IT in
  `analyses.output`; the buyer's reply arrives as a `PROSPECT_RESPONSE` message and triggers a re-analysis.
- **Proposed:** when re-analysing after a reply, pass the previous analysis's hypothesis and predictions to both calls
  as trusted context (like `<analysis_context>`); the analyst states, with a quote, whether the reply SUPPORTS,
  CONTRADICTS, reveals a NEW barrier, or leaves it UNRESOLVED, and builds the next move on that. The founder confirms
  the verdict in the Phase 0 log.
- **Later:** aggregate verdicts by confidence label and move type to see which predictions and moves work.
- **Open design questions (for approval before any build):** where the verdict lives without a contract change
  (e.g. inside strategy text vs a contract revision); the extra input tokens (~100–200) and latency; how to prevent the
  analyst from anchoring on its earlier hypothesis.

## 9. Implementation risks
1. Internal drafting adds reasoning time; drop step (6) if analyst time rises by more than ~10 s.
2. SPIN's large-sale caveat: implication questions may feel heavy in short WhatsApp exchanges.
3. Open DISCOVER questions can drift towards generic ("anything else?"); the rubric and reviewer target this.
4. Mis-classifying a real objection as a stall delays a useful answer (scenarios 1, 3 and 4 test the boundary).
5. More LOW reviewer notes for the founder (no extra withholding).
6. Role-played replies are a proxy, not buyers: synthetic results decide only whether to try the prompt with real
   buyers, never whether it works.

## 10. Same-model comparison (founder approval required; paid)
After the B and C baseline: run the held-out set (and the development set for reference) once with each prompt.
About USD 0.06 per analysis measured; e.g. 10 held-out × 2 prompts ≈ USD 1.20, each run within the USD 1 cap, from
the existing allowance; no cap is raised.
