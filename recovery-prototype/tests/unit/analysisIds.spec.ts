// Stage 2A-6f — identifiers. The first genuine Kimi run was rejected by the database contract:
// "observation ids must be unique and look like O1, O2, ...". The schema let ids be any string and
// the analyst prompt never stated the rule. Now the schemas enumerate the contract's id formats
// (a provider grammar cannot produce another), and both prompts state uniqueness and references.
// Synthetic values only; no provider is called.

import { expect, test } from '@playwright/test';
import {
  ANALYST_SCHEMA, REVIEWER_SCHEMA, schemaProblems, validateOutput,
} from '../../supabase/functions/_shared/analysis-pipeline/index.ts';
import { ID_LIMIT } from '../../supabase/functions/_shared/analysis-pipeline/schemas.ts';
import { ANALYST_SYSTEM, PROMPT_VERSION, REVIEWER_SYSTEM } from '../../supabase/functions/_shared/analysis-pipeline/prompts.ts';
import { merge } from '../../supabase/functions/_shared/analysis-pipeline/pipeline.ts';
import { strictSchema } from '../../supabase/functions/_shared/edge/kimiProvider.ts';
import { analystAnswer, reviewAnswer } from '../pipeline/fakes';

const CONTRACT = { O: /^O[0-9]{1,3}$/, H: /^H[0-9]{1,3}$/, C: /^C[0-9]{1,3}$/ };
type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const A = ANALYST_SCHEMA as S;
const R = REVIEWER_SCHEMA as S;

test('every id the schemas allow matches the database contract format, and only those', () => {
  const obs = A.properties.observations.items.properties.id.enum as string[];
  const hyp = A.properties.hypotheses.items.properties.id.enum as string[];
  const ch = R.properties.challenges.items.properties.id.enum as string[];
  expect(obs).toHaveLength(ID_LIMIT);
  expect(obs.every((i) => CONTRACT.O.test(i)) && hyp.every((i) => CONTRACT.H.test(i)) && ch.every((i) => CONTRACT.C.test(i))).toBe(true);
  expect(new Set(obs).size).toBe(obs.length);
  // references may only name ids of the right kind
  const h = A.properties.hypotheses.items.properties;
  expect(h.supporting_observations.items.enum).toEqual(obs);
  expect(h.contradicting_observations.items.enum).toEqual(obs);
  expect(h.competing_hypotheses.items.enum).toEqual(hyp);
  expect(A.properties.recommendation.properties.based_on_hypotheses.items.enum).toEqual(hyp);
  expect(R.properties.challenges.items.properties.target_id.enum).toEqual([...obs, ...hyp, null]);
});

test('the answer check refuses malformed ids before anything is stored', () => {
  const ok = analystAnswer('m1', 'm2');
  expect(validateOutput(ok, ANALYST_SCHEMA)).toBeNull();
  for (const bad of ['OBS1', 'o1', 'O-1', '1', `O${ID_LIMIT + 1}`, 'H1']) {
    const a = structuredClone(ok);
    a.observations[0].id = bad;
    expect(validateOutput(a, ANALYST_SCHEMA), bad).toMatch(/observations\[0\]\.id: not an allowed value/);
  }
  const ref = structuredClone(ok);
  ref.hypotheses[0].supporting_observations = ['obs-2'];
  expect(validateOutput(ref, ANALYST_SCHEMA)).toMatch(/supporting_observations\[0\]: not an allowed value/);
  const review = reviewAnswer('UPHOLD_WITH_CONCERNS', 'm1');
  expect(validateOutput(review, REVIEWER_SCHEMA)).toBeNull();
  const badTarget = structuredClone(review);
  (badTarget.challenges[0] as S).target_id = 'Hyp1';
  expect(validateOutput(badTarget, REVIEWER_SCHEMA)).toMatch(/target_id: not an allowed value/);
});

test('both schemas stay inside the structured-output limits, as sent to Anthropic and (strict) to Kimi', () => {
  for (const s of [ANALYST_SCHEMA, REVIEWER_SCHEMA]) {
    expect(schemaProblems(s)).toEqual([]);
    expect(schemaProblems(strictSchema(s as S))).toEqual([]);
  }
  // strict mode keeps the id enums intact (ids are required, so no null is added to them)
  expect((strictSchema(A) as S).properties.observations.items.properties.id.enum).toEqual(A.properties.observations.items.properties.id.enum);
});

test('the prompts state the id rules the grammar cannot enforce (uniqueness, existing references), and the version changed', () => {
  for (const rule of ['O1, O2, O3', 'H1, H2, H3', 'Every id is used exactly once', 'never give two', 'ids of observations in your answer',
    'ids of OTHER', 'never competes with itself', 'Never refer to an id you did not write']) {
    expect(ANALYST_SYSTEM, rule).toContain(rule);
  }
  for (const rule of ['C1, C2, C3', 'each id used once', 'an id that exists in the analysis under review', 'target_id null']) expect(REVIEWER_SYSTEM, rule).toContain(rule);
  expect(PROMPT_VERSION).toBe('rre-7c-eval-analyst-v11+reviewer-v10');
  expect(PROMPT_VERSION.length).toBeLessThanOrEqual(50);
});

