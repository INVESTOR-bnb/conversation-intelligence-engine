// Fallback correction (Case B, 29 Nov 2026): a rejected or missing draft is not a rejected prospect.
// The founder's decision form starts RED only for an active contact restriction or an analyst DO_NOT_PURSUE.
import { expect, test } from '@playwright/test';
import { LEGACY_REJECTED_TEXT_START, parseAnalysisOutput, REJECTED_DRAFT_TEXT, type AnalysisRow, type RestrictionRow } from '../../src/live/analysis';
import { DECISION_NOTICES, decisionStart, validateDecision } from '../../src/live/workflow';
import { REJECTED_RECOMMENDATION } from '../../supabase/functions/_shared/analysis-pipeline/pipeline.ts';
import { analysisRow, insufficientOutput, MSG, reviewedOutput } from '../live/analysisFixtures';

const MID = 'b0000000-0000-4000-8000-000000000101';
const opt = (status = 'ACTIVE'): RestrictionRow => ({ id: 'r1', kind: 'EXPLICIT_OPT_OUT', source: 'AI_DETECTED', status, note: 'synthetic', created_at: '' });
const start = (out: unknown, over: Record<string, unknown> = {}, state = 'READY', restrictions: RestrictionRow[] = []) => {
  const row = analysisRow('c', { output: out, ...over }) as unknown as AnalysisRow;
  return decisionStart(state as never, row, parseAnalysisOutput(row.output), restrictions);
};
/** A rejected analysis exactly as stored after the merge: the replaced recommendation, no message, no classification. */
const rejected = (text: string = REJECTED_RECOMMENDATION.next_action.text) => {
  const v = reviewedOutput(MID, 'REJECT_RECOMMENDATION') as Record<string, unknown>;
  return { ...v, recommendation: { ...REJECTED_RECOMMENDATION, next_action: { type: 'WAIT', text } } };
};

test('a rejected draft starts YELLOW with an empty message and the "draft, not the prospect" notice (was RED + "do not contact")', () => {
  expect(start(rejected(), { ai_classification: null, ai_proposed_message: null }))
    .toEqual({ classification: 'YELLOW', message: '', notice: DECISION_NOTICES.REVIEW_REJECTED });
  expect(DECISION_NOTICES.REVIEW_REJECTED).toContain('rejected the draft message, not the prospect');
  expect(DECISION_NOTICES.REVIEW_REJECTED).toContain('leave the case pending');
});

test('existing stored rejected analyses (old "No contact." text) start YELLOW too and display the new wording', () => {
  const legacy = rejected(`${LEGACY_REJECTED_TEXT_START}, so its contact instructions and draft message were removed. See the review before deciding anything.`);
  expect(start(legacy, { ai_classification: null, ai_proposed_message: null }).classification).toBe('YELLOW');
  expect(parseAnalysisOutput(legacy)!.recommendation.nextAction).toEqual({ type: 'WAIT', text: REJECTED_DRAFT_TEXT });
  expect(REJECTED_RECOMMENDATION.next_action.text).toBe(REJECTED_DRAFT_TEXT); // pipeline and screen say the same thing
  expect(REJECTED_DRAFT_TEXT).not.toMatch(/No contact/);
});

test('explicit opt-out / active restriction: RED forced (unchanged); a dismissed restriction does not force it', () => {
  expect(start(rejected(), { ai_classification: null, ai_proposed_message: null }, 'READY', [opt()])).toEqual({ classification: 'RED', message: '', notice: null });
  expect(start(rejected(), { ai_classification: null, ai_proposed_message: null }, 'READY', [opt('DISMISSED_AS_MISREAD')]).classification).toBe('YELLOW');
});

test('the analyst judged the prospect not worth pursuing (ai RED, also after a rejected review): RED default (unchanged)', () => {
  expect(start(rejected(), { ai_classification: 'RED', ai_proposed_message: null }).classification).toBe('RED');
});

