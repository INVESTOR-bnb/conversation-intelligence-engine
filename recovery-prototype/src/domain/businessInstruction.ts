// Stage 3D — what the business is told to do, generated deterministically from the approved action and timing.
//
// The founder no longer writes a "situation" or a free-text instruction. The database contract (Stage 2A) still
// requires deal_situation (1–500 characters) and next_action (1–300 characters), so every approval stores a FIXED
// neutral situation and the deterministic instruction below. Neither ever contains analysis, diagnosis, hypotheses or
// review content.
//
// NOT a security boundary: deal_situation, next_action and the classification remain readable through the existing
// business API (client_list_cases / client_get_case). The business screens simply do not render the situation or a
// GREEN/YELLOW classification. Removing them from the API needs a future, separately justified migration.

import type { Classification } from './types';

/** The fixed neutral value stored in the legacy, mandatory deal_situation field. Not shown to the business. */
export const NEUTRAL_DEAL_SITUATION = 'Recommendation approved by the founder.';

export const BUSINESS_INSTRUCTIONS = {
  IMMEDIATE: 'Send the recommended message only if the prospect has not already responded.',
  WAIT: 'Send the recommended message at the approved time or when the approved condition occurs, only if the prospect has not already responded.',
  STOP: 'Do not contact this prospect.',
} as const;

export type BusinessAction = keyof typeof BUSINESS_INSTRUCTIONS;

/** RED is STOP (never a message); an approved date or condition is WAIT; anything else is immediate contact. */
export function businessAction(r: { classification: Classification | null; send_date?: string | null; send_condition?: string | null }): BusinessAction {
  if (r.classification === 'RED') return 'STOP';
  return (r.send_date ?? '').trim() || (r.send_condition ?? '').trim() ? 'WAIT' : 'IMMEDIATE';
}

export function businessInstruction(r: Parameters<typeof businessAction>[0]): string {
  return BUSINESS_INSTRUCTIONS[businessAction(r)];
}
