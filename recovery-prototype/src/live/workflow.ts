// V0 commercial workflow helpers (pure, testable): running an analysis, the founder's decision,
// and the business's follow-up. Every rule here is ALSO enforced by the database functions
// (founder_approve, client_record_sent, client_add_response, client_record_outcome); these
// checks only give a clear message before the request is sent.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Classification } from '../domain/types';
import { isPreDispatchRefusal, proposedMessage, SELLER_SLOT, type AnalysisOutput, type AnalysisRow, type AnalysisState, type RestrictionRow } from './analysis';
import { caseErrorMessage } from './cases';

// ---------------------------------------------------------------- running an analysis (analyze-case)

/** States in which the founder may start an analysis (founder_start_analysis accepts exactly these). */
export const ANALYSABLE_STATES = ['SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING'] as const;
export const canRunAnalysis = (state: string) => (ANALYSABLE_STATES as readonly string[]).includes(state);

/**
 * Whether the founder may be offered "Run analysis", from public.founder_ai_spend_summary().
 * Only an explicit `enabled: true` opens it; loading, an error or anything unexpected keeps it
 * closed (the database enforces the switch either way; this only avoids offering a refused run).
 */
export type SpendGate = 'loading' | 'enabled' | 'disabled' | 'unavailable';

export function spendGate(result: { data: unknown; error: unknown } | null): SpendGate {
  if (!result) return 'loading';
  if (result.error || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) return 'unavailable';
  const enabled = (result.data as { enabled?: unknown }).enabled;
  return enabled === true ? 'enabled' : enabled === false ? 'disabled' : 'unavailable';
}

export const SPEND_GATE_TEXT: Record<Exclude<SpendGate, 'enabled'>, string> = {
  loading: 'Checking whether analysis is switched on…',
  disabled: 'Analysis is currently switched off. No analysis will run until a guarded founder-approved run is started.',
  unavailable: 'Could not confirm that analysis is authorised, so it cannot be started here. Reload the page to check again.',
};

/** Stage 3C: one staged analysis as founder_analysis_jobs() reports it (state only, never content). */
export interface AnalysisJob {
  analysis_id: string;
  version: number;
  ui_state: 'QUEUED' | 'ANALYSING' | 'REVIEWING' | 'COMPLETED' | 'INTERRUPTED' | 'FAILED';
  code: string | null;
  review_only: boolean;
  retry_review_allowed: boolean;
}
export const JOB_ACTIVE: AnalysisJob['ui_state'][] = ['QUEUED', 'ANALYSING', 'REVIEWING'];

/** The newest staged analysis of a case, from the RPC answer, or null (none, unreadable, or not yet deployed). */
export function latestJob(data: unknown): AnalysisJob | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const j = data[0] as Partial<AnalysisJob>;
  const states: string[] = ['QUEUED', 'ANALYSING', 'REVIEWING', 'COMPLETED', 'INTERRUPTED', 'FAILED'];
  if (typeof j?.analysis_id !== 'string' || !states.includes(String(j.ui_state))) return null;
  return { analysis_id: j.analysis_id, version: Number(j.version), ui_state: j.ui_state as AnalysisJob['ui_state'], code: typeof j.code === 'string' ? j.code : null,
    review_only: j.review_only === true, retry_review_allowed: j.retry_review_allowed === true };
}

/** Plain-language status of a staged analysis. The work runs on the server: the page may be closed at any time. */
export function jobStatusText(j: AnalysisJob): { tone: 'info' | 'warn'; text: string } {
  const v = `Analysis v${j.version}${j.review_only ? ' (review only)' : ''}`;
  switch (j.ui_state) {
    case 'QUEUED': return { tone: 'info', text: `${v}: queued. It runs on the server; you can close this page.` };
    case 'ANALYSING': return { tone: 'info', text: `${v}: analysing (step 1 of 2). It runs on the server; you can close this page.` };
    case 'REVIEWING': return { tone: 'info', text: `${v}: independent review (step 2 of 2). It runs on the server; you can close this page.` };
    case 'COMPLETED': return { tone: 'info', text: `${v}: completed. Review it below before any decision.` };
    case 'INTERRUPTED': return { tone: 'warn', text: `${v}: interrupted while the AI was working (${j.code ?? 'no code'}). Nothing is retried automatically; its cost is held for reconciliation.` };
    default: return { tone: 'warn', text: `${v}: failed (${j.code ?? 'no code'}). Nothing is retried automatically.` };
  }
}

