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
const problems = (b: Record<string, unknown>, status = 'COMPLETE', ctx?: { nowMs: number; timeZone?: string }) => analystContractProblems(status, b, evidence, ctx);
// Stage 3D: a WAIT's prepared follow-up (event-based, grounded in the prospect's own words)
const FU = { message: 'Hope the search went well, sir. What did your lawyer need to see from us?', send_date: null, send_time: null,
  condition: 'when the lawyer has finished the search', timing_basis: 'The prospect tied the next step to the search, with no date.',
  timing_quote: 'before my lawyer finishes the search', timing_status: 'GROUNDED' };
const withFollowUp = (b: ReturnType<typeof body>, fu: unknown) => ({ ...b, recommendation: { ...b.recommendation, follow_up: fu } });
const waitBody = (fu: unknown) => withFollowUp(body([], [], 'BUYER SIGNAL: x MOVE: WAIT NEXT MOVE: wait for the search', 'WAIT', 'Wait for the search.', 'UNKNOWN'), fu);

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
  expect(problems(withFollowUp(body([], [], 'MOVE: WAIT NEXT MOVE: wait until Tuesday', 'WAIT', 'Wait until Tuesday.', 'UNKNOWN'), FU))).toEqual([]);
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
  // a valid answer still goes to the reviewer and is stored as rre-analysis/4
  const db2 = new FakeDb(await manifest());
  const provider2 = new FakeProvider({ ANALYST: ok(analystAnswer(M1, M2)) as never, REVIEWER: ok(reviewAnswer('UPHOLD')) as never });
  expect(await runAnalysisPipeline(CASE, { founderDb: db2, serviceDb: db2, provider: provider2, logger: new MemoryLogger(), config: CONFIG })).toMatchObject({ outcome: 'COMPLETED' });
  expect(provider2.requests.map((r) => r.role)).toEqual(['ANALYST', 'REVIEWER']);
  expect(db2.completions[0].output!.contract_version).toBe('rre-analysis/4');
});

// ---------------------------------------------------------------- Stage 3D: the prepared follow-up of a WAIT

test('3D: WAIT needs a prepared follow-up; STOP and every other move carry none; INSUFFICIENT_EVIDENCE carries none', () => {
  expect(problems(waitBody(FU))).toEqual([]);
  expect(problems(waitBody(null))).toEqual(['MOVE: WAIT needs recommendation.follow_up: the prepared message and when to send it (date, or an event-based condition)']);
  expect(problems(withFollowUp(body([], [], 'MOVE: STOP NEXT MOVE: close', 'STOP_CONTACT', 'Do not contact.', 'DO_NOT_PURSUE'), FU)))
    .toContain('recommendation.follow_up is only for MOVE: WAIT (a message prepared for later); STOP and every other move carry none');
  expect(problems(withFollowUp(body([], []), FU))).toContain('recommendation.follow_up is only for MOVE: WAIT (a message prepared for later); STOP and every other move carry none');
  expect(problems(withFollowUp(body([], [], 'UNKNOWN', 'WAIT', 'Wait.', 'UNKNOWN'), FU), 'INSUFFICIENT_EVIDENCE'))
    .toContain('recommendation.follow_up is only for MOVE: WAIT (a message prepared for later); STOP and every other move carry none');
  expect(problems(waitBody('tomorrow'))).toContain('recommendation.follow_up must be an object or null');
});

test('3D: grounded calendar timing — a real date, the quote verbatim from the conversation, never before the analysis date (business time zone)', () => {
  // the prospect states the day in full; the date-only checks are judged against a quote that fixes 2 Dec / 7 Dec
  const ev = (day: string) => ({ messages: [{ id: T, kind: 'PASTED_CONVERSATION', body: `${TRANSCRIPT}\n[6] CUSTOMER · Today 09:20 · "I am back on ${day}."` }], screenshots: [] });
  const p2 = (b: Record<string, unknown>, day: string, ctx?: { nowMs: number; timeZone?: string }) => analystContractProblems('COMPLETE', b, ev(day), ctx);
  const dated = { ...FU, condition: null, send_date: '2026-12-07', send_time: '10:00', timing_quote: 'I am back on 7 December 2026' };
  const early = { ...dated, send_date: '2026-12-02', timing_quote: 'I am back on 2 December 2026' };
  const now = Date.UTC(2026, 11, 3, 12); // 2026-12-03 in Lagos
  expect(p2(waitBody(dated), '7 December 2026', { nowMs: now })).toEqual([]);
  expect(p2(waitBody(early), '2 December 2026', { nowMs: now }))
    .toEqual(['recommendation.follow_up.send_date 2026-12-02 is before the analysis date in the business time zone (Africa/Lagos)']);
  // the time zone decides "today": 23:30 UTC on 2 Dec is already 3 Dec in Lagos, still 2 Dec in UTC
  const late = Date.UTC(2026, 11, 2, 23, 30);
  expect(p2(waitBody(early), '2 December 2026', { nowMs: late, timeZone: 'Africa/Lagos' })).toHaveLength(1);
  expect(p2(waitBody(early), '2 December 2026', { nowMs: late, timeZone: 'UTC' })).toEqual([]);
  // 3D-2: the date must be the one the quoted words fix; words with no day never ground a date
  expect(p2(waitBody({ ...dated, send_date: '2026-12-08' }), '7 December 2026'))
    .toEqual(['recommendation.follow_up.send_date 2026-12-08 does not match the date "7 december 2026" stated in timing_quote']);
  expect(problems(waitBody({ ...dated, timing_quote: 'Let me speak with my wife first' })))
    .toEqual(['recommendation.follow_up.send_date: timing_quote states no day or date; a date the conversation does not state is not GROUNDED (use FOUNDER_CONFIRM or an event condition)']);
  expect(problems(waitBody({ ...dated, send_date: '2026-02-30' }))).toContain('recommendation.follow_up.send_date must be a real date YYYY-MM-DD or null');
  expect(problems(waitBody({ ...dated, send_time: '25:00' }))).toContain('recommendation.follow_up.send_time must be HH:MM (24 h) or null');
  expect(problems(waitBody({ ...dated, send_date: null, condition: 'x' }))).toContain('recommendation.follow_up.send_time needs a send_date');
  expect(problems(waitBody({ ...dated, timing_quote: 'next Friday at 3pm' }))).toEqual(['recommendation.follow_up.timing_quote does not appear in the conversation']);
});

