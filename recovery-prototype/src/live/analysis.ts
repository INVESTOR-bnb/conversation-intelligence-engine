// Stage 2A-5c — founder-only analysis workspace: pure logic (no React, no network).
//
// FOUNDER ONLY. Analyses are readable only by the founder: public.analyses and
// public.contact_restrictions have founder-only RLS (Stage 2A-1), so a business
// user's request returns no rows whatever the UI does. This module only shapes
// data the database already allowed the founder to read. It never sends
// anything to a prospect: there is no send path anywhere in this workspace.
//
// The stored output has already passed the database contract rre-analysis/1
// (Stage 2A-5a) or rre-analysis/2 (Stage 2A-5d-2: plus an independent
// adversarial review). It is parsed defensively again here: unknown fields are
// ignored and malformed values are dropped, never rendered as HTML.

// /3 = /2 + Stage 3B rules (same shape); /4 = /3 + Stage 3D: a WAIT carries a prepared message and when to send it
export const CONTRACT_VERSIONS = ['rre-analysis/1', 'rre-analysis/2', 'rre-analysis/3', 'rre-analysis/4'] as const;
export type ContractVersion = (typeof CONTRACT_VERSIONS)[number];

export type HypothesisCategory =
  | 'EMOTIONAL_BARRIER' | 'TRUST_AND_RISK' | 'BUYING_MOTIVATION' | 'DECISION_FRICTION' | 'SELLER_CREATED_RESISTANCE';
export const CATEGORY_ORDER: HypothesisCategory[] =
  ['EMOTIONAL_BARRIER', 'TRUST_AND_RISK', 'BUYING_MOTIVATION', 'DECISION_FRICTION', 'SELLER_CREATED_RESISTANCE'];
export const CATEGORY_LABELS: Record<HypothesisCategory, string> = {
  EMOTIONAL_BARRIER: 'Emotional barriers',
  TRUST_AND_RISK: 'Trust and perceived risk',
  BUYING_MOTIVATION: 'Buying motivations',
  DECISION_FRICTION: 'Decision friction',
  SELLER_CREATED_RESISTANCE: 'Seller-created resistance',
};

export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
export type EvidenceRef =
  | { type: 'MESSAGE'; messageId: string; quote: string }
  | { type: 'SCREENSHOT'; position: number; quote: string | null };
export interface Observation { id: string; actor: 'PROSPECT' | 'SELLER' | 'UNCLEAR'; behavior: string; evidence: EvidenceRef[] }
export interface Hypothesis {
  id: string; category: HypothesisCategory; statement: string; basis: 'STATED_BY_PROSPECT' | 'HYPOTHESIS';
  supporting: string[]; contradicting: string[]; competing: string[]; confidence: Confidence; uncertainty: string;
}
export interface Unknown { question: string; whyItMatters: string }
/**
 * Stage 3D: a WAIT's prepared message and when to send it (business time zone). FOUNDER ONLY: the timing basis and quote
 * are analysis content; the business only ever receives the approved message, date, time and condition.
 */