/** Plain-language result of one analyze-case call ({outcome, code} from the Edge Function). */
export function analysisRunMessage(outcome: string, code: string): { tone: 'info' | 'warn'; text: string } {
  if (outcome === 'QUEUED') return { tone: 'info', text: 'Analysis queued. It runs on the server in two steps (analysis, then an independent review); you can close this page.' };
  if (outcome === 'COMPLETED' && code === 'RECOMMENDATION_REJECTED_BY_REVIEW') {
    return { tone: 'warn', text: 'Analysis complete. The independent review rejected the recommendation, so no message is proposed. Read the review below.' };
  }
  if (outcome === 'COMPLETED' && code === 'INSUFFICIENT_EVIDENCE') return { tone: 'warn', text: 'Analysis complete: there is not enough evidence for findings. See what is missing below.' };
  if (outcome === 'COMPLETED') return { tone: 'info', text: 'Analysis complete. Review it below before any decision.' };
  const known: Record<string, string> = {
    SPENDING_DISABLED: 'AI spending is switched off.',
    BUDGET_EXCEEDED: 'The AI budget limit is reached.',
    RESERVATION_TOO_LARGE: 'This conversation is too long for the per-analysis cost limit.',
    MODEL_NOT_PRICED: 'The AI model is not enabled for analysis.',
    PROVIDER_NOT_CONFIGURED: 'The analysis service is not configured. No analysis was started.',
    MODEL_PRICE_NOT_CONFIGURED: 'The deployed analysis service has no price for this model. No analysis was started.',
    PAID_PROVIDER_TEXT_ONLY: 'The AI model can only analyse pasted text, not screenshots. No analysis was started.',
    CONTACT_RESTRICTED: 'Contact with this prospect is restricted. No analysis was started.',
    INSUFFICIENT_EVIDENCE: 'There is no usable evidence in this case. No analysis was started.',
    INVALID_STATE: 'This case cannot be analysed in its current state. Reload the page.',
    RATE_LIMITED: 'Too many analyses were started recently; try again later.',
    ORIGIN_NOT_ALLOWED: 'The analysis service does not accept requests from this site.',
    FORBIDDEN: 'Only the founder can start an analysis.',
    TIMEOUT: 'The AI did not answer in time. The analysis failed and its cost is held for reconciliation.',
    CONTRACT_REJECTED: 'The AI output did not pass the evidence contract (for example a quote that is not in the conversation). Nothing was kept.',
  };
  if (outcome === 'FAILED' && isPreDispatchRefusal(code)) {
    return { tone: 'warn', text: `Analysis not run: ${known[code]} No provider was called and no AI analysis was produced.` };
  }
  if (outcome === 'LOCK_HELD') return { tone: 'warn', text: 'An analysis of this case is already running. Wait, then reload.' };
  const text = known[code] ?? known[code.replace(/_(ANALYST|REVIEWER)$/, '')];
  if (text) return { tone: 'warn', text };
  if (outcome === 'NOT_STARTED') return { tone: 'warn', text: `No analysis was started (${code}).` };
  return { tone: 'warn', text: `The analysis did not complete (${outcome} / ${code}). No findings were kept.` };
}

// ---------------------------------------------------------------- the founder's decision (founder_approve)

export type ApprovalType = 'UNCHANGED' | 'EDITED' | 'MARKED_RED';

/** What the business is told for each classification, until the founder edits it. Never analysis content. */
export const CLIENT_TEXT_DEFAULTS: Record<Classification, { deal: string; next: string }> = {
  GREEN: { deal: 'The prospect is worth one follow-up.', next: 'Send the message below once, then record here what happens.' },
  YELLOW: { deal: 'The prospect may still be interested, but it is not clear.', next: 'Send the message below once, then record here what happens.' },
  RED: { deal: 'Further contact with this prospect is not recommended.', next: 'Do not contact this prospect again about this enquiry.' },
};

export const DECISION_LIMITS = { message: 2000, deal: 500, next: 300 } as const;

const PENDING = ' Nothing is released until you approve, so you can also leave the case pending.';
export const DECISION_NOTICES = {
  REVIEW_REJECTED: 'The independent review rejected the draft message, not the prospect. Write a verified message, or choose RED only if the evidence shows the prospect should not be contacted.' + PENDING,
  INSUFFICIENT: 'The evidence is too thin for a recommendation. Write a short clarifying message, or choose RED only if the evidence shows the prospect should not be contacted.' + PENDING,
  NO_DRAFT: 'The analysis did not propose a message to send. Write one if contact is right, or choose RED only if the evidence shows the prospect should not be contacted.' + PENDING,
} as const;