test('insufficient evidence starts YELLOW with an empty message and an explanation (was RED)', () => {
  expect(start(insufficientOutput(), { status: 'INSUFFICIENT_EVIDENCE', ai_classification: null, ai_proposed_message: null }, 'INSUFFICIENT'))
    .toEqual({ classification: 'YELLOW', message: '', notice: DECISION_NOTICES.INSUFFICIENT });
});

test('pending human review: a VERIFY FIRST draft starts YELLOW, empty message, withheld notice; nothing forces contact', () => {
  const v = reviewedOutput(MID, 'UPHOLD') as Record<string, unknown> & { recommendation: Record<string, unknown> };
  const out = { ...v, recommendation: { ...v.recommendation, strategy: 'BUYER SIGNAL: asked to inspect. VERIFY FIRST: that the bus is unsold. NEXT MOVE: reply once confirmed.' } };
  const s = start(out, { ai_classification: 'GREEN', ai_proposed_message: MSG });
  expect(s).toMatchObject({ classification: 'YELLOW', message: '' }); // no usable draft: never GREEN by default
  expect(s.notice).toContain('VERIFY FIRST');
  // a usable draft is still pre-filled as before
  expect(start(reviewedOutput(MID, 'UPHOLD'), { ai_classification: 'YELLOW', ai_proposed_message: MSG })).toEqual({ classification: 'YELLOW', message: MSG, notice: null });
});

test('unresolved [SELLER: …] placeholders cannot be approved from the form (message, situation or next step); RED carries no message', () => {
  const d = (over: Record<string, string | null>) => validateDecision({ classification: 'YELLOW', message: 'Hello.', deal: 'Synthetic deal.', next: 'Send it once.', ...over } as never, false);
  expect(d({ message: 'The bus is at [SELLER: inspection address].' }).message).toContain('[SELLER: …]');
  expect(d({ message: 'At [ seller : address ].' }).message).toContain('[SELLER: …]');
  expect(d({ deal: 'Confirm [SELLER: price] first.' }).deal).toContain('[SELLER: …]');
  expect(d({ next: 'Send [SELLER: day].' }).next).toContain('[SELLER: …]');
  expect(d({ message: 'The bus is at 12 Synthetic Road.' })).toEqual({});
  expect(d({ classification: 'RED', message: '' })).toEqual({});
});

test('GREEN edge case: whenever no usable draft exists, the form starts YELLOW, not GREEN (VERIFY FIRST, review concern, no message, stale)', () => {
  const v = reviewedOutput(MID, 'UPHOLD') as Record<string, unknown> & { recommendation: Record<string, unknown> };
  const verify = { ...v, recommendation: { ...v.recommendation, strategy: 'BUYER SIGNAL: x. VERIFY FIRST: price. NEXT MOVE: reply.' } };
  expect(start(verify, { ai_classification: 'GREEN', ai_proposed_message: MSG }).classification).toBe('YELLOW');
  const concern = { ...v, adversarial_review: { verdict: 'UPHOLD_WITH_CONCERNS', verdict_rationale: 'x',
    challenges: [{ id: 'C1', target: 'RECOMMENDATION', target_id: null, severity: 'MEDIUM', challenge: 'unverified time', evidence: [] }] } };
  expect(start(concern, { ai_classification: 'GREEN', ai_proposed_message: MSG }).classification).toBe('YELLOW');
  const wait = { ...v, recommendation: { ...v.recommendation, next_action: { type: 'WAIT', text: 'Wait a week.' } } };
  expect(start(wait, { ai_classification: 'GREEN', ai_proposed_message: null })).toEqual({ classification: 'YELLOW', message: '', notice: DECISION_NOTICES.NO_DRAFT });
  expect(start(reviewedOutput(MID, 'UPHOLD'), { ai_classification: 'GREEN', ai_proposed_message: MSG }, 'STALE').classification).toBe('YELLOW');
  // the only case that keeps GREEN: a usable draft
  expect(start(reviewedOutput(MID, 'UPHOLD'), { ai_classification: 'GREEN', ai_proposed_message: MSG })).toEqual({ classification: 'GREEN', message: MSG, notice: null });
});
