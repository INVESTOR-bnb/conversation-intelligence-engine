// One paid model call, exactly as the pipeline has made it since Stage 2A-6c (moved here unchanged in Stage 3C so the
// inline pipeline and the independent analyst/reviewer stages run the SAME code):
//   committed dispatch record → free input count (inside the reserved bound, with a margin) → the shared scheduler admits
//   the generation start BEFORE its timer starts → ONE provider request with a timeout → usage reported before the answer
//   is judged → output cap, input bound, stop reason, JSON and schema checks (fail closed). Never retried.
// The only thing that differs between callers is HOW the dispatch is recorded (inline: internal_ai_dispatch; staged: the
// fenced internal_job_dispatch) and how much time is left (the deadline function).

import { PipelineFailure } from './evidence.ts';
import { validateOutput } from './structuredOutput.ts';
import {
  DbError, ProviderCallError, type AnalysisProvider, type ApprovedCall, type ContentPart, type ModelConfig, type PipelineLogger,
  type ProviderRequest, type ProviderResponse, type Role, type TermsCall,
} from './types.ts';

export const KNOWN_STOPS = ['max_tokens', 'refusal', 'pause_turn', 'tool_use', 'stop_sequence', 'model_context_window_exceeded'];
/** The database accepts 0..10,000,000 tokens per count. */
const MAX_TOKENS = 10_000_000;
/** count_tokens is an estimate ("may differ by a small amount"): the bound must hold with this margin. */
export const INPUT_COUNT_MARGIN = 1.1;
/** Longest wait for a token count (it generates nothing; a slow count just refuses the call). */
export const COUNT_TIMEOUT_MS = 10_000;

export interface Usage { inputTokens: number; outputTokens: number; costUsd: number }

export interface CallerEnv {
  analysisId: string;
  provider: AnalysisProvider;
  logger: PipelineLogger;
  now: () => number;
  /** Accumulates the reported usage of every call made through this caller. */
  usage: Usage;
  /** Records (and commits) the paid dispatch BEFORE anything leaves. */
  recordDispatch(role: Role): Promise<ApprovedCall>;
  reportUsage(role: Role, inputTokens: number, outputTokens: number): Promise<void>;
  /** Stage 3A freshness check; absent → no check. */
  evidenceCurrent?: () => Promise<{ current: boolean; reason: string | null }>;
  /** Milliseconds left before the completion reserve; throws DEADLINE_<phase> when fewer than `need` remain. */
  deadline(phase: string, need: number): number;
  /** Per-call caps: the reviewer's (and the analyst's unless analystCallTimeoutMs), and time kept for the reviewer. */
  timeouts: { callTimeoutMs: number; analystCallTimeoutMs?: number; reviewerReserveMs?: number };
}