/**
 * How the founder's decision form starts. A missing or withheld draft is NOT a rejected prospect: RED is
 * pre-selected only for an active contact restriction (forced) or when the analyst itself judged the prospect not
 * worth pursuing (ai_classification RED). Every other case without a usable draft starts YELLOW (even when the
 * analyst said GREEN) with an empty message, so the founder writes a verified one, chooses a classification
 * deliberately, or leaves the case pending. Only a usable draft keeps the analyst's classification.
 */
export function decisionStart(state: AnalysisState, row: AnalysisRow | null, output: AnalysisOutput | null, restrictions: RestrictionRow[]):
  { classification: Classification; message: string; notice: string | null } {
  if (restrictions.some((r) => r.status === 'ACTIVE')) return { classification: 'RED', message: '', notice: null };
  const ai = (row?.ai_classification ?? null) as Classification | null;
  if (ai === 'RED') return { classification: 'RED', message: '', notice: null };
  const pm = proposedMessage(state, row, output, restrictions);
  if (pm.text) return { classification: ai ?? 'YELLOW', message: pm.text, notice: null };
  if (output?.review?.verdict === 'REJECT_RECOMMENDATION') return { classification: 'YELLOW', message: '', notice: DECISION_NOTICES.REVIEW_REJECTED };
  // No usable draft: YELLOW even if the analyst said GREEN, because GREEN tells the business "worth one follow-up" with
  // a message that does not exist yet. The founder can still choose GREEN once a verified message is written.
  if (pm.needsVerifiedMessage) return { classification: 'YELLOW', message: '', notice: pm.withheld };
  if (state === 'INSUFFICIENT') return { classification: 'YELLOW', message: '', notice: DECISION_NOTICES.INSUFFICIENT };
  return { classification: 'YELLOW', message: '', notice: DECISION_NOTICES.NO_DRAFT };
}

/**
 * Stage 3D: when the business sends the message (a WAIT's prepared follow-up). Dates and times are the business's local
 * ones (businesses.time_zone; the database records the zone with the approval). Empty strings mean "not set".
 */
export interface Decision {
  classification: Classification | null; message: string; deal: string; next: string;
  sendDate?: string; sendTime?: string; condition?: string;
}

/** How the timing part of the decision starts, from the analysis's prepared follow-up (founder-only content). */
export interface TimingStart {
  /** The recommendation waits: the database releases it only with an approved date or condition. */
  required: boolean;
  sendDate: string; sendTime: string; condition: string;
  /** FOUNDER_CONFIRM: the conversation does not fix the time; the founder must choose it. */
  founderMustChoose: boolean;
  /** Why the analysis proposes this time, or what to confirm (founder only; never released). */
  basis: string | null;
  /** Stage 3D-2: the proposed date, when it has already passed; nothing is pre-filled and the founder reconfirms. */
  expired: string | null;
}

export function timingStart(output: AnalysisOutput | null, today?: string): TimingStart {
  const none = { required: false, sendDate: '', sendTime: '', condition: '', founderMustChoose: false, basis: null, expired: null };
  // Stage 3D-2: any WAIT (an earlier /3 WAIT too) is released only with a time, even when the review rejected the draft
  const waits = output?.recommendation.nextAction?.type === 'WAIT' && output?.review?.verdict !== 'REJECT_RECOMMENDATION';
  const f = output?.review?.verdict === 'REJECT_RECOMMENDATION' ? null : output?.recommendation.followUp ?? null;
  if (!f) return waits ? { ...none, required: true, founderMustChoose: true } : none;
  // a proposed date that has passed (a slow approval or a recovery) is never moved silently: the founder reconfirms it
  const expired = f.sendDate && today && f.sendDate < today ? f.sendDate : null;
  return { required: true, sendDate: expired ? '' : f.sendDate ?? '', sendTime: expired ? '' : f.sendTime ?? '', condition: f.condition ?? '',
    founderMustChoose: f.timingStatus === 'FOUNDER_CONFIRM' || !!expired, basis: f.timingBasis || null, expired };
}

export const TIMING_LIMITS = { condition: 300 } as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The sending rule the business is shown with a timed message (never analysis content). */
export const SEND_ONLY_IF_NO_REPLY = 'Send this only if the prospect has not replied by then. If they have replied, do not send it: add their reply here instead, so we can update the recommendation.';