test('3D: event-based timing needs no date; uncertain timing goes to the founder (FOUNDER_CONFIRM) and is never guessed', () => {
  expect(problems(waitBody({ ...FU, send_date: null }))).toEqual([]);
  expect(problems(waitBody({ ...FU, condition: null }))).toEqual(['GROUNDED timing needs a send_date or an event-based condition']);
  expect(problems(waitBody({ ...FU, timing_quote: null }))).toEqual(['GROUNDED timing needs timing_quote: the words in the conversation that fix the time']);
  const confirm = { ...FU, condition: null, timing_quote: null, timing_status: 'FOUNDER_CONFIRM',
    timing_basis: '"later" with no date header: the founder must decide when to send.' };
  expect(problems(waitBody(confirm))).toEqual([]);
  expect(problems(waitBody({ ...confirm, send_date: '2026-12-10' })))
    .toEqual(['a timing the conversation does not fix is never guessed: FOUNDER_CONFIRM leaves send_date and send_time empty']);
  expect(problems(waitBody({ ...confirm, timing_status: 'IN_3_DAYS' }))).toContain('recommendation.follow_up.timing_status must be GROUNDED or FOUNDER_CONFIRM');
  expect(problems(waitBody({ ...confirm, timing_basis: '' }))).toContain('recommendation.follow_up.timing_basis is required: why this time, or what the founder must confirm (1-500 characters)');
});

test('3D: the prepared message — required, at most one question, no unexpected keys', () => {
  expect(problems(waitBody({ ...FU, message: '' }))).toEqual(['recommendation.follow_up.message is required (1-1000 characters)']);
  expect(problems(waitBody({ ...FU, message: 'How was the search? Shall I send the survey?' }))).toEqual(['recommendation.follow_up.message asks more than one question']);
  expect(problems(waitBody({ ...FU, send_reminder: true }))).toEqual(['recommendation.follow_up: unexpected keys send_reminder']);
});

test('3D: unauthorised commercial concessions are refused in the follow-up and in an immediate draft, unless declared with their authority', () => {
  expect(problems(waitBody({ ...FU, message: 'Hope the search went well. We can offer a discount if you decide this week.' })))
    .toEqual(['the message mentions a PRICE term ("discount") that recommendation.commercial_terms does not declare (unauthorised commercial term)']);
  expect(problems(waitBody({ ...FU, message: 'Take your time, sir. We can even arrange a payment plan.' })))
    .toEqual(['the message mentions a PAYMENT_TERMS term ("payment plan") that recommendation.commercial_terms does not declare (unauthorised commercial term)']);
  expect(problems(body([], [], 'BUYER SIGNAL: x MOVE: RESOLVE NEXT MOVE: y', 'SEND_MESSAGE', 'No problem, and there is no deposit needed now.')))
    .toEqual(['the message mentions a DEPOSIT term ("no deposit") that recommendation.commercial_terms does not declare (unauthorised commercial term)']);
  // 3D-2: the seller's "I can ask the owner to hold the price" awaits approval: it is never an authorised commitment
  const hold = 'The owner can still hold the price while your lawyer finishes the search.';
  expect(problems(waitBody({ ...FU, message: hold }))).toHaveLength(1);
  const term = (authority: string, message_use: string) => ({ term: 'hold the price', category: 'PRICE', authority, message_use,
    quote: 'I can ask the owner to hold the price' });
  const withTerms = (message: string, terms: unknown[]) => {
    const b = waitBody({ ...FU, message });
    return { ...b, recommendation: { ...b.recommendation, commercial_terms: terms } };
  };
  expect(problems(withTerms(hold, [term('SELLER_AUTHORIZED', 'COMMITS')])))
    .toEqual(['recommendation.commercial_terms[0]: the seller\'s words are tentative, refused or await approval; label it SELLER_DISCUSSED or PENDING_APPROVAL, never SELLER_AUTHORIZED']);
  expect(problems(withTerms(hold, [term('PENDING_APPROVAL', 'COMMITS')])))
    .toEqual(['recommendation.commercial_terms[0]: a message may commit to a term only when the seller explicitly authorised it (authority PENDING_APPROVAL); write a clarifying or conditional message instead']);
  const ask = 'Hope the search went well, sir. Shall I check with the owner whether he can still hold the price?';
  expect(problems(withTerms(ask, [term('PENDING_APPROVAL', 'CONDITIONAL')]))).toEqual([]);
  // the prospect asking is never the seller's authority
  expect(problems(withTerms(ask, [{ ...term('SELLER_DISCUSSED', 'CONDITIONAL'), quote: 'I won\'t pay any deposit' }])))
    .toEqual(['recommendation.commercial_terms[0]: SELLER_DISCUSSED needs words written by the seller']);
});
