// Stage 3B — deterministic checks of the analyst's answer BEFORE the paid reviewer call (analystChecks.ts).
// They mirror the database contract's wording, never relabel, and leave ambiguous attribution to the database.
import { expect, test } from '@playwright/test';
import { analystContractProblems, transcriptEntries } from '../../supabase/functions/_shared/analysis-pipeline/analystChecks.ts';
import { runAnalysisPipeline } from '../../supabase/functions/_shared/analysis-pipeline/index.ts';
import { analystAnswer, CASE, CONFIG, FakeDb, FakeProvider, M1, M2, manifest, MemoryLogger, ok, reviewAnswer } from '../pipeline/fakes';

const T = 'b0000000-0000-4000-8000-0000000000aa';
// a confirmed transcript exactly as private.render_transcript writes it (Stage 3B header)
const TRANSCRIPT = [
  'RRE confirmed transcript v3 · 5 messages · from 4 screenshot(s) · confirmed by the founder 2026-12-02 10:00 UTC · speakers: CUSTOMER = the prospect, BUSINESS = the seller',
  '[1] CUSTOMER · Today 09:05 · "I won\'t pay any deposit before my lawyer finishes the search."',
  '[2] BUSINESS · Today 08:52 · replying to Tunde (TEST): "Can I come Saturday?" · "If you can pay a deposit of ₦10m this week, I can ask the owner to hold the price."',
  '[3] CUSTOMER · Today 09:08 · EDITED · "Let me speak with my wife first',
  'and I will get back to you."',
  '[4] BUSINESS · Today 09:15 · "Ok"',
  '[5] CUSTOMER · Today 09:16 · "Ok"',
].join('\n');
const evidence = { messages: [{ id: T, kind: 'PASTED_CONVERSATION', body: TRANSCRIPT }], screenshots: [] };
const obs = (id: string, actor: string, quote: string) => ({ id, actor, behavior: 'x', evidence: [{ type: 'MESSAGE', message_id: T, quote }] });
const hyp = (id: string, basis: string, sup: string[], comp: string[] = [], confidence = 'MEDIUM') =>
  ({ id, category: 'TRUST_AND_RISK', statement: 's', basis, supporting_observations: sup, contradicting_observations: [], competing_hypotheses: comp, confidence, uncertainty: 'u' });
const body = (o: unknown[], h: unknown[], strategy = 'BUYER SIGNAL: x MOVE: RESOLVE NEXT MOVE: y', type = 'SEND_MESSAGE', text = 'No problem, sir, take the time your lawyer needs.', pursue = 'PURSUE') =>
  ({ observations: o, hypotheses: h, recommendation: { pursue, strategy, psychological_rationale: 'r', based_on_hypotheses: [], next_action: { type, text } } });
const problems = (b: Record<string, unknown>, status = 'COMPLETE') => analystContractProblems(status, b, evidence);

test('transcript entries: speakers from the labels; a reply preview and a multiline message handled', () => {
  const e = transcriptEntries(TRANSCRIPT)!;
  expect(e.map((x) => x.speaker)).toEqual(['PROSPECT', 'SELLER', 'PROSPECT', 'SELLER', 'PROSPECT']);
  expect(e[1].text).not.toContain('Can I come Saturday?'); // the preview is not the seller's words
  expect(e[2].text).toContain('Let me speak with my wife first and I will get back to you.');
  expect(transcriptEntries('Prospect: hello')).toBeNull(); // not a transcript: no attribution rules
});

test('the hosted failure is caught before the review: STATED_BY_PROSPECT resting only on seller friction', () => {
  const o = [obs('O1', 'PROSPECT', "I won't pay any deposit before my lawyer finishes the search."), obs('O2', 'SELLER', 'If you can pay a deposit of ₦10m this week')];
  expect(problems(body(o, [hyp('H1', 'STATED_BY_PROSPECT', ['O1']), hyp('H2', 'HYPOTHESIS', ['O2'], ['H1'])]))).toEqual([]);
  expect(problems(body(o, [hyp('H1', 'STATED_BY_PROSPECT', ['O1']), hyp('H2', 'STATED_BY_PROSPECT', ['O2'])])))
    .toEqual(['hypotheses[1] is not directly supported by a quoted prospect statement; label it HYPOTHESIS']);
});

test('attribution: a seller line under actor PROSPECT is caught; a reply preview is not the seller\'s words; ambiguity is left to the database', () => {
  expect(problems(body([obs('O1', 'PROSPECT', 'If you can pay a deposit of ₦10m this week')], [])))
    .toEqual(['observations[0].evidence[0]: the quote is not inside one CUSTOMER message of the transcript (actor PROSPECT)']);
  expect(problems(body([obs('O1', 'SELLER', "I won't pay any deposit")], [])))
    .toEqual(['observations[0].evidence[0]: the quote is not inside one BUSINESS message of the transcript (actor SELLER)']);
  // a reply preview is nobody's words here: no speaker owns it, so the pre-check stays silent and the database (which
  // matches the structured transcript) refuses it (supabase/tests/29_bdi_contract.test.sql)
  expect(problems(body([obs('O1', 'SELLER', 'Can I come Saturday?')], []))).toEqual([]);
  expect(problems(body([obs('O1', 'PROSPECT', 'Let me speak with my wife first and I will get back')], []))).toEqual([]); // multiline
  expect(problems(body([obs('O1', 'PROSPECT', 'Ok')], []))).toEqual([]); // both speakers said "Ok": the database decides (it refuses)
  expect(problems(body([obs('O1', 'PROSPECT', 'Words nobody wrote')], []))).toEqual(['observations[0].evidence[0]: quote does not appear in the cited message']);
});