/** "Monday 7 December 2026 at 10:00 (Africa/Lagos)" / "When: after the lawyer finishes the search". */
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function timingText(t: { send_date?: string | null; send_time?: string | null; send_condition?: string | null; send_time_zone?: string | null }): string | null {
  const parts: string[] = [];
  if (t.send_date && DATE_RE.test(t.send_date)) {
    // built by hand, not with Intl: browsers' locale data differ (with or without a comma), and the founder's preview must match the business view
    const d = new Date(`${t.send_date}T12:00:00Z`);
    const day = `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    const time = t.send_time ? ` at ${t.send_time.slice(0, 5)}` : '';
    parts.push(`On ${day}${time}${t.send_time_zone ? ` (${t.send_time_zone})` : ''}`);
  }
  if (t.send_condition) parts.push(parts.length ? `and ${t.send_condition}` : `When: ${t.send_condition}`);
  return parts.length ? parts.join(', ') : null;
}
export type DecisionErrors = Partial<Record<keyof Decision, string>>;

export function validateDecision(d: Decision, restricted: boolean, opts: { timingRequired?: boolean; today?: string } = {}): DecisionErrors {
  const e: DecisionErrors = {};
  // Stage 3D: the sending time (only for a message; RED carries none)
  if (d.classification && d.classification !== 'RED') {
    const date = (d.sendDate ?? '').trim(), time = (d.sendTime ?? '').trim(), cond = (d.condition ?? '').trim();
    if (date && !DATE_RE.test(date)) e.sendDate = 'Choose a date.';
    else if (date && opts.today && date < opts.today) e.sendDate = 'The sending date cannot be in the past.';
    if (time && !TIME_RE.test(time)) e.sendTime = 'Use HH:MM (24 h).';
    else if (time && !date) e.sendTime = 'A sending time needs a date.';
    if (cond.length > TIMING_LIMITS.condition) e.condition = `Use at most ${TIMING_LIMITS.condition} characters.`;
    else if (SELLER_SLOT.test(cond)) e.condition = 'Replace the [SELLER: …] placeholder with the confirmed fact before approving.';
    if (opts.timingRequired && !date && !cond && !e.sendDate) e.sendDate = 'This recommendation waits: choose when to send it (a date, or a condition such as "after the lawyer finishes the search").';
  }
  const len = (s: string) => s.trim().length;
  if (!d.classification) e.classification = 'Choose GREEN, YELLOW or RED.';
  else if (restricted && d.classification !== 'RED') e.classification = 'Contact is restricted: only RED is possible.';
  if (d.classification && d.classification !== 'RED') {
    if (len(d.message) < 1) e.message = 'Write the message the business will send.';
    else if (len(d.message) > DECISION_LIMITS.message) e.message = `Use at most ${DECISION_LIMITS.message} characters.`;
  }
  if (len(d.deal) < 1 || len(d.deal) > DECISION_LIMITS.deal) e.deal = `Write 1–${DECISION_LIMITS.deal} characters.`;
  if (len(d.next) < 1 || len(d.next) > DECISION_LIMITS.next) e.next = `Write 1–${DECISION_LIMITS.next} characters.`;
  const slot = 'Replace the [SELLER: …] placeholder with the confirmed fact before approving.';
  if (d.classification !== 'RED' && SELLER_SLOT.test(d.message) && !e.message) e.message = slot;
  if (SELLER_SLOT.test(d.deal) && !e.deal) e.deal = slot;
  if (SELLER_SLOT.test(d.next) && !e.next) e.next = slot;
  return e;
}

/** The approval type the database expects (founder_approve checks UNCHANGED against the AI proposal). */
export function approvalType(classification: Classification, message: string | null, aiClassification: string | null, aiMessage: string | null): ApprovalType {
  const msg = message?.trim() ? message.trim() : null;
  if (classification === aiClassification && msg === (aiMessage?.trim() || null)) return 'UNCHANGED';
  return classification === 'RED' ? 'MARKED_RED' : 'EDITED';
}

// ---------------------------------------------------------------- the business's follow-up

export const OUTCOME_STATES = ['WON', 'LOST', 'PAUSED', 'DISQUALIFIED'] as const;
export type OutcomeState = (typeof OUTCOME_STATES)[number];
export const OUTCOME_LABELS: Record<OutcomeState, string> = {
  WON: 'Won — the prospect paid', LOST: 'Lost — the prospect said no or went elsewhere', PAUSED: 'Paused — try again later', DISQUALIFIED: 'Not a real prospect',
};

export interface OutcomeInput { state: OutcomeState | ''; dealValue: string; amountPaid: string; paymentDate: string; note: string }
export type OutcomeErrors = Partial<Record<keyof OutcomeInput, string>>;

const AMOUNT = /^\d+(\.\d{1,2})?$/;
export function validateOutcome(o: OutcomeInput, today: string): OutcomeErrors {
  const e: OutcomeErrors = {};
  if (!o.state) e.state = 'Choose what happened.';
  if (o.state === 'WON') {
    const paid = o.amountPaid.replace(/,/g, '').trim();
    if (!AMOUNT.test(paid) || Number(paid) <= 0) e.amountPaid = 'Enter the amount paid, in numbers only.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.paymentDate)) e.paymentDate = 'Choose the payment date.';
    else if (o.paymentDate > today) e.paymentDate = 'The payment date cannot be in the future.';
    const value = o.dealValue.replace(/,/g, '').trim();
    if (value && !AMOUNT.test(value)) e.dealValue = 'Enter numbers only, or leave it empty.';
  }
  if (o.note.length > 1000) e.note = 'Use at most 1000 characters.';
  return e;
}

/** A WhatsApp link that opens WhatsApp with the text filled in. The business still chooses the chat and presses send. */
export const whatsappLink = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;

/** Plain-language messages for the workflow functions' refusals (database texts start with a code). */
export function actionErrorMessage(err: unknown): string {
  const msg = ((err ?? {}) as { message?: string }).message ?? '';
  if (/^STALE_ANALYSIS/.test(msg)) return 'The evidence or analysis changed while you were reviewing. Reload and review the latest analysis.';
  if (/^CONTACT_RESTRICTED/.test(msg)) return 'Contact with this prospect is restricted. Only a RED decision is possible, and nothing can be sent.';
  if (/^INVALID_STATE/.test(msg)) return 'This case has moved on since the page was loaded. Reload the page.';
  if (/^RATE_LIMITED/.test(msg)) return 'Too many replies were added today for this case. Try again tomorrow.';
  if (/^VALIDATION: a won deal/.test(msg)) return 'A won deal needs the amount paid and the payment date.';
  if (/^VALIDATION: (.+)/.test(msg)) return `Not accepted: ${msg.replace(/^VALIDATION: /, '')}.`;
  return caseErrorMessage(err);
}

// ---------------------------------------------------------------- screenshot cases (safeguard until extraction exists)
/**
 * Paid analysis reads pasted text only. Until screenshot extraction is built, new screenshot submissions are
 * switched off for businesses and the founder cannot start a paid analysis of a screenshot case (the server would
 * refuse it anyway, before any spending: PAID_PROVIDER_TEXT_ONLY). The screenshot upload code stays for the
 * extraction phase; a developer preview can switch it on in one browser (localStorage key below).
 */
export const SCREENSHOT_PREVIEW_KEY = 'rre.preview.screenshot-upload';
export const SCREENSHOT_TEXT = {
  businessNotice: 'Screenshot reading is coming soon. Please paste the conversation text for now.',
  founderBlocked: 'This case has screenshots only. The AI can read pasted text only, so a paid analysis cannot run (nothing is started or charged). Ask the business to submit the conversation as pasted text.',
  // Stage 3A (shown only once the database supports screenshot transcripts)
  founderNeedsConfirmation: 'The screenshots must first be read and you must confirm the transcript (Screenshots → transcript, above). The analysis reads only the confirmed transcript (nothing is started or charged until then).',
} as const;
export function screenshotUploadEnabled(storage: Pick<Storage, 'getItem'> | null): boolean {
  try { return storage?.getItem(SCREENSHOT_PREVIEW_KEY) === '1'; } catch { return false; }
}
/**
 * Stage 3A release rule: screenshots are on for a business the founder classified SYNTHETIC (the only kind the server
 * lets the AI read). Every other business keeps the pasted-text notice. Uploading itself is free and never depends on
 * spending; reading (paid) stays gated by the server (classification, spending switch, budget gate). Before Stage 3A
 * the column does not exist: the query fails and the answer is false.
 */
export async function businessScreenshotsAllowed(
  supabase: SupabaseClient,
  businessId: string | null | undefined,
): Promise<boolean> {
  if (!businessId) return false;
  try {
    const r = await supabase.from('businesses').select('data_class').eq('id', businessId).maybeSingle();
    return !r.error && (r.data as { data_class?: unknown } | null)?.data_class === 'SYNTHETIC';
  } catch { return false; }
}
