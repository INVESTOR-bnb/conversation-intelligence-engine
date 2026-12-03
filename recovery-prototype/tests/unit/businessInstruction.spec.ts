// Stage 3D — the business instruction is generated from the approved action and timing; the legacy mandatory texts
// carry a fixed neutral situation and that instruction, never analysis content.
import { expect, test } from '@playwright/test';
import { BUSINESS_INSTRUCTIONS, businessAction, businessInstruction, NEUTRAL_DEAL_SITUATION } from '../../src/domain/businessInstruction';
import { validateDecision } from '../../src/live/workflow';

test('the exact approved wording for immediate contact, WAIT and STOP', () => {
  expect(BUSINESS_INSTRUCTIONS).toEqual({
    IMMEDIATE: 'Send the recommended message only if the prospect has not already responded.',
    WAIT: 'Send the recommended message at the approved time or when the approved condition occurs, only if the prospect has not already responded.',
    STOP: 'Do not contact this prospect.',
  });
});

test('the action follows the approved classification and timing only', () => {
  expect(businessAction({ classification: 'GREEN' })).toBe('IMMEDIATE');
  expect(businessAction({ classification: 'YELLOW', send_date: '', send_condition: '  ' })).toBe('IMMEDIATE');
  expect(businessAction({ classification: 'YELLOW', send_date: '2099-12-15' })).toBe('WAIT');
  expect(businessAction({ classification: 'GREEN', send_condition: 'after the inspection' })).toBe('WAIT');
  // RED is always STOP, whatever timing is passed
  expect(businessAction({ classification: 'RED', send_date: '2099-12-15', send_condition: 'x' })).toBe('STOP');
  expect(businessInstruction({ classification: 'RED' })).toBe('Do not contact this prospect.');
});

test('the stored legacy values fit the database limits and contain no analysis vocabulary', () => {
  expect(NEUTRAL_DEAL_SITUATION.length).toBeGreaterThan(0);
  expect(NEUTRAL_DEAL_SITUATION.length).toBeLessThanOrEqual(500); // approvals.deal_situation 1-500
  for (const t of Object.values(BUSINESS_INSTRUCTIONS)) expect(t.length).toBeLessThanOrEqual(300); // approvals.next_action 1-300
  for (const t of [NEUTRAL_DEAL_SITUATION, ...Object.values(BUSINESS_INSTRUCTIONS)]) {
    expect(t).not.toMatch(/hypothes|interest|keen|hesitat|objection|price|budget|trust|review|GREEN|YELLOW|situation/i);
  }
});

test('the founder decision has no situation or instruction field to validate', () => {
  expect(validateDecision({ classification: 'YELLOW', message: 'Hello.' }, false)).toEqual({});
  expect(Object.keys(validateDecision({ classification: 'YELLOW', message: '' }, false))).toEqual(['message']);
});