test('merging analyst and review never renames, adds or removes an observation or hypothesis (ids pass through for the contract to judge)', () => {
  const analyst = analystAnswer('m1', 'm2');
  const dup = structuredClone(analyst);
  dup.observations[1].id = 'O1'; // a defective answer: the merge must not hide it by renumbering
  for (const a of [analyst, dup]) {
    const { analysis_status: _s, classification, ...body } = a;
    const { output } = merge({ body, classification, status: 'COMPLETE' } as never, reviewAnswer('UPHOLD_WITH_CONCERNS', 'm1'));
    expect(output.observations).toEqual(a.observations);
    expect(output.hypotheses).toEqual(a.hypotheses);
    expect(output.contract_version).toBe('rre-analysis/4');
  }
});

const flat = (t: string) => t.replace(/\s+/g, ' ');

test('strategic next move (Stage 3B): one MOVE from the prospect\'s own words, in the existing fields; no generic check-ins; reviewer checks it', () => {
  for (const rule of ['ONE next move', 'only from what the prospect wrote and did', 'BUYER SIGNAL:', 'NEXT MOVE:', 'WHY THIS MOVE:',
    'One move, never a list of options', 'INSUFFICIENT_EVIDENCE keeps strategy exactly UNKNOWN', 'ask at most ONE',
    'answer it with facts the seller stated', '"Are you still interested?"', 'silence alone never establishes a cause', 'For WAIT or STOP', 'I need to talk to my wife',
    'Never invent facts, prices or offers', 'No pressure tactics']) {
    expect(flat(ANALYST_SYSTEM), rule).toContain(flat(rule));
  }
  expect(flat(REVIEWER_SYSTEM)).toContain('is it ONE specific move grounded in the prospect\'s words');
  // size: Stage 3B adds the five-book move policy, transcript attribution and the four layers (~+2,900 characters,
  // ~+730 input tokens, ~USD 0.002 per analysis); the bound keeps further growth deliberate
  // Stage 3D adds the prepared follow-up, timing and commercial-authority rules (~+4,700 characters, ~+1,200 input tokens
  // per call, ~USD 0.007 per analysis at kimi-k3 prices)
  expect(ANALYST_SYSTEM.length + REVIEWER_SYSTEM.length).toBeLessThan(24_000);
});

test('Stage 3B: the six moves in priority order, mapped to the existing fields; five sources as one method; no forced questions or invented levers', () => {
  const a = flat(ANALYST_SYSTEM);
  expect(a).toContain('MOVE: <DISCOVER|CLARIFY|RESOLVE|ADVANCE|WAIT|STOP>');
  const order = ['STOP (opt-out', 'WAIT (a boundary', 'RESOLVE (a specific objection', 'ADVANCE (a clear need', 'CLARIFY (hesitation', 'DISCOVER (a stall'].map((x) => a.indexOf(x));
  expect(order.every((x) => x > 0)).toBe(true);
  expect([...order].sort((x, y) => x - y)).toEqual(order); // the checking order
  for (const rule of ['reasoned as one method (five sources, one judgement)', 'Is the concern already explained? Then do not ask about it again',
    'a boundary beats every commercial move', 'never a forced question', 'one open, non-leading what/how question',
    'Ask a Situation question only for a needed fact missing from the chat', 'A stall is not an objection; never answer an objection they did not raise',
    'Acknowledge only a concern the evidence shows, tentatively; never "why"', 'may appear only if the SELLER stated it',
    'Own a seller delay or mistake first, plainly; no arguing; leave an easy no', 'The move must REMOVE seller-created friction you found',
    'STOP = DO_NOT_PURSUE with STOP_CONTACT; WAIT = WAIT (pursue UNKNOWN)', 'DISCOVER and CLARIFY = one question; RESOLVE and ADVANCE = SEND_MESSAGE',
    'Never invent a commitment, discount, document, guarantee, urgency or intention', 'about THIS conversation',
    'I won\'t pay any deposit before my lawyer finishes the search', 'no question about why']) expect(a, rule).toContain(flat(rule));
  expect(a).not.toContain('Would it help if I sent the land documents'); // the old example that leaned on documents is gone
  const r = flat(REVIEWER_SYSTEM);
  for (const rule of ['Is the MOVE right (STOP, WAIT, RESOLVE, ADVANCE, CLARIFY, DISCOVER)', 'ask about a concern already explained',
    'ignore a time or boundary the prospect set', 'an invented commitment, discount, document, guarantee, urgency or intention is a HIGH challenge',
    'is a BUSINESS (seller) line presented as the prospect\'s words', 'a narrow quote stretched into a broader psychological claim']) expect(r, rule).toContain(flat(rule));
});

