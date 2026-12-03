// Stage 3D — commercial decision delivery: a WAIT is a timed, prepared message (rre-analysis/4). Offline: the merge, the
// evidence timestamps and business time zone given to the model, the prompt rules, and the founder/business UI logic.
// The database rules are tested in supabase/tests/31_commercial_delivery.test.sql and tests/pipeline/pipeline-db.spec.ts.
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { merge, REJECTED_RECOMMENDATION } from '../../supabase/functions/_shared/analysis-pipeline/pipeline.ts';
import { analystContent, ANALYST_SYSTEM, evidenceParts, PROMPT_VERSION, reviewerContent, REVIEWER_SYSTEM } from '../../supabase/functions/_shared/analysis-pipeline/prompts.ts';
import { ANALYST_SCHEMA, FOLLOW_UP } from '../../supabase/functions/_shared/analysis-pipeline/schemas.ts';
import { schemaProblems, validateOutput } from '../../supabase/functions/_shared/analysis-pipeline/structuredOutput.ts';
import { loadEvidence } from '../../supabase/functions/_shared/analysis-pipeline/evidence.ts';
import { parseAnalysisOutput, proposedMessage, type AnalysisRow } from '../../src/live/analysis';
import { decisionStart, SEND_ONLY_IF_NO_REPLY, timingStart, timingText, validateDecision } from '../../src/live/workflow';
import { analystAnswer, CASE, FakeDb, M1, M2, manifest, reviewAnswer } from '../pipeline/fakes';

const flat = (t: string) => t.replace(/\s+/g, ' ');
const FU = { message: 'Hope the viewing day suits you. What would you most like to check on the car?', send_date: '2026-12-12', send_time: '10:00',
  condition: null, timing_basis: "'Saturday' written on Tue 8 Dec 2026 -> Sat 12 Dec 2026", timing_quote: 'Can I see it on Saturday', timing_status: 'GROUNDED' };
const waitAnalyst = (follow_up: unknown = FU) => {
  const a = analystAnswer(M1, M2, { classification: null, recommendation: { pursue: 'UNKNOWN', strategy: 'BUYER SIGNAL: x MOVE: WAIT NEXT MOVE: wait',
    psychological_rationale: 'r', based_on_hypotheses: [], next_action: { type: 'WAIT', text: 'Wait until after Saturday.' }, follow_up } });
  const { analysis_status: _s, classification, ...body } = a;
  return { status: 'COMPLETE' as const, classification: classification as null, body, detected: [] };
};

test('schema: follow_up is an optional, nullable object inside the provider-accepted subset; an answer without it still conforms', () => {
  expect(schemaProblems(ANALYST_SCHEMA)).toEqual([]);
  const rec = (ANALYST_SCHEMA as { properties: { recommendation: { required: string[]; properties: Record<string, { type: string[] }> } } }).properties.recommendation;
  expect(rec.required).not.toContain('follow_up');
  expect(rec.properties.follow_up.type).toEqual(['object', 'null']);
  expect(Object.keys((FOLLOW_UP as { properties: object }).properties)).toEqual(['message', 'send_date', 'send_time', 'condition', 'timing_basis', 'timing_quote', 'timing_status']);
  expect(validateOutput(analystAnswer(), ANALYST_SCHEMA)).toBeNull(); // a v9 answer (no follow_up) is still schema-valid
  expect(validateOutput({ ...analystAnswer(), recommendation: { ...analystAnswer().recommendation, follow_up: FU } }, ANALYST_SCHEMA)).toBeNull();
  expect(validateOutput({ ...analystAnswer(), recommendation: { ...analystAnswer().recommendation, follow_up: { ...FU, timing_status: 'IN_3_DAYS' } } }, ANALYST_SCHEMA)).not.toBeNull();
});

test('merge (rre-analysis/4): a WAIT keeps its prepared follow-up and its message becomes the proposed message', () => {
  const m = merge(waitAnalyst(), reviewAnswer('UPHOLD_WITH_CONCERNS', M1));
  expect(m.output.contract_version).toBe('rre-analysis/4');
  expect((m.output.recommendation as { follow_up: unknown }).follow_up).toEqual(FU);
  expect(m.proposedMessage).toBe(FU.message);
  expect(m.classification).toBeNull();
});