export interface FollowUp {
  message: string; sendDate: string | null; sendTime: string | null; condition: string | null;
  timingBasis: string; timingQuote: string | null; timingStatus: 'GROUNDED' | 'FOUNDER_CONFIRM';
}
/** Stage 3D-2: a commercial term the conversation raised, who raised it, and how the message uses it. FOUNDER ONLY. */
export interface CommercialTerm {
  term: string; category: string; quote: string;
  authority: 'PROSPECT_REQUEST' | 'SELLER_DISCUSSED' | 'PENDING_APPROVAL' | 'SELLER_AUTHORIZED';
  messageUse: 'NONE' | 'CONDITIONAL' | 'COMMITS';
}
export interface Recommendation {
  pursue: 'PURSUE' | 'DO_NOT_PURSUE' | 'UNKNOWN';
  strategy: string; rationale: string; basedOn: string[];
  nextAction: { type: 'SEND_MESSAGE' | 'ASK_DIAGNOSTIC_QUESTION' | 'WAIT' | 'STOP_CONTACT'; text: string } | null;
  /** rre-analysis/4 WAIT only; null otherwise (and for every earlier contract). */
  followUp: FollowUp | null;
  /** rre-analysis/4 only; [] otherwise. */
  commercialTerms: CommercialTerm[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
function parseFollowUp(v: unknown, contractVersion: ContractVersion, naType: string | null): FollowUp | null {
  const f = obj(v);
  if (!f || contractVersion !== 'rre-analysis/4' || naType !== 'WAIT') return null;
  const message = str(f.message, 1000);
  const timingStatus = oneOf(f.timing_status, ['GROUNDED', 'FOUNDER_CONFIRM'] as const);
  if (!message || !timingStatus) return null;
  const sendDate = typeof f.send_date === 'string' && DATE.test(f.send_date) ? f.send_date : null;
  return {
    message, timingStatus,
    // a FOUNDER_CONFIRM timing never carries a date (the contract refuses one); ignore anything else defensively
    sendDate: timingStatus === 'GROUNDED' ? sendDate : null,
    sendTime: timingStatus === 'GROUNDED' && sendDate && typeof f.send_time === 'string' && TIME.test(f.send_time) ? f.send_time : null,
    condition: str(f.condition, 300), timingBasis: str(f.timing_basis, 500) ?? '', timingQuote: str(f.timing_quote, 500),
  };
}
export type Severity = 'HIGH' | 'MEDIUM' | 'LOW';
export type Verdict = 'UPHOLD' | 'UPHOLD_WITH_CONCERNS' | 'REJECT_RECOMMENDATION';
export interface ReviewChallenge {
  id: string; target: 'OBSERVATION' | 'HYPOTHESIS' | 'RECOMMENDATION'; targetId: string | null;
  severity: Severity; challenge: string; evidence: EvidenceRef[];
}
/** The independent adversarial review of an rre-analysis/2 output (Stage 2A-5d-2). */
export interface AdversarialReview { verdict: Verdict; rationale: string; challenges: ReviewChallenge[] }
export interface AnalysisOutput {
  contractVersion: ContractVersion;
  /** null for rre-analysis/1, which has no independent review. */
  review: AdversarialReview | null;
  sufficiency: 'SUFFICIENT' | 'PARTIAL' | 'INSUFFICIENT';
  summary: string; missingEvidence: string[];
  observations: Observation[]; hypotheses: Hypothesis[]; unknowns: Unknown[];
  recommendation: Recommendation;
  contactRestrictions: { kind: string; reason: string; evidence: EvidenceRef[] }[];
  reasonsNotToPursue: { reason: string; evidence: EvidenceRef[] }[];
}

const str = (v: unknown, max = 5000): string | null => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | null => (allowed.includes(v as T) ? (v as T) : null);
const ids = (v: unknown) => arr(v).filter((x): x is string => typeof x === 'string');
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function parseRef(v: unknown): EvidenceRef | null {
  const o = obj(v);
  if (!o) return null;
  if (o.type === 'MESSAGE' && str(o.message_id) && str(o.quote)) return { type: 'MESSAGE', messageId: o.message_id as string, quote: str(o.quote, 500)! };
  if (o.type === 'SCREENSHOT' && Number.isInteger(o.position) && (o.position as number) >= 1 && (o.position as number) <= 10) {
    return { type: 'SCREENSHOT', position: o.position as number, quote: str(o.quote, 500) };
  }
  return null;
}
const refs = (v: unknown) => arr(v).map(parseRef).filter((r): r is EvidenceRef => r !== null);

const SEVERITY_ORDER: Severity[] = ['HIGH', 'MEDIUM', 'LOW'];

function parseReview(value: unknown): AdversarialReview | null {
  const r = obj(value);
  const verdict = oneOf(r?.verdict, ['UPHOLD', 'UPHOLD_WITH_CONCERNS', 'REJECT_RECOMMENDATION'] as const);
  if (!r || !verdict || !Array.isArray(r.challenges)) return null;
  const challenges = r.challenges.flatMap((x): ReviewChallenge[] => {
    const c = obj(x);
    const target = oneOf(c?.target, ['OBSERVATION', 'HYPOTHESIS', 'RECOMMENDATION'] as const);
    const severity = oneOf(c?.severity, SEVERITY_ORDER);
    const text = str(c?.challenge, 1000);
    if (!c || !str(c.id) || !target || !severity || !text) return [];
    return [{ id: c.id as string, target, targetId: target === 'RECOMMENDATION' ? null : str(c.target_id, 20), severity, challenge: text, evidence: refs(c.evidence) }];
  });
  challenges.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
  return { verdict, rationale: str(r.verdict_rationale, 1500) ?? '', challenges };
}

/**
 * Parses a stored rre-analysis/1 or rre-analysis/2 output. Returns null if it is
 * not one, or if an rre-analysis/2 output has no readable review (nothing is
 * shown then: a v2 analysis is never shown without its review).
 */
export function parseAnalysisOutput(value: unknown): AnalysisOutput | null {
  const o = obj(value);
  const contractVersion = oneOf(o?.contract_version, CONTRACT_VERSIONS);
  if (!o || !contractVersion) return null;
  const reviewed = contractVersion !== 'rre-analysis/1';
  const review = reviewed ? parseReview(o.adversarial_review) : null;
  if (reviewed && !review) return null;
  const ea = obj(o.evidence_assessment);
  const rec = obj(o.recommendation);
  const sufficiency = oneOf(ea?.sufficiency, ['SUFFICIENT', 'PARTIAL', 'INSUFFICIENT'] as const);
  const pursue = oneOf(rec?.pursue, ['PURSUE', 'DO_NOT_PURSUE', 'UNKNOWN'] as const);
  if (!ea || !rec || !sufficiency || !pursue) return null;
  const na = obj(rec.next_action);
  const naType = oneOf(na?.type, ['SEND_MESSAGE', 'ASK_DIAGNOSTIC_QUESTION', 'WAIT', 'STOP_CONTACT'] as const);
  return {
    contractVersion,
    review,
    sufficiency,
    summary: str(ea.summary, 1000) ?? '',
    missingEvidence: arr(ea.missing_evidence).map((x) => str(x, 500)).filter((x): x is string => !!x),
    observations: arr(o.observations).flatMap((x) => {
      const ob = obj(x);
      const actor = oneOf(ob?.actor, ['PROSPECT', 'SELLER', 'UNCLEAR'] as const);
      const behavior = str(ob?.behavior, 1000);
      return ob && str(ob.id) && actor && behavior ? [{ id: ob.id as string, actor, behavior, evidence: refs(ob.evidence) }] : [];
    }),
    hypotheses: arr(o.hypotheses).flatMap((x) => {
      const h = obj(x);
      const category = oneOf(h?.category, CATEGORY_ORDER);
      const basis = oneOf(h?.basis, ['STATED_BY_PROSPECT', 'HYPOTHESIS'] as const);
      const statement = str(h?.statement, 1000);
      if (!h || !str(h.id) || !category || !basis || !statement) return [];
      return [{
        id: h.id as string, category, statement, basis,
        supporting: ids(h.supporting_observations), contradicting: ids(h.contradicting_observations), competing: ids(h.competing_hypotheses),
        confidence: oneOf(h.confidence, ['HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] as const) ?? 'UNKNOWN',
        uncertainty: str(h.uncertainty, 1000) ?? '',
      }];
    }),
    unknowns: arr(o.unknowns).flatMap((x) => {
      const u = obj(x);
      const question = str(u?.question, 500);
      return question ? [{ question, whyItMatters: str(u?.why_it_matters, 500) ?? '' }] : [];
    }),
    recommendation: {
      pursue,
      strategy: str(rec.strategy, 1500) ?? 'UNKNOWN',
      rationale: str(rec.psychological_rationale, 1500) ?? 'UNKNOWN',
      basedOn: ids(rec.based_on_hypotheses),
      nextAction: naType && str(na?.text) ? { type: naType, text: displayNextActionText(str(na?.text, 2000)!) } : null,
      followUp: parseFollowUp(rec.follow_up, contractVersion, naType),
      commercialTerms: contractVersion !== 'rre-analysis/4' ? [] : arr(rec.commercial_terms).flatMap((x) => {
        const t = obj(x);
        const authority = oneOf(t?.authority, ['PROSPECT_REQUEST', 'SELLER_DISCUSSED', 'PENDING_APPROVAL', 'SELLER_AUTHORIZED'] as const);
        const messageUse = oneOf(t?.message_use, ['NONE', 'CONDITIONAL', 'COMMITS'] as const);
        const term = str(t?.term, 200), quote = str(t?.quote, 500), category = str(t?.category, 40);
        return term && quote && category && authority && messageUse ? [{ term, quote, category, authority, messageUse }] : [];
      }),
    },
    contactRestrictions: arr(o.contact_restrictions).flatMap((x) => {
      const c = obj(x);
      return c && str(c.kind) ? [{ kind: c.kind as string, reason: str(c.reason, 1000) ?? '', evidence: refs(c.evidence) }] : [];
    }),
    reasonsNotToPursue: arr(o.reasons_not_to_pursue).flatMap((x) => {
      const r = obj(x);
      return r && str(r.reason) ? [{ reason: str(r.reason, 1000)!, evidence: refs(r.evidence) }] : [];
    }),
  };
}

// ---------------------------------------------------------------- the analysis row and its state

export interface AnalysisRow {
  id: string; version: number; status: 'PENDING' | 'COMPLETE' | 'INSUFFICIENT_EVIDENCE' | 'ERROR';
  evidence_version: number; evidence_manifest: unknown; output: unknown;
  ai_classification: 'GREEN' | 'YELLOW' | 'RED' | null; ai_proposed_message: string | null;
  error: string | null; model: string | null; prompt_version: string | null; created_at: string; completed_at: string | null;
}
export interface RestrictionRow { id: string; kind: string; source: string; status: string; note: string | null; created_at: string }

export type AnalysisState = 'NONE' | 'IN_PROGRESS' | 'READY' | 'INSUFFICIENT' | 'STALE' | 'REJECTED' | 'NOT_RUN' | 'FAILED';

/**
 * Spending refusals raised by the database reservation (internal_reserve_ai_spend) BEFORE any
 * provider dispatch. The pipeline still records the started analysis as ERROR with
 * "PIPELINE_ERROR: <code>", but no provider was called and nothing was analysed.
 */
export const PRE_DISPATCH_REFUSALS = ['SPENDING_DISABLED', 'BUDGET_EXCEEDED', 'RATE_LIMITED', 'MODEL_NOT_PRICED', 'RESERVATION_TOO_LARGE'] as const;
export const isPreDispatchRefusal = (code: string) => (PRE_DISPATCH_REFUSALS as readonly string[]).includes(code);

/** The refusal code of an ERROR analysis that was refused before dispatch, else null. */
export function preDispatchRefusal(row: AnalysisRow | null): string | null {
  if (row?.status !== 'ERROR') return null;
  const m = /^PIPELINE_ERROR: ([A-Z_]+)$/.exec(row.error ?? '');
  return m && isPreDispatchRefusal(m[1]) ? m[1] : null;
}

/**
 * State of the latest analysis for a case. `analyses` is every analysis of the
 * case (any order). STALE = the evidence changed since the analysis (it cannot
 * be approved; the database refuses with STALE_ANALYSIS).
 */
export function analysisState(analyses: AnalysisRow[], caseEvidenceVersion: number): { state: AnalysisState; latest: AnalysisRow | null } {
  if (analyses.length === 0) return { state: 'NONE', latest: null };
  const latest = [...analyses].sort((a, b) => b.version - a.version)[0];
  if (latest.status === 'PENDING') return { state: 'IN_PROGRESS', latest };
  if (latest.status === 'ERROR') {
    const e = latest.error ?? '';
    if (e.startsWith('REJECTED')) return { state: 'REJECTED', latest };
    if (e.startsWith('STALE')) return { state: 'STALE', latest };
    if (preDispatchRefusal(latest)) return { state: 'NOT_RUN', latest };
    return { state: 'FAILED', latest };
  }
  if (latest.evidence_version !== caseEvidenceVersion) return { state: 'STALE', latest };
  return { state: latest.status === 'INSUFFICIENT_EVIDENCE' ? 'INSUFFICIENT' : 'READY', latest };
}

export const STATE_TEXT: Record<AnalysisState, { title: string; body: string; tone: 'info' | 'warn' | 'private' }> = {
  NONE: { title: 'No analysis yet', body: 'No analysis has been run for this case.', tone: 'info' },
  IN_PROGRESS: { title: 'Analysis in progress', body: 'An analysis was started and has not finished. Nothing is shown until it is complete and has passed the analysis contract.', tone: 'info' },
  READY: { title: 'Analysis ready for review', body: 'Based on the current evidence. Review it before any decision; nothing is sent from this page.', tone: 'private' },
  INSUFFICIENT: { title: 'Insufficient evidence', body: 'The analysis found too little evidence for findings. Only what is missing is shown; no hypotheses or recommendation were made.', tone: 'warn' },
  STALE: { title: 'Stale — evidence changed', body: 'The evidence changed after this analysis (for example a screenshot was deleted or a reply was added). It cannot be approved. Request a re-analysis.', tone: 'warn' },
  REJECTED: { title: 'Analysis rejected', body: 'The analysis did not pass the analysis contract (for example a quote that is not in the evidence) and was discarded. No findings are kept.', tone: 'warn' },
  NOT_RUN: { title: 'Analysis not run', body: 'No provider was called and no AI analysis was produced.', tone: 'info' },
  FAILED: { title: 'Analysis failed', body: 'The analysis did not complete. No findings are kept.', tone: 'warn' },
};

/**
 * Stage 2A-5d-4b: an analysis the pipeline's FAKE provider actually completed (no AI; a pipeline
 * test on staging), labelled so it is never mistaken for an analysis. Only a completed analysis
 * proves the fake ran: an ERROR row stores the CONFIGURED model even when no provider was called
 * (for example a spending refusal), so its model column proves nothing.
 */
export function isFakeProviderAnalysis(row: AnalysisRow | null): boolean {
  return (row?.status === 'COMPLETE' || row?.status === 'INSUFFICIENT_EVIDENCE') && !!row.model && row.model.includes('FAKE-PROVIDER');
}

/** Findings are shown only for an analysis that passed the contract and is not in progress. */
export function showsFindings(state: AnalysisState) {
  return state === 'READY' || state === 'INSUFFICIENT' || state === 'STALE';
}

/**
 * The proposed message, only when it may be shown as a draft: a current, accepted
 * analysis recommending SEND_MESSAGE, with no active contact restriction, not RED,
 * and not rejected by the independent review. Even then it is only text for the
 * founder to review; nothing sends it.
 */
/** Analyses stored before 29 Nov 2026 carry the old rejected-recommendation text, which read as "never contact". */
export const LEGACY_REJECTED_TEXT_START = 'No contact. The independent adversarial review rejected the original recommendation';
export const REJECTED_DRAFT_TEXT = 'Draft withheld: the independent review rejected the recommended message, so it and its contact instructions '
  + 'were removed. This is not a decision about the prospect: see the review, then write a verified message, leave '
  + 'the case pending, or choose RED only if the evidence shows the prospect should not be contacted.';
function displayNextActionText(t: string): string {
  return t.startsWith(LEGACY_REJECTED_TEXT_START) ? REJECTED_DRAFT_TEXT : t;
}

/** An unfilled seller slot such as "[SELLER: inspection address]": it must never reach a business or a buyer. */
export const SELLER_SLOT = /\[\s*SELLER\s*:/i;

/** A VERIFY FIRST in the strategy that names a fact (not "none"/"nothing"). */
export const UNRESOLVED_VERIFY_FIRST = /VERIFY FIRST:\s*(?!(?:none|nothing|n\/a)\b)[^\s.]/i;

export function proposedMessage(state: AnalysisState, row: AnalysisRow | null, output: AnalysisOutput | null, restrictions: RestrictionRow[]):
  { text: string | null; withheld: string | null; needsVerifiedMessage?: boolean } {
  if (!row || !output || !row.ai_proposed_message) return { text: null, withheld: null };
  if (restrictions.some((r) => r.status === 'ACTIVE')) return { text: null, withheld: 'Withheld: this case has an active contact restriction. Do not contact the prospect.' };
  if (output.review?.verdict === 'REJECT_RECOMMENDATION') return { text: null, withheld: 'Withheld: the independent review rejected this recommendation.' };
  // The draft is not ready to send while the recommendation still needs a fact confirmed (VERIFY FIRST), or while
  // the independent review has a MEDIUM or HIGH concern about the recommendation (for example an unverified
  // availability, price, day or time), whatever the verdict. The draft stays visible in the recommendation; the
  // founder writes and approves a verified message instead.
  if (UNRESOLVED_VERIFY_FIRST.test(output.recommendation.strategy)) {
    return { text: null, needsVerifiedMessage: true, withheld: 'Withheld until the seller confirms the VERIFY FIRST fact in the strategy. The draft is shown in the recommendation; once the fact is confirmed, write the message yourself.' };
  }
  if (output.review?.challenges.some((c) => c.target === 'RECOMMENDATION' && (c.severity === 'HIGH' || c.severity === 'MEDIUM'))) {
    return { text: null, needsVerifiedMessage: true, withheld: 'Withheld: the independent review raised a concern about this recommendation (see the review). The draft is shown in the recommendation; check it and write the message yourself if contact is still right.' };
  }
  if (state !== 'READY') return { text: null, withheld: 'Withheld: this analysis is not current. Request a re-analysis.' };
  if (row.ai_classification === 'RED') return { text: null, withheld: null };
  const type = output.recommendation.nextAction?.type;
  // Stage 3D: a WAIT's prepared message is a draft too (sent later, at the approved time, only if the prospect has not replied)
  if (type !== 'SEND_MESSAGE' && !(type === 'WAIT' && output.recommendation.followUp)) return { text: null, withheld: null };
  return { text: row.ai_proposed_message, withheld: null };
}

// ---------------------------------------------------------------- adversarial challenges

export interface Challenge { kind: 'CONTRADICTION' | 'COMPETING' | 'LOW_CONFIDENCE' | 'REASON_NOT_TO_PURSUE' | 'UNKNOWN' | 'RESTRICTION'; text: string }

/**
 * Challenges to the analysis and its recommendation, drawn only from what the
 * analysis itself recorded (the independent review of rre-analysis/2 is shown
 * separately, from output.review):
 * evidence that contradicts a hypothesis, competing explanations, weak or
 * unknown confidence behind the recommendation, reasons not to pursue, open
 * unknowns and contact restrictions.
 */
export function challenges(output: AnalysisOutput, restrictions: RestrictionRow[] = []): Challenge[] {
  const out: Challenge[] = [];
  const obs = new Map(output.observations.map((o) => [o.id, o]));
  const hyp = new Map(output.hypotheses.map((h) => [h.id, h]));
  for (const r of restrictions.filter((x) => x.status === 'ACTIVE')) {
    out.push({ kind: 'RESTRICTION', text: `Active contact restriction (${r.kind}, ${r.source}): any recommendation to contact is overridden.` });
  }
  for (const h of output.hypotheses) {
    for (const id of h.contradicting) {
      const o = obs.get(id);
      out.push({ kind: 'CONTRADICTION', text: `${h.id} (“${h.statement}”) is contradicted by ${id}${o ? `: ${o.behavior}` : ''}` });
    }
    for (const id of h.competing) {
      const c = hyp.get(id);
      out.push({ kind: 'COMPETING', text: `${h.id} competes with ${id}${c ? ` (“${c.statement}”)` : ''}` });
    }
  }
  for (const id of output.recommendation.basedOn) {
    const h = hyp.get(id);
    if (h && (h.confidence === 'LOW' || h.confidence === 'UNKNOWN')) {
      out.push({ kind: 'LOW_CONFIDENCE', text: `The recommendation rests on ${id}, which has ${h.confidence} confidence: ${h.uncertainty}` });
    }
  }
  for (const r of output.reasonsNotToPursue) out.push({ kind: 'REASON_NOT_TO_PURSUE', text: r.reason });
  for (const u of output.unknowns) out.push({ kind: 'UNKNOWN', text: `${u.question}${u.whyItMatters ? ` — ${u.whyItMatters}` : ''}` });
  return out;
}

/** Excluded (deleted) screenshots listed in a v2 evidence manifest. */
export function excludedScreenshots(manifest: unknown): number[] {
  return arr(obj(manifest)?.excluded_screenshots).map((x) => obj(x)?.position).filter((p): p is number => Number.isInteger(p));
}

export function describeRef(ref: EvidenceRef, messageKinds: Record<string, string> = {}): string {
  if (ref.type === 'SCREENSHOT') {
    return `Screenshot ${ref.position}${ref.quote ? `: “${ref.quote}” (model-reported, not verified)` : ''}`;
  }
  const kind = messageKinds[ref.messageId];
  const label = kind === 'PROSPECT_RESPONSE' ? 'Prospect reply' : kind === 'RECOVERY_SENT' ? 'Sent recovery message' : 'Pasted conversation';
  return `${label}: “${ref.quote}”`;
}