export function createModelCaller(env: CallerEnv) {
  const { analysisId, provider, logger, now, usage } = env;

  /** Stage 3A: refuses stale evidence (changed evidence version or transcript head); fails closed if unknown. */
  async function fresh(at: string): Promise<void> {
    if (!env.evidenceCurrent) return;
    let r: { current: boolean; reason: string | null };
    try {
      r = await env.evidenceCurrent();
    } catch {
      logger.event('evidence.freshness_unknown', { analysisId, at });
      throw new PipelineFailure('EVIDENCE_FRESHNESS_UNKNOWN');
    }
    if (!r?.current) {
      logger.event('evidence.stale', { analysisId, at, reason: r?.reason ?? null });
      throw new PipelineFailure('STALE_EVIDENCE');
    }
  }

  /**
   * Stage 3A: waits for the provider-wide scheduler to admit one request start (providers that share capacity
   * only). The wait may use at most the time that still leaves the existing deadline minimum (`1 + keep` ms);
   * nothing is sent if the start cannot be admitted in time, and the deadline is re-checked afterwards.
   */
  async function slot(role: Role, purpose: 'ESTIMATE' | 'GENERATE', keep: number): Promise<void> {
    if (!provider.awaitSlot) return;
    const maxWait = env.deadline(role, 1 + keep) - 1 - keep;
    try {
      await provider.awaitSlot(role, purpose, maxWait);
    } catch (e) {
      logger.event('provider.slot_refused', { analysisId, role, purpose });
      throw e instanceof PipelineFailure ? e : new PipelineFailure(`PROVIDER_SLOT_UNAVAILABLE_${role}`);
    }
    env.deadline(role, 1 + keep);
  }

  /**
   * Counts the exact request's input tokens without sending it for generation. Required for a
   * priced call; a call that cannot be counted, or whose count (with the margin) exceeds the
   * reserved input bound, is refused before its dispatch record.
   */
  async function checkInput(role: Role, request: Omit<ProviderRequest, 'signal'>, bound: TermsCall): Promise<void> {
    if (!provider.countInputTokens) return; // a priced call without a counter was refused before its dispatch
    await slot(role, 'ESTIMATE', 0);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let counted: number | null;
    try {
      counted = tokenCount(await Promise.race([
        provider.countInputTokens({ ...request, signal: controller.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new Error('count timeout')); }, Math.min(COUNT_TIMEOUT_MS, env.deadline(role, 1)));
        }),
      ]));
    } catch {
      counted = null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (counted === null) {
      logger.event('spend.input_count_failed', { analysisId, role });
      throw new PipelineFailure(`TOKEN_COUNT_FAILED_${role}`);
    }
    const ok = Math.ceil(counted * INPUT_COUNT_MARGIN) <= bound.inputBound;
    logger.event('spend.input_counted', { analysisId, role, inputTokens: counted, inputBound: bound.inputBound, ok });
    if (!ok) throw new PipelineFailure(`INPUT_EXCEEDS_RESERVATION_${role}`);
  }

  async function call(role: Role, m: ModelConfig, system: string, content: ContentPart[], schema: Record<string, unknown>,
    approved: ApprovedCall, bound: TermsCall): Promise<unknown> {
    env.deadline(role, 1);
    // A priced call must be countable before anything is recorded or sent.
    if ((bound.inputUsdPerMTok > 0 || bound.outputUsdPerMTok > 0) && !provider.countInputTokens) {
      throw new PipelineFailure(`TOKEN_COUNT_UNAVAILABLE_${role}`);
    }
    // Stage 3A: still current right before this call is dispatched (nothing is recorded or sent if stale)
    await fresh(role);
    // The dispatch record is committed before anything can leave. If it fails or its outcome is
    // unknown, nothing is sent (should it have committed, the database holds the reservation).
    let dispatched: ApprovedCall;
    try {
      dispatched = await env.recordDispatch(role);
    } catch (e) {
      logger.event('spend.dispatch_failed', { analysisId, role, dbCode: e instanceof DbError ? e.code : null });
      throw new PipelineFailure(e instanceof DbError && (e.code === 'FENCED' || e.code === 'SPENDING_DISABLED') ? e.code : `DISPATCH_FAILED_${role}`);
    }
    if (dispatched?.model !== approved.model || dispatched?.maxOutputTokens !== approved.maxOutputTokens || approved.model !== m.model) {
      throw new PipelineFailure(`DISPATCH_MISMATCH_${role}`);
    }
    // Count the exact request (it carries the conversation: hence after the dispatch record).
    const keep = role === 'ANALYST' ? env.timeouts.reviewerReserveMs ?? 0 : 0;
    try {
      await checkInput(role, { role, model: approved.model, system, content, schema, maxOutputTokens: approved.maxOutputTokens }, bound);
      // Stage 3A: the generation request's start is admitted by the shared scheduler BEFORE its timer starts
      await slot(role, 'GENERATE', keep);
    } catch (e) {
      // No generation request was made and counting is free: the call's usage is exactly 0/0.
      try {
        await env.reportUsage(role, 0, 0);
      } catch (r) {
        logger.event('spend.usage_report_failed', { analysisId, role, dbCode: r instanceof DbError ? r.code : null });
      }
      throw e;
    }
    const cap = role === 'ANALYST' ? env.timeouts.analystCallTimeoutMs ?? env.timeouts.callTimeoutMs : env.timeouts.callTimeoutMs;
    const timeout = Math.min(cap, env.deadline(role, 1 + keep) - keep);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t0 = now();
    let response: ProviderResponse;
    try {
      response = await Promise.race([
        provider.call({ role, model: approved.model, system, content, schema, maxOutputTokens: approved.maxOutputTokens, signal: controller.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new PipelineFailure(`PROVIDER_TIMEOUT_${role}`)); }, timeout);
        }),
      ]);
    } catch (e) {
      // Usage unknown: the request may have reached the provider. Nothing is reported, so the
      // reservation is held (potentially billable) until reconciliation — whatever the error
      // says (even an HTTP error is not taken as proof that nothing was billed).
      const pe = e instanceof ProviderCallError ? e : null;
      logger.event('provider.call', { analysisId, role, ok: false, ms: now() - t0, usageKnown: false,
        errorKind: pe ? pe.kind : e instanceof PipelineFailure ? 'TIMEOUT' : 'OTHER', httpStatus: pe?.httpStatus ?? null,
        requestId: safeId(pe?.requestId) });
      throw e instanceof PipelineFailure ? e : new PipelineFailure(`PROVIDER_ERROR_${role}`);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    const inTok = tokenCount(response?.inputTokens);
    const outTok = tokenCount(response?.outputTokens);
    if (inTok === null || outTok === null) {
      logger.event('provider.call', { analysisId, role, ok: false, ms: now() - t0, usageKnown: false });
      throw new PipelineFailure(`PROVIDER_USAGE_UNKNOWN_${role}`);
    }
    const stop = typeof response?.stopReason === 'string' ? response.stopReason : 'missing';
    logger.event('provider.call', { analysisId, role, ok: stop === 'end_turn', ms: now() - t0, inputTokens: inTok, outputTokens: outTok,
      stopReason: stop === 'end_turn' || KNOWN_STOPS.includes(stop) ? stop : 'other', requestId: safeId(response.requestId) });
    // Billed whatever the answer turns out to be: report before judging it.
    try {
      await env.reportUsage(role, inTok, outTok);
    } catch (e) {
      logger.event('spend.usage_report_failed', { analysisId, role, dbCode: e instanceof DbError ? e.code : null });
      throw new PipelineFailure(`USAGE_REPORT_FAILED_${role}`);
    }
    usage.inputTokens += inTok;
    usage.outputTokens += outTok;
    usage.costUsd += (inTok * m.inputPerMTok + outTok * m.outputPerMTok) / 1_000_000;
    if (outTok > approved.maxOutputTokens) throw new PipelineFailure(`PROVIDER_LIMIT_EXCEEDED_${role}`);
    if (inTok > bound.inputBound) throw new PipelineFailure(`PROVIDER_INPUT_EXCEEDED_${role}`);
    if (stop === 'refusal') throw new PipelineFailure(`PROVIDER_REFUSED_${role}`);
    if (stop !== 'end_turn') throw new PipelineFailure(`PROVIDER_INCOMPLETE_${role}`);
    const answer = unwrapAnswer(typeof response.text === 'string' ? response.text : '');
    const d = response.diagnostics ?? {};
    // Shape only: never the answer or any conversation text.
    const shapeFields = { analysisId, role, shape: typeof d.answerShape === 'string' ? d.answerShape : answer.shape,
      chars: typeof d.answerChars === 'number' ? d.answerChars : (typeof response.text === 'string' ? response.text.length : 0),
      inputTokens: inTok, outputTokens: outTok, reasoningTokens: tokenCount(d.reasoningTokens), requestId: safeId(response.requestId) };
    if (answer.body === null) {
      logger.event('provider.answer_unparsable', shapeFields);
      throw new PipelineFailure(`INVALID_JSON_${role}`);
    }
    if (shapeFields.shape !== 'JSON') logger.event('provider.answer_normalized', shapeFields);
    const value: unknown = JSON.parse(answer.body);
    const off = validateOutput(value, schema);
    if (off !== null) {
      logger.event('provider.schema_invalid', { analysisId, role, path: off.slice(0, 120) });
      throw new PipelineFailure(`SCHEMA_INVALID_${role}`);
    }
    return value;
  }

  return { call, fresh, slot, checkInput };
}