test('Stage 3B: transcript speakers mapped (CUSTOMER = PROSPECT, BUSINESS = SELLER); four layers kept apart; a quote supports only what it says', () => {
  const a = flat(ANALYST_SYSTEM);
  for (const rule of ['CUSTOMER = the prospect (actor PROSPECT), BUSINESS = the seller (actor SELLER)', 'SYSTEM, OTHER PERSON and UNCLEAR SPEAKER lines are never the prospect',
    'Quote words from ONE line, under the actor who wrote that line', 'never just "Ok"', 'a "replying to" preview is not the sender\'s own words',
    'Keep four layers apart: observed facts', 'A quote supports exactly what it says', 'a broader reading is a HYPOTHESIS',
    'Seller-created friction is an observed fact; that it caused hesitation or silence is a HYPOTHESIS unless the prospect said so',
    'every STATED_BY_PROSPECT hypothesis lists a PROSPECT observation quoting a prospect line that says it; otherwise label it HYPOTHESIS']) expect(a, rule).toContain(flat(rule));
});

test('no unverified operational claims; seller mistakes are observations, the cause of silence stays a hypothesis; verify first', () => {
  for (const rule of ['a draft never asserts availability or stock', '"still here"', 'a price, discount, terms, a delivery or viewing date or time',
    'unless the SELLER stated it in the evidence', 'may have changed, so present it as something to confirm',
    'Do not propose a specific day or time the seller has not', 'VERIFY FIRST: <fact>', 'true either way (no placeholders, no claim)',
    'these are facts about what the', 'WHY the prospect went quiet is a separate, unproven question', 'explanations that do not blame the seller',
    'the cause of the silence is unknown', 'never present one hypothesis as the cause', 'if the answer is not in the evidence, VERIFY FIRST instead of answering',
    'never "The car is still here"', 'only if the seller has them']) {
    expect(flat(ANALYST_SYSTEM), rule).toContain(flat(rule));
  }
  expect(ANALYST_SYSTEM).not.toContain('answer it instead of asking'); // the instruction that invited unverified answers is gone
  for (const rule of ['operational fact the seller did not state in the evidence? That is a HIGH challenge on the RECOMMENDATION',
    'presented as the cause, or with more confidence than the evidence allows']) expect(flat(REVIEWER_SYSTEM), rule).toContain(flat(rule));
});

test('v6: every hypothesis rests on evidence; unsupported possibilities go to unknowns; no forced or invented competitors', () => {
  for (const rule of ['Every hypothesis, each competing one included, lists at least one supporting observation',
    'one observation may support two competing readings', 'Never write an observation just to support a hypothesis',
    'A possibility that no observation supports is not a hypothesis: put it in unknowns',
    'If no evidence-supported competing reading exists, record the interpretation in unknowns',
    'make one a competing hypothesis only where an observation supports it', 'put unsupported ones (bought elsewhere, no longer needs it) in unknowns']) {
    expect(flat(ANALYST_SYSTEM), rule).toContain(flat(rule));
  }
  // the v5 wording that listed evidence-free competitors as if required is gone
  expect(flat(ANALYST_SYSTEM)).not.toContain('with competing hypotheses that do not blame the seller (busy, deciding with someone else, price, bought elsewhere');
  // VERIFY FIRST and the single next move are untouched
  for (const kept of ['VERIFY FIRST: <fact>', 'One move, never a list of options', 'WHY THIS MOVE:']) expect(ANALYST_SYSTEM).toContain(kept);
});

test('v7: a testable decision hypothesis in the existing fields; observed signals, not intentions; silence proves nothing; reviewer must reject on a HIGH recommendation challenge', () => {
  for (const rule of ['KEY UNKNOWN: the one fact that would most change the seller\'s next step',
    'no probabilities or percentages', 'Silence, no reply or a reply that does not mention the topic challenges nothing',
    'the most important OBSERVED signal, quoting the prospect, not an inferred intention',
    'DECISION HYPOTHESIS:', 'IF RIGHT, EXPECT:', 'as a possibility, never a promise', 'WOULD CHALLENGE IT:',
    'The H-id is one you wrote and list in based_on_hypotheses', 'at most four short sentences']) {
    expect(flat(ANALYST_SYSTEM), rule).toContain(flat(rule));
  }
  for (const kept of ['VERIFY FIRST: <fact>', 'One move, never a list of options', 'a draft never asserts availability or stock',
    'Never write an observation just to support a hypothesis', 'ask at most ONE']) expect(flat(ANALYST_SYSTEM), kept).toContain(flat(kept));
  expect(flat(REVIEWER_SYSTEM)).toContain('give the verdict REJECT_RECOMMENDATION, never UPHOLD_WITH_CONCERNS, when you raise one');
});
