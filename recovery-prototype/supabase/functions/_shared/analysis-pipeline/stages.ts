// Stage 3C — the independent analyst and reviewer stages. One stage per worker invocation (Supabase Free plan: 150 s
// wall clock per invocation), each with its own execution window. The per-call code is modelCall.ts, unchanged; the
// prompts, schemas, pre-reviewer check, merge and the database contract are the existing ones.
//
//   ANALYST  : evidence (from the snapshot, re-hashed) → fresh → reservation terms → analyst call (fenced dispatch) →
//              parse + Stage 3B pre-check (a certain contract rejection stops here, before the reviewer is paid) →
//              immutable checkpoint of the validated answer → the database queues and kicks the reviewer stage.
//   REVIEWER : evidence → fresh → terms → the checkpoint (fenced read; same prompt version, schema re-validated) →
//              reviewer call (fenced dispatch) → merge → internal_complete_analysis through the fenced finish (the
//              contract decides). A reviewer failure keeps the checkpoint: the founder may start a reviewer-only
//              recovery (new reservation, evidence re-checked) without repeating the analyst request.
//
// Every write carries the claim's fence: a worker whose claim expired (or was taken over) cannot dispatch, checkpoint
// or finish (FENCED) — it simply stops. Nothing is retried automatically; an ambiguous dispatched request stays HELD.

import { analystContractProblems } from './analystChecks.ts';
import { loadEvidence, PipelineFailure, snapshotRestricted } from './evidence.ts';
import { COUNT_TIMEOUT_MS, createModelCaller, type Usage } from './modelCall.ts';
import { merge, parseAnalyst, parseReviewer, reviewInput, termsProblem, type AnalystResult } from './pipeline.ts';
import { analystContent, ANALYST_SYSTEM, PROMPT_VERSION, reviewerContent, REVIEWER_SYSTEM } from './prompts.ts';
import { ANALYST_SCHEMA, REVIEWER_SCHEMA } from './schemas.ts';
import { validateOutput } from './structuredOutput.ts';
import {
  DbError, type AnalysisProvider, type AnalysisRecord, type ApprovedCall, type CompletionParams, type MessageRow, type ModelConfig,
  type PipelineLogger, type ReservationTerms, type Role, type ScreenshotFile,
} from './types.ts';

/**
 * Stage timing within one invocation (Free plan: 150 s wall clock). Measured kimi-k3: analyst 32.7–53.9 s (v8.1),
 * reviewer 7.6–35.0 s. The analyst gets 105 s (was 80 s minus everything before it), the reviewer 75 s (was 45 s).
 */
export const STAGE_TIMING = Object.freeze({
  invocationBudgetMs: 140_000,
  analystCallCapMs: 105_000,
  reviewerCallCapMs: 75_000,
  completionReserveMs: 10_000,
});
export type StageTiming = typeof STAGE_TIMING;

/**
 * The longest scheduling wait a stage may still accept before its first dispatch without shortening its model window:
 * the invocation budget minus time used, the completion reserve, the token count and the full call cap. Longer waits are
 * not taken in the worker: the stage is given back to the queue (no dispatch) and resumes in a later invocation.
 */
export function stageWaitAllowanceMs(stage: Role, elapsedMs: number, t: StageTiming = STAGE_TIMING): number {
  const cap = stage === 'ANALYST' ? t.analystCallCapMs : t.reviewerCallCapMs;
  return Math.max(0, t.invocationBudgetMs - elapsedMs - t.completionReserveMs - COUNT_TIMEOUT_MS - cap);
}

export interface StageJob { analysisId: string; caseId: string; stage: Role; fence: number; reusesAnalystOf: string | null }

export interface StageCheckpoint {
  analysisId: string;
  output: unknown;
  referenceTime: string;
  promptVersion: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  reused: boolean;
}

/** Service-role access for one claimed stage. Every write is fenced by the claim. */
export interface StageDb {
  getAnalysis(analysisId: string): Promise<AnalysisRecord | null>;
  activeRestrictionCount(caseId: string): Promise<number>;
  getMessages(caseId: string, ids: string[]): Promise<MessageRow[]>;
  getScreenshotFile(caseId: string, screenshotId: string): Promise<ScreenshotFile | null>;
  evidenceCurrent(analysisId: string): Promise<{ current: boolean; reason: string | null }>;
  reservationTerms(analysisId: string): Promise<ReservationTerms>;
  dispatch(analysisId: string, fence: number, role: Role): Promise<ApprovedCall>;
  reportUsage(analysisId: string, role: Role, inputTokens: number, outputTokens: number): Promise<void>;
  checkpoint(analysisId: string, fence: number, output: unknown, referenceTime: string, promptVersion: string, model: string): Promise<void>;
  readCheckpoint(analysisId: string, fence: number): Promise<StageCheckpoint | null>;
  finish(analysisId: string, fence: number, code: string, params: Omit<CompletionParams, 'analysisId'>): Promise<{ status: string; jobState: string; code: string }>;
}