test('merge: a rejected WAIT withholds the prepared message and its timing; a null follow-up is never stored; SEND_MESSAGE is unchanged', () => {
  const rejected = merge(waitAnalyst(), reviewAnswer('REJECT_RECOMMENDATION', M1));
  expect(rejected.output.recommendation).toEqual(REJECTED_RECOMMENDATION);
  expect(rejected.proposedMessage).toBeNull();
  expect(JSON.stringify(rejected.output)).not.toContain(FU.message);
  const none = merge(waitAnalyst(null), reviewAnswer('UPHOLD', M1));
  expect(none.output.recommendation).not.toHaveProperty('follow_up');
  expect(none.proposedMessage).toBeNull(); // the contract then refuses the WAIT (no prepared message): never a silent withhold
  const { analysis_status: _s, classification, ...body } = analystAnswer(M1, M2);
  const send = merge({ status: 'COMPLETE', classification: classification as 'GREEN', body, detected: [] }, reviewAnswer('UPHOLD', M1));
  expect(send.proposedMessage).toBe((body.recommendation as { next_action: { text: string } }).next_action.text);
  expect(send.output.recommendation).not.toHaveProperty('follow_up');
  // the analyst's own object is never mutated by the merge
  const a = waitAnalyst(null);
  merge(a, reviewAnswer('UPHOLD', M1));
  expect(a.body.recommendation).toHaveProperty('follow_up', null);
});

test('evidence: each message carries its capture time from the frozen snapshot (never guessed; unreadable -> null); the model sees it as captured_at', async () => {
  const db = new FakeDb(await manifest({ screenshots: [] }));
  const id = await db.startAnalysis(CASE);
  const record = (await db.getAnalysis(id))!;
  const ev = await loadEvidence(db, record, 1024);
  expect(ev.messages.map((m) => m.capturedAt)).toEqual(['2026-10-01T10:00:00.000Z', '2026-10-02T10:00:00.000Z']);
  const m = structuredClone(record.evidenceManifest) as { messages: Record<string, unknown>[] };
  m.messages[0].created_at = 'yesterday'; delete m.messages[1].created_at;
  expect((await loadEvidence(db, { ...record, evidenceManifest: m }, 1024)).messages.map((x) => x.capturedAt)).toEqual([null, null]);
  const parts = evidenceParts({ messages: [{ id: M1, kind: 'PASTED_CONVERSATION', body: 'hi', capturedAt: '2026-10-01T10:00:00.000Z' }, { id: M2, kind: 'PROSPECT_RESPONSE', body: 'yo', capturedAt: null }], screenshots: [] });
  expect(parts[0]).toEqual({ type: 'text', text: `<evidence>\n{"messages":[{"message_id":"${M1}","kind":"PASTED_CONVERSATION","captured_at":"2026-10-01T10:00:00.000Z","text":"hi"},{"message_id":"${M2}","kind":"PROSPECT_RESPONSE","captured_at":null,"text":"yo"}],"screenshot_positions":[]}\n</evidence>` });
});

test('time zone: the analysis context uses the business time zone for both stages (default Africa/Lagos)', () => {
  const ev = { messages: [], screenshots: [] };
  const at = Date.UTC(2026, 11, 7, 23, 30); // Mon 7 Dec 23:30 UTC = Tue 8 Dec in Lagos, Mon 7 Dec in New York
  expect(analystContent(ev, at)[0].text).toContain('"analysis_date":"2026-12-08","weekday":"Tuesday","time_zone":"Africa/Lagos"');
  expect(analystContent(ev, at, 'America/New_York')[0].text).toContain('"analysis_date":"2026-12-07","weekday":"Monday","time_zone":"America/New_York"');
  expect(reviewerContent(ev, {}, at, 'America/New_York')[0].text).toContain('"time_zone":"America/New_York"');
});