test('hypothesis rules mirror the contract: competing reading, no HIGH guess, existing observations, no self-competition', () => {
  const o = [obs('O1', 'PROSPECT', "I won't pay any deposit")];
  expect(problems(body(o, [hyp('H1', 'HYPOTHESIS', ['O1'])]))).toContain('hypotheses[0] is a hypothesis and must name at least one competing hypothesis');
  expect(problems(body(o, [hyp('H1', 'HYPOTHESIS', ['O1'], ['H2'], 'HIGH'), hyp('H2', 'HYPOTHESIS', ['O1'], ['H1'])])))
    .toContain('hypotheses[0]: an unstated psychological hypothesis cannot be HIGH confidence');
  expect(problems(body(o, [hyp('H1', 'STATED_BY_PROSPECT', ['O9'])]))).toContain('hypotheses[0] refers to an observation that does not exist');
  expect(problems(body(o, [hyp('H1', 'STATED_BY_PROSPECT', [])]))).toContain('hypotheses[0] rests on no observation; record it as an unknown instead');
  expect(problems(body(o, [hyp('H1', 'STATED_BY_PROSPECT', ['O1'], ['H1'])]))).toContain('hypotheses[0].competing_hypotheses must name other hypotheses');
});

test('one MOVE, consistent with the recommendation; "NEXT MOVE:" is not a move; INSUFFICIENT_EVIDENCE needs none', () => {
  expect(problems(body([], []))).toEqual([]);
  expect(problems(body([], [], 'MOVE: CLARIFY NEXT MOVE: Ask what the lawyer needs', 'SEND_MESSAGE', 'What will your lawyer want to see first?'))).toEqual([]);
  expect(problems(body([], [], 'MOVE: WAIT NEXT MOVE: wait until Tuesday', 'WAIT', 'Wait until Tuesday.', 'UNKNOWN'))).toEqual([]);
  expect(problems(body([], [], 'MOVE: STOP NEXT MOVE: close', 'STOP_CONTACT', 'Do not contact.', 'DO_NOT_PURSUE'))).toEqual([]);
  expect(problems(body([], [], 'NEXT MOVE: send it'))).toEqual(['recommendation.strategy must name exactly one MOVE: DISCOVER, CLARIFY, RESOLVE, ADVANCE, WAIT or STOP']);
  expect(problems(body([], [], 'MOVE: RESOLVE then MOVE: ADVANCE'))).toEqual(['recommendation.strategy must name exactly one MOVE: DISCOVER, CLARIFY, RESOLVE, ADVANCE, WAIT or STOP']);
  expect(problems(body([], [], 'MOVE: DISCOVER', 'SEND_MESSAGE', 'Here is the brochure.'))).toEqual(['MOVE: DISCOVER needs one question as the next action']);
  expect(problems(body([], [], 'MOVE: STOP', 'SEND_MESSAGE', 'Hello.'))).toEqual(['MOVE: STOP needs DO_NOT_PURSUE and STOP_CONTACT']);
  expect(problems(body([], [], 'MOVE: ADVANCE', 'SEND_MESSAGE', 'Saturday? Or Sunday?'))).toEqual(['the message asks more than one question']);
  expect(problems(body([], [], 'UNKNOWN', 'WAIT', 'Wait.', 'UNKNOWN'), 'INSUFFICIENT_EVIDENCE')).toEqual([]);
});

test('pipeline: an answer the contract would reject stops BEFORE the reviewer is paid; recorded as a contract rejection; nothing relabelled', async () => {
  const bad = analystAnswer(M1, M2);
  (bad.hypotheses as Record<string, unknown>[])[1].basis = 'STATED_BY_PROSPECT'; // H2 rests on O1 (PROSPECT, quoted) -> still valid
  (bad.observations as Record<string, unknown>[])[0].actor = 'SELLER'; // now H2 rests on a SELLER observation only
  const db = new FakeDb(await manifest());
  const provider = new FakeProvider({ ANALYST: ok(bad) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  const result = await runAnalysisPipeline(CASE, { founderDb: db, serviceDb: db, provider, logger: new MemoryLogger(), config: CONFIG });
  expect(result).toMatchObject({ outcome: 'REJECTED', code: 'CONTRACT_REJECTED' });
  expect(provider.requests.map((r) => r.role)).toEqual(['ANALYST']); // no reviewer call
  const c = db.completions[0];
  expect(c.status).toBe('ERROR');
  expect(c.output).toBeNull();
  expect(c.error).toMatch(/^REJECTED by analysis contract rre-analysis\/1 \(checked before the review; no reviewer call\): hypotheses\[1\] is not directly supported/);
  expect(c.inputTokens).toBe(1000); // the analyst only
  // a valid answer still goes to the reviewer and is stored as rre-analysis/3
  const db2 = new FakeDb(await manifest());
  const provider2 = new FakeProvider({ ANALYST: ok(analystAnswer(M1, M2)) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  expect(await runAnalysisPipeline(CASE, { founderDb: db2, serviceDb: db2, provider: provider2, logger: new MemoryLogger(), config: CONFIG })).toMatchObject({ outcome: 'COMPLETED' });
  expect(provider2.requests.map((r) => r.role)).toEqual(['ANALYST', 'REVIEWER']);
  expect(db2.completions[0].output!.contract_version).toBe('rre-analysis/3');
});
