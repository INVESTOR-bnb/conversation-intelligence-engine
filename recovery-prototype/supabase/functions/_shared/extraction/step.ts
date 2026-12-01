// Stage 3A — one extraction step: AT MOST ONE screenshot per call. First, once per job: the token estimate of EVERY
// screenshot is measured (free, scheduled requests) and the job budget gate checks their aggregate worst case against
// what is left of the approved budget — no paid request is sent before it passes, and the job stops if it does not.
// Then per screenshot (each step persisted before the next):
//   provider lease → atomic claim → server-side file checks → scheduled token estimate → reservation from the estimate
//   → scheduled paid request (once, never retried) → answer + usage + settlement in one transaction → release lease.
// When every image is finished, the deterministic merge builds draft transcript v1 for the business to review.
// The browser only nudges; all state is in the database, so closing it loses nothing and cannot duplicate a request.
import { awaitProviderSlot, type CapacityDb } from '../edge/providerCapacity.ts';
import { checkImage, envelopeProblem } from './imageCheck.ts';
import { buildDraftTranscript, type ImageInput, type OwnerRole } from './merge.ts';
import { unwrapExtraction, validateExtraction, type Extraction } from './prompt.ts';
import { toBase64, visionMessages, type VisionClient } from './kimiVision.ts';