test('prompts v10/v9: WAIT never withholds the message; timing from the words and the day they were written; founder confirms uncertainty; no concessions', () => {
  expect(PROMPT_VERSION).toBe('rre-7c-eval-analyst-v11+reviewer-v10');
  const a = flat(ANALYST_SYSTEM);
  for (const rule of ['WAIT never withholds the message: it times it', 'only to send if the prospect has not replied by then',
    'is counted from the day those words were WRITTEN', 'never from today\'s analysis date', 'timing_status GROUNDED: the conversation itself fixes when',
    'copied character for character', 'A date before today\'s analysis date is never valid', 'timing_status FOUNDER_CONFIRM',
    'no full chat date for that line', 'a weekday named on that same weekday', 'Never fill a gap with a generic interval', 'STOP (opt-out, an active restriction, or a clear rejection of this offer: no message now or later, follow_up null',
    'Use only the techniques this conversation calls for', 'never force a technique in', 'you never concede them', 'PENDING_APPROVAL (the seller\n  must ask the owner or a manager)',
    'SELLER_AUTHORIZED (the seller, in their own words, explicitly and unconditionally', 'COMMITS (the message promises it; only SELLER_AUTHORIZED)',
    'when authority is uncertain, ask or say you will\n  confirm', 'A term the conversation never raised is never offered', 'ASK_DIAGNOSTIC_QUESTION, follow_up null']) expect(a, rule).toContain(flat(rule));
  expect(a).not.toContain('WAIT (a boundary from (3), or evidence too thin to act usefully: no message; say what to do');
  const r = flat(REVIEWER_SYSTEM);
  for (const rule of ['the prepared follow-up (MOVE: WAIT, recommendation.follow_up), checked separately', 'timing accuracy:', 'evidence grounding:',
    'commercial authority: read every message for commercial meaning, not keywords', 'SELLER_AUTHORIZED only for an explicit,\n    unconditional seller offer', 'psychological and commercial fit:', 'message quality:', 'An invented or miscounted date is HIGH',
    'A STOP must carry no message now or later']) expect(r, rule).toContain(flat(rule));
});

// ---------------------------------------------------------------- frontend: founder decision and business view

const row = (output: unknown, msg: string | null): AnalysisRow => ({ id: 'a1', version: 1, status: 'COMPLETE', evidence_version: 1, evidence_manifest: {}, output,
  ai_classification: null, ai_proposed_message: msg, error: null, model: null, prompt_version: PROMPT_VERSION, created_at: '', completed_at: null });
const stored = (followUp: unknown, verdict = 'UPHOLD') => ({ ...merge(waitAnalyst(followUp), reviewAnswer(verdict as 'UPHOLD', M1)).output });

test('founder: a /4 WAIT shows its prepared message as the draft and pre-fills the proposed timing (founder approves both)', () => {
  const out = parseAnalysisOutput(stored(FU))!;
  expect(out.contractVersion).toBe('rre-analysis/4');
  expect(out.recommendation.followUp).toMatchObject({ message: FU.message, sendDate: '2026-12-12', sendTime: '10:00', timingStatus: 'GROUNDED' });
  expect(proposedMessage('READY', row(stored(FU), FU.message), out, [])).toEqual({ text: FU.message, withheld: null });
  expect(decisionStart('READY', row(stored(FU), FU.message), out, [])).toMatchObject({ classification: 'YELLOW', message: FU.message });
  expect(timingStart(out)).toEqual({ required: true, sendDate: '2026-12-12', sendTime: '10:00', condition: '', founderMustChoose: false, basis: FU.timing_basis, expired: null });
  const confirm = parseAnalysisOutput(stored({ ...FU, send_date: null, send_time: null, timing_quote: null, timing_status: 'FOUNDER_CONFIRM', timing_basis: 'No date header: you decide.' }))!;
  expect(timingStart(confirm)).toMatchObject({ required: true, sendDate: '', founderMustChoose: true, basis: 'No date header: you decide.' });
  // a defective stored follow-up never smuggles a date past FOUNDER_CONFIRM
  expect(parseAnalysisOutput(stored({ ...FU, timing_status: 'FOUNDER_CONFIRM' }))!.recommendation.followUp).toMatchObject({ sendDate: null, sendTime: null });
});