export interface StageConfig {
  analyst: ModelConfig;
  reviewer: ModelConfig;
  textOnly?: boolean;
  maxScreenshotBytes: number;
  /** When this invocation started (the stage's window is measured from here). */
  startedAt: number;
  now?: () => number;
  timing?: StageTiming;
}

export interface StageResult {
  outcome: 'CHECKPOINTED' | 'COMPLETED' | 'REJECTED' | 'FAILED' | 'FENCED' | 'UNRECORDED';
  code: string;
}

export async function runStage(job: StageJob, deps: { db: StageDb; provider: AnalysisProvider; logger: PipelineLogger; config: StageConfig }): Promise<StageResult> {
  const { db, provider, logger, config } = deps;
  const now = config.now ?? (() => Date.now());
  const t = config.timing ?? STAGE_TIMING;
  const id = job.analysisId;
  const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const model = `analyst:${config.analyst.model}|reviewer:${config.reviewer.model}`.slice(0, 100);
  let detected: CompletionParams['detectedRestrictions'] = [];
  let analystUsage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const deadline = (phase: string, need: number): number => {
    const left = t.invocationBudgetMs - (now() - config.startedAt) - t.completionReserveMs;
    if (left < need) throw new PipelineFailure(`DEADLINE_${phase}`);
    return left;
  };
  const mc = createModelCaller({
    analysisId: id, provider, logger, now, usage, deadline,
    timeouts: { callTimeoutMs: t.reviewerCallCapMs, analystCallTimeoutMs: t.analystCallCapMs },
    recordDispatch: (role) => db.dispatch(id, job.fence, role),
    reportUsage: (role, i, o) => db.reportUsage(id, role, i, o),
    evidenceCurrent: () => db.evidenceCurrent(id),
  });
  logger.event('stage.started', { analysisId: id, stage: job.stage, fence: job.fence, reviewOnly: job.reusesAnalystOf !== null });

  try {
    if ((provider as { maxRetries?: unknown }).maxRetries !== 0) throw new PipelineFailure('PROVIDER_RETRIES_NOT_DISABLED');
    const record = await db.getAnalysis(id);
    if (!record || record.id !== id || record.caseId !== job.caseId || record.status !== 'PENDING') throw new PipelineFailure('ANALYSIS_NOT_PENDING');
    if (snapshotRestricted(record.evidenceManifest)) throw new PipelineFailure('CONTACT_RESTRICTED');
    if ((await db.activeRestrictionCount(job.caseId)) > 0) throw new PipelineFailure('CONTACT_RESTRICTED');
    const evidence = await loadEvidence(db, record, config.maxScreenshotBytes);
    if (config.textOnly && evidence.screenshots.length > 0) throw new PipelineFailure('PAID_PROVIDER_TEXT_ONLY');
    await mc.fresh('LOAD');
    const terms = await readTerms(job.reusesAnalystOf !== null);
    const approved = (c: ReservationTerms['analyst']): ApprovedCall => ({ model: c.model, maxOutputTokens: c.maxOutputTokens });

    if (job.stage === 'ANALYST') {
      const referenceTime = config.startedAt;
      const value = await mc.call('ANALYST', config.analyst, ANALYST_SYSTEM, analystContent(evidence, referenceTime, record.timeZone), ANALYST_SCHEMA,
        approved(terms.analyst), terms.analyst);
      const analyst = parseAnalyst(value);
      detected = analyst.detected;
      const precheck = analystContractProblems(analyst.status, analyst.body, evidence, { nowMs: referenceTime, timeZone: record.timeZone });
      if (precheck.length > 0) {
        const error = `REJECTED by analysis contract rre-analysis/1 (checked before the review; no reviewer call): ${precheck.slice(0, 10).join('; ')}`
          + (precheck.length > 10 ? ` (+${precheck.length - 10} more)` : '');
        await finish('CONTRACT_REJECTED', { status: 'ERROR', error: error.slice(0, 2000) });
        logger.event('stage.rejected', { analysisId: id, stage: 'ANALYST', problems: precheck.length });
        return { outcome: 'REJECTED', code: 'CONTRACT_REJECTED' };
      }
      await db.checkpoint(id, job.fence, value, new Date(referenceTime).toISOString(), PROMPT_VERSION, config.analyst.model);
      logger.event('stage.checkpointed', { analysisId: id, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
      return { outcome: 'CHECKPOINTED', code: 'OK' };
    }

    // REVIEWER
    const cp = await db.readCheckpoint(id, job.fence);
    if (!cp) throw new PipelineFailure('CHECKPOINT_UNAVAILABLE');
    if (cp.promptVersion !== PROMPT_VERSION) throw new PipelineFailure('CHECKPOINT_PROMPT_CHANGED');
    if (cp.model !== config.analyst.model) throw new PipelineFailure('CHECKPOINT_MODEL_CHANGED');
    if (validateOutput(cp.output, ANALYST_SCHEMA) !== null) throw new PipelineFailure('CHECKPOINT_INVALID');
    const analyst: AnalystResult = parseAnalyst(cp.output);
    detected = analyst.detected;
    if (!cp.reused) {
      analystUsage = { inputTokens: cp.inputTokens, outputTokens: cp.outputTokens,
        costUsd: (cp.inputTokens * config.analyst.inputPerMTok + cp.outputTokens * config.analyst.outputPerMTok) / 1_000_000 };
    }
    const referenceTime = Date.parse(cp.referenceTime);
    if (!Number.isFinite(referenceTime)) throw new PipelineFailure('CHECKPOINT_INVALID');
    const review = parseReviewer(await mc.call('REVIEWER', config.reviewer, REVIEWER_SYSTEM,
      reviewerContent(evidence, reviewInput(analyst), referenceTime, record.timeZone), REVIEWER_SCHEMA, approved(terms.reviewer), terms.reviewer));
    const merged = merge(analyst, review);
    deadline('BEFORE_COMPLETION', 0);
    const res = await finish('OK', {
      status: analyst.status, output: merged.output, classification: merged.classification, proposedMessage: merged.proposedMessage,
    });
    if (res.status === 'COMPLETE' || res.status === 'INSUFFICIENT_EVIDENCE') {
      const code = review.verdict === 'REJECT_RECOMMENDATION' ? 'RECOMMENDATION_REJECTED_BY_REVIEW' : 'OK';
      logger.event('stage.completed', { analysisId: id, code });
      return { outcome: 'COMPLETED', code };
    }
    logger.event('stage.rejected', { analysisId: id, stage: 'REVIEWER', code: res.code });
    return { outcome: res.code === 'CONTRACT_REJECTED' ? 'REJECTED' : 'FAILED', code: res.code };
  } catch (e) {
    const code = e instanceof PipelineFailure ? e.code : e instanceof DbError && e.code === 'FENCED' ? 'FENCED' : 'INTERNAL_ERROR';
    if (code === 'FENCED') {
      // the claim is gone (expired, or another invocation owns it): this worker writes nothing more
      logger.event('stage.fenced', { analysisId: id, stage: job.stage });
      return { outcome: 'FENCED', code };
    }
    try {
      await finish(code, { status: 'ERROR', error: `PIPELINE_ERROR: ${code}` });
      logger.event('stage.failed', { analysisId: id, stage: job.stage, code });
      return { outcome: 'FAILED', code };
    } catch (r) {
      // could not record (e.g. the claim expired meanwhile): the minute sweep settles it from the dispatch record
      logger.event('stage.unrecorded', { analysisId: id, stage: job.stage, code, dbCode: r instanceof DbError ? r.code : null });
      return { outcome: r instanceof DbError && r.code === 'FENCED' ? 'FENCED' : 'UNRECORDED', code };
    }
  }

  async function readTerms(reviewerOnly: boolean): Promise<ReservationTerms> {
    let terms: ReservationTerms;
    try {
      terms = await db.reservationTerms(id);
    } catch (e) {
      logger.event('spend.terms_unavailable', { analysisId: id, dbCode: e instanceof DbError ? e.code : null });
      throw new PipelineFailure('SPEND_TERMS_UNAVAILABLE');
    }
    const r = { reservedUsd: terms?.reservedUsd, analyst: { model: terms?.analyst?.model, maxOutputTokens: terms?.analyst?.maxOutputTokens },
      reviewer: { model: terms?.reviewer?.model, maxOutputTokens: terms?.reviewer?.maxOutputTokens } } as Parameters<typeof termsProblem>[2];
    const problem = termsProblem(terms, id, r, config, reviewerOnly);
    if (problem) {
      logger.event('spend.terms_mismatch', { analysisId: id, check: problem });
      throw new PipelineFailure('SPEND_TERMS_MISMATCH');
    }
    return terms;
  }

  async function finish(code: string, p: Partial<Omit<CompletionParams, 'analysisId'>> & { status: CompletionParams['status'] }) {
    const inputTokens = analystUsage.inputTokens + usage.inputTokens;
    const outputTokens = analystUsage.outputTokens + usage.outputTokens;
    return db.finish(id, job.fence, code, {
      model, promptVersion: PROMPT_VERSION, output: null, classification: null, proposedMessage: null, detectedRestrictions: detected,
      inputTokens, outputTokens, estimatedCostUsd: Math.round((analystUsage.costUsd + usage.costUsd) * 10000) / 10000, error: null, ...p,
    });
  }
}