export interface Claim {
  image_id: string; position: number; attempt: number; sha256: string; storage_path: string; mime_type: string; file_deleted: boolean;
  case_id: string; business_id: string; owner_role: OwnerRole;
}
export interface ExtractionDb {
  claim(jobId: string, invocation: string): Promise<Record<string, unknown>>;
  reserve(imageId: string, invocation: string, estimate: number | null): Promise<Record<string, unknown>>;
  record(p: { imageId: string; invocation: string; ok: boolean; sent: boolean; rawAnswer: string | null; inputTokens: number | null;
    outputTokens: number | null; latencyMs: number | null; requestId: string | null; errorCode: string | null }): Promise<Record<string, unknown>>;
  /** Marks the paid request dispatched, immediately BEFORE sending it (once per attempt). */
  markDispatched(imageId: string, invocation: string): Promise<Record<string, unknown>>;
  /** Gives the claim back (PENDING, same attempt, nothing held) when NO paid request was dispatched. */
  release(imageId: string, invocation: string, reason: string): Promise<Record<string, unknown>>;
  results(jobId: string): Promise<Record<string, unknown>>;
  /** Job budget gate: images still to measure, one measured estimate, the aggregate check. */
  estimateTargets(jobId: string): Promise<Record<string, unknown>>;
  recordEstimate(imageId: string, estimate: number): Promise<Record<string, unknown>>;
  checkBudget(jobId: string): Promise<Record<string, unknown>>;
  saveTranscript(jobId: string, transcript: unknown): Promise<Record<string, unknown>>;
}
export interface StepDeps {
  db: ExtractionDb;
  capacity: CapacityDb;
  vision: VisionClient;
  download(path: string, maxBytes: number): Promise<Uint8Array | null>;
  invocation: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Bounded execution: the whole step must finish within this many ms of its start (below the host's wall clock). */
  deadlineMs?: number;
  log: (event: string, fields?: Record<string, string | number | boolean | null>) => void;
}
export type StepResult =
  | { state: 'BUSY'; retryAfterMs: number; code: string }
  | { state: 'DEFERRED'; position: number; code: string }
  | { state: 'REFUSED'; code: string }
  | { state: 'PROCESSED'; position: number; ok: boolean; code: string | null }
  | { state: 'COMPLETE'; draftVersion: number | null; status: string }
  | { state: 'STOPPED'; status: string; code?: string }
  | { state: 'ESTIMATING'; measured: number; remaining: number };

const MAX_BYTES = 5 * 1024 * 1024;
/** Default bounded execution per step, below the hosted function wall clock (150 s on the smallest plan). */
export const STEP_DEADLINE_MS = 120_000;
/** Time that must remain when the paid request is dispatched: its full timeout plus recording. */
export const GENERATE_BUDGET_MS = 60_000;
export const RECORD_MARGIN_MS = 10_000;
export const ESTIMATE_BUDGET_MS = 15_000;

export async function runExtractionStep(jobId: string, d: StepDeps): Promise<StepResult> {
  const now = d.now ?? (() => Date.now());
  const started = now();
  const deadline = d.deadlineMs ?? STEP_DEADLINE_MS;
  const left = () => deadline - (now() - started);
  const holder = `extraction:${d.invocation}`;
  if (left() < ESTIMATE_BUDGET_MS + GENERATE_BUDGET_MS + RECORD_MARGIN_MS) return { state: 'BUSY', retryAfterMs: 1000, code: 'DEADLINE_TOO_SHORT' };
  const lease = await d.capacity.acquire('EXTRACTION', holder, 120);
  if (!lease.granted) return { state: 'BUSY', retryAfterMs: lease.retryAfterMs ?? 30_000, code: lease.code ?? 'PROVIDER_BUSY' };
  try {
    // ---- job budget gate (once per job, before ANY paid request): measure every estimate, then the aggregate check
    const t = await d.db.estimateTargets(jobId);
    if (typeof t.refused === 'string') return { state: 'REFUSED', code: t.refused };
    if (t.checked === false && t.status === 'ACTIVE') {
      const targets = (Array.isArray(t.images) ? t.images : []) as (Claim & { image_id: string })[];
      let measured = 0;
      for (const img of targets) {
        if (left() < ESTIMATE_BUDGET_MS + RECORD_MARGIN_MS) return { state: 'ESTIMATING', measured, remaining: targets.length - measured };
        let estimate = 0; // 0 = this image will not be sent (its file check fails later and it costs nothing)
        const bytes = img.file_deleted || !img.storage_path.startsWith(`${img.business_id}/${img.case_id}/`) ? null : await d.download(img.storage_path, MAX_BYTES);
        const check = bytes ? await checkImage(bytes, img.sha256) : null;
        if (bytes && check?.ok && !envelopeProblem(check.width, check.height)) {
          try { await awaitProviderSlot(d.capacity, holder, 'ESTIMATE', left() - ESTIMATE_BUDGET_MS, d.sleep, d.now); } catch { return { state: 'BUSY', retryAfterMs: 15_000, code: 'PROVIDER_SLOT_UNAVAILABLE' }; }
          const e = await d.vision.estimate(visionMessages(check.mime, toBase64(bytes), img.position));
          if (e === null) return { state: 'BUSY', retryAfterMs: 30_000, code: 'ESTIMATE_UNAVAILABLE' };
          estimate = e;
        }
        await d.db.recordEstimate(img.image_id, estimate);
        measured++;
        d.log('extraction.estimate_measured', { position: img.position, estimate });
      }
      const g = await d.db.checkBudget(jobId);
      d.log('extraction.budget_gate', { ok: g.ok === true, code: typeof g.code === 'string' ? g.code : null,
        worstCaseUsd: Number(g.worst_case_usd ?? 0), availableUsd: Number(g.available_usd ?? 0) });
      if (g.ok !== true) return { state: 'STOPPED', status: 'STOPPED', code: String(g.code ?? 'JOB_BUDGET_INSUFFICIENT') };
      if (left() < ESTIMATE_BUDGET_MS + GENERATE_BUDGET_MS + RECORD_MARGIN_MS) return { state: 'ESTIMATING', measured, remaining: 0 };
    }

    const c = await d.db.claim(jobId, d.invocation);
    if (c.busy) return { state: 'BUSY', retryAfterMs: 15_000, code: 'IMAGE_IN_PROGRESS' };
    if (typeof c.refused === 'string') return { state: 'REFUSED', code: c.refused };
    if (c.done) return finishJob(jobId, String(c.status ?? ''), d);
    const claim = c as unknown as Claim;
    const fail = async (code: string, sent = false, extra: Partial<{ inputTokens: number | null; outputTokens: number | null; latencyMs: number | null; requestId: string | null }> = {}) => {
      await d.db.record({ imageId: claim.image_id, invocation: d.invocation, ok: false, sent, rawAnswer: null, inputTokens: extra.inputTokens ?? null,
        outputTokens: extra.outputTokens ?? null, latencyMs: extra.latencyMs ?? null, requestId: extra.requestId ?? null, errorCode: code });
      d.log('extraction.image_failed', { position: claim.position, code, sent });
      return { state: 'PROCESSED' as const, position: claim.position, ok: false, code };
    };

    // ---- server-side file checks (nothing is sent to the provider if any fails)
    if (claim.file_deleted) return fail('FILE_DELETED');
    if (!claim.storage_path.startsWith(`${claim.business_id}/${claim.case_id}/`)) return fail('PATH_MISMATCH');
    const bytes = await d.download(claim.storage_path, MAX_BYTES);
    if (!bytes) return fail('FILE_UNAVAILABLE');
    const check = await checkImage(bytes, claim.sha256);
    if (!check.ok) return fail(check.code);
    const env = envelopeProblem(check.width, check.height);
    if (env) return fail(env);

    // No paid request has been dispatched before this point: anything that stops us now gives the claim back
    // (PENDING, same attempt, nothing held) instead of failing the image — the paid retry is not used.
    const defer = async (code: string): Promise<StepResult> => {
      const rel = await d.db.release(claim.image_id, d.invocation, code);
      d.log('extraction.deferred', { position: claim.position, code, exhausted: rel.exhausted === true });
      return { state: 'DEFERRED', position: claim.position, code: rel.exhausted === true ? 'SCHEDULING_EXHAUSTED' : code };
    };

    // ---- token estimate (free, but a scheduled request start like any other), bounded by the deadline
    const messages = visionMessages(check.mime, toBase64(bytes), claim.position);
    const estimateWait = left() - (ESTIMATE_BUDGET_MS + GENERATE_BUDGET_MS + RECORD_MARGIN_MS);
    if (estimateWait < 0) return defer('DEADLINE_BEFORE_DISPATCH');
    // the estimate measured for the job budget gate is reused (same image, same messages); otherwise measure it now
    const pre = typeof (c as Record<string, unknown>).preflight_estimate === 'number' ? Number((c as Record<string, unknown>).preflight_estimate) : null;
    let estimate: number | null = pre && pre > 0 ? pre : null;
    if (estimate === null) {
      try { await awaitProviderSlot(d.capacity, holder, 'ESTIMATE', estimateWait, d.sleep, d.now); } catch { return defer('PROVIDER_SLOT_UNAVAILABLE'); }
      estimate = await d.vision.estimate(messages);
    }
    if (estimate === null) return defer('ESTIMATE_UNAVAILABLE');
    const res = await d.db.reserve(claim.image_id, d.invocation, estimate);
    if (res.reserved !== true) { d.log('extraction.not_reserved', { position: claim.position, code: String(res.code ?? '') }); return { state: 'PROCESSED', position: claim.position, ok: false, code: String(res.code ?? 'NOT_RESERVED') }; }

    // ---- the paid request: scheduled, dispatched only with its full timeout left, sent once, never retried
    const generateWait = left() - (GENERATE_BUDGET_MS + RECORD_MARGIN_MS);
    if (generateWait < 0) return defer('DEADLINE_BEFORE_DISPATCH');
    try { await awaitProviderSlot(d.capacity, holder, 'GENERATE', generateWait, d.sleep, d.now); } catch { return defer('PROVIDER_SLOT_UNAVAILABLE'); }
    if (left() < GENERATE_BUDGET_MS + RECORD_MARGIN_MS) return defer('DEADLINE_BEFORE_DISPATCH');
    try {
      await d.db.markDispatched(claim.image_id, d.invocation);
    } catch {
      // outcome unknown: never send; give it back if the database confirms nothing was dispatched, otherwise the
      // claim expires as INTERRUPTED with its worst case held (conservative)
      try { return await defer('DISPATCH_MARK_FAILED'); } catch { return { state: 'BUSY', retryAfterMs: 30_000, code: 'DISPATCH_STATE_UNKNOWN' }; }
    }
    const r = await d.vision.extract(messages, Number(res.max_output_tokens), Math.min(GENERATE_BUDGET_MS, left() - RECORD_MARGIN_MS));
    if (!r.ok) return fail(r.code, r.sent, r);
    let parsed: unknown = null;
    try { parsed = JSON.parse(unwrapExtraction(r.content)); } catch { parsed = null; }
    const problems = parsed === null ? ['not JSON'] : validateExtraction(parsed);
    if (r.finishReason !== 'stop' || problems.length) {
      return fail(r.finishReason === 'length' ? 'ANSWER_TRUNCATED' : 'ANSWER_INVALID', true, r);
    }
    const rec = await d.db.record({ imageId: claim.image_id, invocation: d.invocation, ok: true, sent: true, rawAnswer: r.content,
      inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: r.latencyMs, requestId: r.requestId, errorCode: null });
    d.log('extraction.image_done', { position: claim.position, inputTokens: r.inputTokens, outputTokens: r.outputTokens, overrun: rec.overrun === true });
    return { state: 'PROCESSED', position: claim.position, ok: true, code: rec.overrun === true ? 'OVERRUN_STOPPED' : null };
  } finally {
    try { await d.capacity.release(holder); } catch { d.log('extraction.release_failed'); }
  }
}

/** The stored readings of a job (internal_extraction_results) as merge inputs, in upload order. No provider call. */
export function inputsFromResults(r: Record<string, unknown>): ImageInput[] {
  const images = (Array.isArray(r.images) ? r.images : []) as { position: number; sha256: string; state: string; raw_answer: string | null }[];
  return images.map((im) => {
    let ex: Extraction | null = null;
    if (im.state === 'DONE' && im.raw_answer) {
      try { const x = JSON.parse(unwrapExtraction(im.raw_answer)); if (validateExtraction(x).length === 0) ex = x as Extraction; } catch { ex = null; }
    }
    return { position: im.position, sha256: im.sha256, owner_role: r.owner_role as OwnerRole, extraction: ex };
  });
}

/** When the job is COMPLETE: deterministic merge of the latest attempt per position → draft v1 (idempotent). */
async function finishJob(jobId: string, status: string, d: StepDeps): Promise<StepResult> {
  if (status === 'STOPPED') return { state: 'STOPPED', status };
  const inputs = inputsFromResults(await d.db.results(jobId));
  if (!inputs.length) return { state: 'COMPLETE', draftVersion: null, status };
  const saved = await d.db.saveTranscript(jobId, buildDraftTranscript(inputs));
  d.log('extraction.draft_saved', { replayed: saved.replayed === true });
  return { state: 'COMPLETE', draftVersion: typeof saved.version === 'number' ? saved.version : null, status };
}
