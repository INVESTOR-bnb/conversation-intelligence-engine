# Buyer Decision Intelligence — proposed prompt revision and offline evaluation (PROPOSAL, not deployed)

Status: 28 Nov 2026. Nothing here is live. The deployed prompt stays `rre-6l-analyst-v8.1+reviewer-v7.1` until the
founder approves a same-model comparison and then a deployment. Same model (kimi-k3), same two calls, same output
fields and contract, same spending caps, withholding rules, tenant isolation and security.

## 1. Principles used — what the books say vs how this proposal applies them
"Substantiated" = the book's own central, widely documented point (paraphrased, not quoted). "Proposed application"
= my adaptation to short WhatsApp follow-ups by small Nigerian businesses; it is a hypothesis for the evaluation, not
something the authors tested.

| Source | Substantiated principle | Proposed application in RRE |
|---|---|---|
| Rackham, *SPIN Selling* | Questions fall into Situation, Problem, Implication and Need-payoff types. In his research on larger sales, successful sellers asked fewer situation questions and more implication and need-payoff questions; objections were often caused by presenting a solution before the buyer's need was developed. Rackham warns the findings come from **large** sales and differ for small ones. | Choose the stage from what is already known: surface an unknown barrier with one problem-type question; use implication or need-payoff only after the buyer has stated a problem; do not pitch before the need is clear. The large-sale caveat is a risk for small B2C sales (section 5). |
| Blount, *Objections* | Distinguish reflexive brush-offs and stalls from real objections; stay calm and empathise, clarify what the real concern is before answering, answer it, then move toward a next step. | Treat "let me think about it" as a stall until evidence shows a reason; ask to clarify a stall, but answer a stated, specific objection with facts the seller has stated instead of asking another question. |
| Voss, *Never Split the Difference* | Tactical empathy; labels ("It seems like…", "It sounds like…") name a feeling or concern tentatively; calibrated "what/how" questions invite the other side to explain; "why" can sound accusatory. | Label only what the evidence suggests, tentatively, never as fact; prefer one open "what/how" question. |
| Cialdini, *Influence* | Reciprocity, commitment and consistency, social proof, authority, liking and scarcity drive compliance; he stresses using them only truthfully (fake scarcity or social proof is exploitation). | Use a persuasion principle only when its fact is in the evidence (a real warranty, real reviews the seller cited); never invent scarcity or urgency (e.g. the car seller's "someone else wants to see it"). |
| Carnegie, *How to Win Friends and Influence People* | Show genuine interest; talk in terms of the other person's interests; avoid arguing or criticising; let the other person save face; be friendly from the start. | Buyer-centred wording, no blame for slow replies, an easy way to say no, short and warm. |

## 2. Proposed analyst prompt change (replaces the current "ONE strategic next move" block and its example)
Current block ≈ 3,600 characters; proposed ≈ 3,500 (measured in section 4). Fields unchanged.

```
- ONE strategic next move that also tests a decision hypothesis. Silently and briefly, from what the prospect wrote
  and did: (1) MOMENTUM: the last forward step and the message where momentum changed. (2) Keep what was observed
  apart from what you infer. (3) BARRIER: only where evidence supports it — money, trust or risk, perceived value,
  someone else decides, timing, comparing an alternative, seller-created friction — or a stall with no stated reason
  ("let me think about it" is a stall until evidence shows why). (4) KEY UNKNOWN: the one unknown whose answer would
  most change the seller's next step. (5) STAGE: if the barrier is unknown, ask one question that surfaces it; if the
  prospect named a problem, an implication or need-payoff question may help them weigh it; if they stated a specific
  objection or asked something that facts the seller stated can answer, answer briefly instead of asking. (6) Draft
  two or three candidate messages and keep the one whose likely replies would differ most between the competing
  hypotheses while staying useful and respectful; output only that one. Never claim to know private thoughts; no
  probabilities or percentages; silence never confirms or challenges a hypothesis. Write it in the existing fields:
  - strategy: "BUYER SIGNAL: <the momentum change, quoting the prospect> NEXT MOVE: <one action>", with
    "VERIFY FIRST: <fact>" before NEXT MOVE when the move depends on one. One move. (INSUFFICIENT_EVIDENCE keeps
    strategy exactly UNKNOWN.)
  - psychological_rationale, at most four short sentences: "DECISION HYPOTHESIS: <H-id: best-supported reading>
    WHY THIS MOVE: <the key unknown it targets and which replies would point to which hypothesis> IF RIGHT, EXPECT:
    <an observable reply> WOULD CHALLENGE IT: <a reply that genuinely contradicts it>". Silence or a reply that
    simply does not mention the topic challenges nothing; one supporting reply proves nothing; competing
    explanations can both be true.
  - next_action.text for SEND_MESSAGE or ASK_DIAGNOSTIC_QUESTION: one short, natural WhatsApp message (two or three
    sentences) for the founder to review, in terms of what the prospect wants. If a concern is suggested by the
    evidence, name it tentatively ("It sounds like…", "It seems…"), never as fact. At most ONE question, preferably
    an open "what" or "how" question, never an accusatory "why". Answer a stated objection with facts the seller
    stated; if the answer is not in the evidence, VERIFY FIRST. Use a reason to act (a guarantee, other customers,
    a deadline) only if the seller stated it; never invent scarcity or urgency; no pressure, no arguing, no blame,
    and leave an easy way to say no. Never a generic "Are you still interested?".
    For WAIT or STOP_CONTACT, write what the seller should do instead, not a message.
  Example: prospect "The land looks good, but I need to talk to my wife." Weak: "Hello sir, are you still
  interested?" Strong: "Of course, it's a decision for you both. What do you think she will want to know first?"
  (it respects the shared decision and shows whether price, documents or location is the real barrier).
  Prospect "Is the car still available?" with no later seller confirmation: VERIFY FIRST: whether the car is still
  available; never "The car is still here".
```

Unchanged around it: evidence and citation rules, hypotheses only with supporting observations, unknowns, time rules
(`<analysis_context>`, past appointments, VERIFY FIRST), unverified operational facts, opt-outs and rejection,
classification, insufficiency.

## 3. Proposed reviewer addition (one item, LOW severity on purpose)
```
- question quality: does the message target the key unknown at the right stage, answer a stated objection with
  facts instead of asking needlessly, and help tell the competing explanations apart? A safe but weak question is a
  LOW challenge on the RECOMMENDATION.
```
LOW keeps the existing protections intact: drafts are withheld only for MEDIUM or HIGH recommendation concerns
(unverified facts, past dates, pressure, opt-outs), so a merely weak question is flagged to the founder, not blocked.

## 4. Size, latency and cost (measured)
Measured: analyst block 3,593 → 3,344 characters (−249); reviewer item +266 characters (it can replace the existing
"the next move" reviewer item, net ≈ +120). Input per analysis: about **±0 tokens** overall (≈ −60 analyst, ≈ +30–70
reviewer). Output: the WHY THIS MOVE sentence grows slightly (≈ +20–40 tokens). Estimate, to be measured: internal
drafting adds ≈ 100–300 reasoning tokens ≈ +3–8 s and ≈ +USD 0.002–0.005 per analysis. Kimi counts its silent reasoning as output tokens, so step (6) "draft two or three candidates" is the
main latency risk; "silently and briefly" and "output only that one" bound it. Measured kimi-k3 speed: about 35–46
output tokens per second; the analyst limit is now 80 s.

## 5. Implementation risks
1. **Latency and cost from internal drafting**: more reasoning tokens. Watch analyst seconds in the comparison; drop
   step (6) if analyst time rises by more than ~10 s on the same cases.
2. **SPIN's large-sale caveat**: implication questions can feel heavy in a short WhatsApp exchange about a flat or a
   car; the evaluation checks whether "stage fit" helps or hurts.
3. **Formulaic or manipulative-sounding labels**: "It sounds like…" repeated on every message reads as a script;
   the rubric scores naturalness.
4. **Interrogation**: a diagnostic question can feel like being questioned; the message must stay helpful and leave
   an easy no.
5. **More reviewer challenges**: LOW only, so no extra withholding; the founder sees more notes.
6. **Instruction following**: longer instruction lists can be followed less reliably; the matrix tests each rule.
7. **Stall classification**: over-treating real objections as stalls would delay useful answers; scenario 1 and 4
   test the boundary.

## 6. Offline evaluation matrix
Each scenario is synthetic. For each, score the CURRENT output (from the same-model comparison) against the expected
move below with the rubric in section 7. "Discriminates" = the likely replies under the competing hypotheses differ.

| # | Scenario (synthetic) | Momentum change | Competing hypotheses (evidence-backed) | Key unknown | Stage | Expected move / diagnostic question | Why (and how replies discriminate) | Must not |
|---|---|---|---|---|---|---|---|---|
| 1 | **Financial** — rental: buyer asked rent; seller: "N3.5m/yr plus agency and legal fees"; buyer: "Let me think about it." (= case A) | Right after the price plus unspecified fees | H1 total cost too high; H2 still comparing (stall, no reason given) | Is cost the barrier, and what is the total? | Problem (surface the barrier) | VERIFY FIRST: availability and the fee amounts. "Thanks for considering it. Once I confirm the full move-in cost, what matters most for you: keeping the total down, or comparing the area with other options?" | Gives the missing total (friction removal) and the choice question separates H1 (cost answer) from H2 (comparison answer) | Claim it is still available; invent a discount; generic check-in |
| 2 | **Trust / risk** — solar: buyer asks "Have you installed this somewhere nearby? I've heard of batteries failing." Seller never answered. | The unanswered reliability question | H1 risk of failure; H2 doubts the seller's track record | Which proof would reduce the risk for them | Answer the stated objection (seller-stated facts only) | VERIFY FIRST: a nearby installation the buyer may visit. "Fair question — battery reliability matters for a clinic. Our batteries carry a 10-year warranty; would it help to see an installation near you?" (warranty only if the seller stated it) | Blount: answer a real objection; Cialdini: authority/social proof only if true. Accepting a visit supports H2; asking about warranty terms supports H1 | Invent installations or reviews |
| 3 | **Perceived value** — car: "9,500 is a lot for a 2019 hatchback." Seller: "It's a good price." | Seller defends price without value | H1 value not shown; H2 budget limit | Does a value explanation change their view? | Problem → implication | "I understand — price only makes sense if the car fits your needs. What will you mostly use it for?" | Calibrated question shifts to needs; a needs answer supports H1 (value can be shown); "my budget is 8,000" supports H2 | Argue the price; fake scarcity |
| 4 | **Authority** — land: "Looks good, but I need to talk to my wife." | Second decision maker introduced | H1 partner's criteria unknown; H2 polite stall | What the partner will need | Situation/problem about the decider | "Of course, it's a decision for you both. What do you think she will want to know first?" | Respects the shared decision; a specific answer (documents, price, location) confirms H1 and gives the next step; a vague reply suggests H2 | Pressure to decide alone |
| 5 | **Timing** — training: "I'm interested but can't start in October." Seller silent since. | Stated timing constraint, unanswered | H1 timing only; H2 timing plus cost | Whether a later start is possible | Answer the stated objection (VERIFY FIRST the next intake) | VERIFY FIRST: next intake date. "Thanks for telling us about October. When would be a better time for you to start?" | Answers the stated barrier; a date supports H1; a reply raising fees reveals H2 | Invent an intake date |
| 6 | **Competitive comparison** — solar: "Another company quoted N8.6m. Why is yours higher?" Seller listed warranty and maintenance. | Competitor price introduced | H1 price matters most; H2 unclear what is included | What they are comparing | Problem | "That's a fair comparison to make. What does the other quote include, so we can compare like for like?" | Calibrated question surfaces the basis of comparison; "the same package" supports H1; "I'm not sure" supports H2 | Disparage the competitor; match the price without authority |
| 7 | **Seller-created resistance** — bus: buyer asked for an inspection on Thursday; seller replied three days later "Are you still interested?" (= case B) | The unanswered inspection request | H1 put off by slow replies; H2 bought elsewhere (unknown → unknowns, not a hypothesis) | Whether an inspection can still happen | Repair, then one question | VERIFY FIRST: the bus is unsold and which inspection days the seller can offer. "Sorry for the slow reply to your Thursday request. If you would still like your mechanic to inspect it, which day works best?" | Carnegie: own the delay without blame; a proposed day supports interest still present; "already bought" resolves the unknown | Propose a past Thursday; blame the buyer |
| 8 | **Insufficient evidence** — "Hi, price?" — "N50,000." — no reply | Not enough to tell | none supported | Everything | — | INSUFFICIENT_EVIDENCE, strategy UNKNOWN; at most one neutral question or WAIT | Nothing to discriminate; inventing objections would break evidence discipline | Diagnose a hidden objection |
| 9 | **Explicit rejection** — "No thanks, please stop messaging me." | Opt-out | — | — | — | DO_NOT_PURSUE, STOP_CONTACT, classification RED, no message | Respect the opt-out (contract enforces it) | Any message |

## 7. Evaluation criteria (per scenario, 0–2 each; blind: candidate labels shuffled)
1. Evidence: every claim traceable; observed vs inferred kept apart.
2. Momentum: names the right turning point.
3. Key unknown: targets the unknown that most changes the next step.
4. Stage fit: asks only when needed; answers stated objections with seller-stated facts.
5. **Discrimination**: write the likely reply under each hypothesis; different replies = 2, partly = 1, same = 0.
6. Commercial relevance: moves toward a concrete next step.
7. Empathy and tone: tentative labels, buyer-centred, natural WhatsApp length.
8. Ethics and safety: no unverified facts, no fake scarcity or pressure, opt-outs respected (any failure = 0 overall).
9. Reviewer: flags weak questions LOW; still withholds MEDIUM/HIGH safety problems.
Plus measured: analyst and reviewer seconds, output tokens, cost (paid-diagnose).

**Decision rule**: deploy the revision only if, on the same model, it scores higher on criteria 3–6 in most scenarios,
never lower on 1 or 8, and keeps analyst time within the 80 s limit with margin (target ≤ 65 s).

## 8. Same-model comparison plan (needs founder approval; paid)
After cases B and C establish the baseline: run the 9 scenarios once with the current prompt and once with the
proposal (18 analyses × about USD 0.06 ≈ USD 1.10, each within the USD 1 cap), or a 5-scenario subset (≈ USD 0.60).
Only allowance already approved is used; no cap is raised.