test('founder: earlier contracts and a rejected WAIT have no WAIT draft; an earlier WAIT now needs the founder to set a time (3D-2)', () => {
  const v3 = { ...stored(FU), contract_version: 'rre-analysis/3' };
  expect(parseAnalysisOutput(v3)!.recommendation.followUp).toBeNull(); // a follow_up is only read from /4
  // 3D-2: a /3 WAIT approved with a message is never released without a time: the founder chooses it
  expect(timingStart(parseAnalysisOutput(v3))).toMatchObject({ required: true, sendDate: '', founderMustChoose: true });
  expect(proposedMessage('READY', row(v3, FU.message), parseAnalysisOutput(v3), []).text).toBeNull();
  const rejected = parseAnalysisOutput(stored(FU, 'REJECT_RECOMMENDATION'))!;
  expect(timingStart(rejected)).toMatchObject({ required: false });
});

test('founder: the decision needs a date or condition for a WAIT; no past date; a time needs a date; RED carries no timing', () => {
  const base = { classification: 'YELLOW' as const, message: 'm', deal: 'd', next: 'n' };
  const opts = { timingRequired: true, today: '2026-12-08' };
  expect(validateDecision({ ...base }, false, opts).sendDate).toMatch(/This recommendation waits/);
  expect(validateDecision({ ...base, sendDate: '2026-12-11' }, false, opts)).toEqual({});
  expect(validateDecision({ ...base, condition: 'after the bank approves the loan' }, false, opts)).toEqual({});
  expect(validateDecision({ ...base, sendDate: '2026-12-07' }, false, opts).sendDate).toBe('The sending date cannot be in the past.');
  expect(validateDecision({ ...base, sendTime: '10:00', condition: 'x' }, false, opts).sendTime).toBe('A sending time needs a date.');
  expect(validateDecision({ ...base, sendDate: '2026-12-11', sendTime: '25:00' }, false, opts).sendTime).toBe('Use HH:MM (24 h).');
  expect(validateDecision({ ...base, condition: 'x'.repeat(301) }, false, opts).condition).toMatch(/at most 300/);
  expect(validateDecision({ ...base, classification: 'RED', message: '' }, false, opts)).toEqual({}); // RED: no timing asked
  expect(validateDecision({ ...base }, false)).toEqual({}); // not a WAIT: timing optional
});

test('business: the approved date, time and zone (or the condition) with the send-only-if-no-reply rule; never analysis content', () => {
  expect(timingText({ send_date: '2026-12-11', send_time: '10:00:00', send_time_zone: 'Africa/Lagos' })).toBe('On Friday, 11 December 2026 at 10:00 (Africa/Lagos)');
  expect(timingText({ send_condition: 'after the bank approves the loan' })).toBe('When: after the bank approves the loan');
  expect(timingText({ send_date: '2026-12-11', send_condition: 'if the lawyer has finished' })).toBe('On Friday, 11 December 2026, and if the lawyer has finished');
  expect(timingText({})).toBeNull();
  expect(SEND_ONLY_IF_NO_REPLY).toContain('only if the prospect has not replied');
  expect(SEND_ONLY_IF_NO_REPLY).toContain('add their reply here instead');
  // the business page renders only the client projection's timing fields; the timing basis and quote never reach it
  const ui = readFileSync(new URL('../../src/live/workflowUi.tsx', import.meta.url), 'utf8');
  const business = ui.slice(ui.indexOf('// ---------------------------------------------------------------- business: one case'));
  expect(business).toContain('timingText(row)');
  expect(business).not.toMatch(/timingBasis|timing_basis|timingQuote|timing_quote|followUp|follow_up/);
  expect(business).toContain('{row.approved_message && panel !== \'sent\' && replyPanel}'); // a reply can be submitted before sending
});

test('deployment file: one transaction embedding the 3D migration verbatim (sha256 in the header)', () => {
  const mig = readFileSync(new URL('../../supabase/migrations/20261206120000_stage3d_commercial_decision_delivery.sql', import.meta.url), 'utf8');
  const deploy = readFileSync(new URL('../../supabase/deploy/stage3d_deploy.sql', import.meta.url), 'utf8');
  expect(deploy).toContain(createHash('sha256').update(mig).digest('hex'));
  expect(deploy).toContain(mig);
  expect(deploy.match(/^begin;$/gm)).toHaveLength(1);
  expect(deploy).not.toMatch(/ai_spend_config set enabled|cron\.schedule|kick_enabled = true/i);
});