/**
 * How an answer text is formatted. Harmless formatting is removed deterministically: surrounding
 * whitespace, a leading byte-order mark, or ONE code fence (``` or ```json) enclosing the whole
 * answer. Nothing else is repaired: no text is cut out of prose, no brackets are added, nothing is
 * invented. The unwrapped body must parse as JSON; the schema and the database contract still judge it.
 */
export type AnswerShape = 'JSON' | 'JSON_WHITESPACE' | 'JSON_BOM' | 'JSON_FENCED'
  | 'EMPTY' | 'FENCED_MALFORMED' | 'TEXT_AROUND_JSON' | 'NOT_JSON' | 'MALFORMED_JSON';
export function unwrapAnswer(text: string): { body: string | null; shape: AnswerShape } {
  const bom = text.startsWith('﻿');
  const trimmed = (bom ? text.slice(1) : text).trim();
  if (trimmed === '') return { body: null, shape: 'EMPTY' };
  const fence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```$/i.exec(trimmed);
  const body = fence ? fence[1].trim() : trimmed;
  try {
    JSON.parse(body);
  } catch {
    if (fence) return { body: null, shape: 'FENCED_MALFORMED' };
    if (/^[{[]/.test(body)) return { body: null, shape: 'MALFORMED_JSON' };
    return { body: null, shape: /[{[]/.test(body) ? 'TEXT_AROUND_JSON' : 'NOT_JSON' };
  }
  return { body, shape: fence ? 'JSON_FENCED' : bom ? 'JSON_BOM' : body !== text ? 'JSON_WHITESPACE' : 'JSON' };
}

/** A provider-reported token count, or null when it is not a plausible count (usage then counts as unknown). */
export function tokenCount(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_TOKENS ? v : null;
}

/** A provider request id fit for a log line (opaque, short, no spaces), or null. */
export function safeId(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null;
}
