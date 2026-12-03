// Stage 2A-5d-4b — the pipeline's database and storage adapters over Supabase's
// HTTP APIs (PostgREST, Storage, Auth), using plain fetch (no SDK dependency).
//
//   founderRest(jwt)  every call carries the FOUNDER's own JWT: PostgREST runs it as
//                     `authenticated` with that user's claims, so RLS and function
//                     grants decide. Used for reads, the lock, Storage downloads.
//   serviceRest(key)  the service credential, used only for the service-role RPCs:
//                     internal_reserve_ai_spend, internal_ai_reservation_terms
//                     (Stage 2A-6a, read-only), internal_ai_dispatch,
//                     internal_ai_report_usage and internal_complete_analysis.
//
// Ids are validated before they reach a URL; every request has a timeout; a
// response body is never logged, and errors become DbError codes only.

import {
  DbError, type AnalysisRecord, type ApprovedCall, type CompletionParams, type FounderDb, type MessageRow, type Role, type ScreenshotFile,
  type ReservationTerms, type ServiceDb, type SpendReservation, type StageCheckpoint, type StageDb, type TermsCall,
} from '../analysis-pipeline/index.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STORAGE_BUCKET = 'case-screenshots';
const MAX_JSON_BYTES = 2_000_000;

export interface RestOptions {
  supabaseUrl: string;
  publishableKey: string;
  fetch: typeof fetch;
  timeoutMs: number;
  /** Largest screenshot downloaded; larger files are refused while streaming. */
  maxFileBytes: number;
}

function uuid(v: string): string {
  if (!UUID.test(v)) throw new DbError('INVALID_ID');
  return v;
}

/** Maps a PostgREST error body ("CODE: detail" messages from private.fail) to a DbError code. */
async function failure(res: Response): Promise<DbError> {
  let message = '';
  try {
    const body = (await res.json()) as { message?: unknown };
    message = typeof body?.message === 'string' ? body.message : '';
  } catch {
    // not JSON
  }
  const m = /^([A-Z][A-Z_]{1,40}):/.exec(message);
  if (m) return new DbError(m[1]);
  if (res.status === 401 || res.status === 403 || /permission denied/i.test(message)) return new DbError('PERMISSION_DENIED');
  return new DbError(`HTTP_${res.status}`);
}

async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > max) { await res.body?.cancel(); return null; }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

async function json(res: Response): Promise<unknown> {
  const bytes = await readCapped(res, MAX_JSON_BYTES);
  if (!bytes) throw new DbError('RESPONSE_TOO_LARGE');
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new DbError('RESPONSE_INVALID');
  }
}

function client(o: RestOptions, headers: Record<string, string>) {
  const base = o.supabaseUrl;
  const send = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> => {
    try {
      return await o.fetch(`${base}${path}`, {
        method,
        headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(o.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new DbError('NETWORK_ERROR');
    }
  };
  return {
    async select(table: string, query: string): Promise<Record<string, unknown>[]> {
      const res = await send('GET', `/rest/v1/${table}?${query}`);
      if (!res.ok) throw await failure(res);
      const rows = await json(res);
      if (!Array.isArray(rows)) throw new DbError('RESPONSE_INVALID');
      return rows as Record<string, unknown>[];
    },
    async rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
      const res = await send('POST', `/rest/v1/rpc/${fn}`, args);
      if (!res.ok) throw await failure(res);
      if (res.status === 204) return null;
      const text = new TextDecoder().decode((await readCapped(res, MAX_JSON_BYTES)) ?? new Uint8Array());
      if (text === '') return null;
      try { return JSON.parse(text); } catch { throw new DbError('RESPONSE_INVALID'); }
    },
    async download(path: string, max: number): Promise<Uint8Array | null> {
      const res = await send('GET', `/storage/v1/object/authenticated/${STORAGE_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`);
      if (!res.ok) { await res.body?.cancel(); return null; }
      return readCapped(res, max);
    },
  };
}

/** Stage 3A: raw clients for the screenshot functions (same transport, error mapping and size caps). */
export function serviceHeaders(serviceKey: string): Record<string, string> {
  return serviceKey.startsWith('sb_secret_') ? { apikey: serviceKey } : { apikey: serviceKey, authorization: `Bearer ${serviceKey}` };
}
export function serviceClient(o: RestOptions, serviceKey: string) {
  const c = client(o, serviceHeaders(serviceKey));
  return {
    ...c,
    /** A signed URL for one object of the private screenshot bucket, with a fixed expiry (service role only). */
    async signedUrl(path: string, expiresInSeconds: number): Promise<string | null> {
      const enc = path.split('/').map(encodeURIComponent).join('/');
      let res: Response;
      try {
        res = await o.fetch(`${o.supabaseUrl}/storage/v1/object/sign/${STORAGE_BUCKET}/${enc}`, {
          method: 'POST', headers: { ...serviceHeaders(serviceKey), 'content-type': 'application/json' },
          body: JSON.stringify({ expiresIn: expiresInSeconds }), signal: AbortSignal.timeout(o.timeoutMs), redirect: 'error',
        });
      } catch {
        throw new DbError('NETWORK_ERROR');
      }
      if (!res.ok) { await res.body?.cancel(); return null; }
      const body = (await json(res)) as { signedURL?: unknown; signedUrl?: unknown };
      const u = typeof body?.signedURL === 'string' ? body.signedURL : typeof body?.signedUrl === 'string' ? body.signedUrl : null;
      return u ? (u.startsWith('http') ? u : `${o.supabaseUrl}/storage/v1${u}`) : null;
    },
  };
}
export function userClient(o: RestOptions, jwt: string) {
  return client(o, { apikey: o.publishableKey, authorization: `Bearer ${jwt}` });
}

/**
 * The evidence reads of an analysis (Stage 3C: shared by the founder-scoped adapter and the worker's service-role adapter).
 * Every read is keyed by the analysis's own case; screenshot paths must be that case's.
 */
function evidenceReads(c: ReturnType<typeof client>, o: RestOptions) {
  return {
    async activeRestrictionCount(caseId: string) {
      const rows = await c.select('contact_restrictions', `select=id&case_id=eq.${uuid(caseId)}&status=eq.ACTIVE&limit=1`);
      return rows.length;
    },
    async getAnalysis(analysisId: string): Promise<AnalysisRecord | null> {
      const rows = await c.select('analyses', `select=id,case_id,business_id,status,evidence_version,evidence_manifest,error&id=eq.${uuid(analysisId)}`);
      const r = rows[0];
      if (!r) return null;
      // Stage 3D: the business's time zone (dates in the prompt and the follow-up are local to it); a failed read fails the run
      const b = await c.select('businesses', `select=time_zone&id=eq.${uuid(String(r.business_id))}`);
      const tz = b[0]?.time_zone;
      return {
        id: String(r.id), caseId: String(r.case_id), status: r.status as AnalysisRecord['status'],
        evidenceVersion: Number(r.evidence_version), evidenceManifest: r.evidence_manifest, error: typeof r.error === 'string' ? r.error : null,
        ...(typeof tz === 'string' && tz ? { timeZone: tz } : {}),
      };
    },
    async getMessages(caseId: string, ids: string[]): Promise<MessageRow[]> {
      if (ids.length === 0) return [];
      const rows = await c.select('case_messages', `select=id,kind,body&case_id=eq.${uuid(caseId)}&id=in.(${ids.map(uuid).join(',')})`);
      return rows.map((r) => ({ id: String(r.id), kind: String(r.kind), body: typeof r.body === 'string' ? r.body : '' }));
    },
    async getScreenshotFile(caseId: string, screenshotId: string): Promise<ScreenshotFile | null> {
      const rows = await c.select('case_screenshots',
        `select=position,mime_type,storage_path&case_id=eq.${uuid(caseId)}&id=eq.${uuid(screenshotId)}&file_deleted_at=is.null`);
      const r = rows[0];
      if (!r) return null;
      const path = String(r.storage_path);
      const m = /^([0-9a-f-]{36})\/([0-9a-f-]{36})\/([1-9]|10)-[0-9a-f]{64}\.(png|jpg)$/.exec(path);
      if (!m || m[2] !== caseId || Number(m[3]) !== Number(r.position)) return null;
      const bytes = await c.download(path, o.maxFileBytes);
      return bytes ? { position: Number(r.position), mimeType: String(r.mime_type), bytes } : null;
    },
  };
}

/** The founder-scoped adapter: every request runs as the founder (RLS applies). */
export function founderRest(o: RestOptions, jwt: string): FounderDb {
  const c = client(o, { apikey: o.publishableKey, authorization: `Bearer ${jwt}` });
  const reads = evidenceReads(c, o);
  return {
    ...reads,
    async startAnalysis(caseId) {
      const id = await c.rpc('founder_start_analysis', { p_case_id: uuid(caseId) });
      if (typeof id !== 'string' || !UUID.test(id)) throw new DbError('RESPONSE_INVALID');
      return id;
    },
    async abandonAnalysis(analysisId) {
      await c.rpc('founder_abandon_analysis', { p_analysis_id: uuid(analysisId) });
    },
  };
}

/** {model, max_output_tokens} from the database, or RESPONSE_INVALID. */
function approvedCall(v: unknown): ApprovedCall {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  if (!o || typeof o.model !== 'string' || !Number.isSafeInteger(o.max_output_tokens)) throw new DbError('RESPONSE_INVALID');
  return { model: o.model, maxOutputTokens: o.max_output_tokens as number };
}

/** One call's terms from internal_ai_reservation_terms, or RESPONSE_INVALID. Numbers stay numbers (no coercion). */
function termsCall(v: unknown): TermsCall {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  if (!o || typeof o.model !== 'string' || !Number.isSafeInteger(o.max_output_tokens) || !Number.isSafeInteger(o.input_bound)
      || !num(o.input_usd_per_mtok) || !num(o.output_usd_per_mtok)) throw new DbError('RESPONSE_INVALID');
  return {
    model: o.model, maxOutputTokens: o.max_output_tokens as number, inputBound: o.input_bound as number,
    inputUsdPerMTok: o.input_usd_per_mtok as number, outputUsdPerMTok: o.output_usd_per_mtok as number,
  };
}

function role(r: Role): Role {
  if (r !== 'ANALYST' && r !== 'REVIEWER') throw new DbError('INVALID_ROLE');
  return r;
}

/** The service adapter: the spending calls and internal_complete_analysis (Stage 3C: and queueing a staged analysis). */
export function serviceRest(o: RestOptions, serviceKey: string): ServiceDb & { enqueueJob(analysisId: string): Promise<void> } {
  // New secret keys are not JWTs: they go on `apikey` only. A legacy service_role JWT also goes on Authorization.
  const c = client(o, serviceHeaders(serviceKey));
  return {
    async reserveSpend(analysisId, analystModel, reviewerModel): Promise<SpendReservation> {
      const r = await c.rpc('internal_reserve_ai_spend', { p_analysis_id: uuid(analysisId), p_analyst_model: analystModel, p_reviewer_model: reviewerModel });
      const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : null;
      const usd = Number(o?.reserved_usd);
      if (!o || !Number.isFinite(usd)) throw new DbError('RESPONSE_INVALID');
      return { reservedUsd: usd, analyst: approvedCall(o.analyst), reviewer: approvedCall(o.reviewer) };
    },
    async reservationTerms(analysisId): Promise<ReservationTerms> {
      const r = await c.rpc('internal_ai_reservation_terms', { p_analysis_id: uuid(analysisId) });
      const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : null;
      if (!o || typeof o.analysis_id !== 'string' || typeof o.status !== 'string' || typeof o.reserved_usd !== 'number') throw new DbError('RESPONSE_INVALID');
      return { analysisId: o.analysis_id, status: o.status, reservedUsd: o.reserved_usd, analyst: termsCall(o.analyst), reviewer: termsCall(o.reviewer) };
    },
    async recordDispatch(analysisId, r): Promise<ApprovedCall> {
      return approvedCall(await c.rpc('internal_ai_dispatch', { p_analysis_id: uuid(analysisId), p_role: role(r) }));
    },
    async reportUsage(analysisId, r, inputTokens, outputTokens) {
      await c.rpc('internal_ai_report_usage', { p_analysis_id: uuid(analysisId), p_role: role(r), p_input_tokens: inputTokens, p_output_tokens: outputTokens });
    },
    async evidenceCurrent(analysisId) {
      const r = (await c.rpc('internal_analysis_evidence_current', { p_analysis_id: uuid(analysisId) })) as { current?: unknown; reason?: unknown } | null;
      return { current: r?.current === true, reason: typeof r?.reason === 'string' ? r.reason : null };
    },
    async enqueueJob(analysisId: string) {
      await c.rpc('internal_job_enqueue', { p_analysis_id: uuid(analysisId) });
    },
    async completeAnalysis(p: CompletionParams) {
      await c.rpc('internal_complete_analysis', {
        p_analysis_id: uuid(p.analysisId), p_status: p.status, p_model: p.model, p_prompt_version: p.promptVersion,
        p_output: p.output, p_ai_classification: p.classification, p_ai_proposed_message: p.proposedMessage,
        p_detected_restrictions: p.detectedRestrictions, p_input_tokens: p.inputTokens, p_output_tokens: p.outputTokens,
        p_estimated_cost_usd: p.estimatedCostUsd, p_error: p.error,
      });
    },
  };
}

/**
 * Stage 3C — the analysis worker's adapter for ONE claimed stage (service role). Evidence is read with the same reads as
 * the founder adapter, keyed by the claimed analysis's own case; every write is fenced by the claim.
 */
export function stageRest(o: RestOptions, serviceKey: string): StageDb {
  const c = client(o, serviceHeaders(serviceKey));
  const svc = serviceRest(o, serviceKey);
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  return {
    ...evidenceReads(c, o),
    evidenceCurrent: (id) => svc.evidenceCurrent!(id),
    reservationTerms: (id) => svc.reservationTerms(id),
    reportUsage: (id, r, i, out) => svc.reportUsage(id, r, i, out),
    async dispatch(analysisId, fence, r) {
      return approvedCall(await c.rpc('internal_job_dispatch', { p_analysis_id: uuid(analysisId), p_fence: fence, p_role: role(r) }));
    },
    async checkpoint(analysisId, fence, output, referenceTime, promptVersion, model) {
      await c.rpc('internal_job_checkpoint', { p_analysis_id: uuid(analysisId), p_fence: fence, p_output: output, p_reference_time: referenceTime,
        p_prompt_version: promptVersion, p_model: model });
    },
    async readCheckpoint(analysisId, fence): Promise<StageCheckpoint | null> {
      const r = obj(await c.rpc('internal_job_checkpoint_read', { p_analysis_id: uuid(analysisId), p_fence: fence }));
      if (!r) return null;
      if (typeof r.analysis_id !== 'string' || typeof r.reference_time !== 'string' || typeof r.prompt_version !== 'string' || typeof r.model !== 'string'
          || !Number.isSafeInteger(r.input_tokens) || !Number.isSafeInteger(r.output_tokens)) throw new DbError('RESPONSE_INVALID');
      return { analysisId: r.analysis_id, output: r.output, referenceTime: r.reference_time, promptVersion: r.prompt_version, model: r.model,
        inputTokens: r.input_tokens as number, outputTokens: r.output_tokens as number, reused: r.reused === true };
    },
    async finish(analysisId, fence, code, p) {
      const r = obj(await c.rpc('internal_job_finish', {
        p_analysis_id: uuid(analysisId), p_fence: fence, p_code: code, p_status: p.status, p_model: p.model, p_prompt_version: p.promptVersion,
        p_output: p.output, p_ai_classification: p.classification, p_ai_proposed_message: p.proposedMessage,
        p_detected_restrictions: p.detectedRestrictions, p_input_tokens: p.inputTokens, p_output_tokens: p.outputTokens,
        p_estimated_cost_usd: p.estimatedCostUsd, p_error: p.error,
      }));
      if (!r || typeof r.status !== 'string') throw new DbError('RESPONSE_INVALID');
      return { status: r.status, jobState: String(r.job_state ?? ''), code: String(r.code ?? '') };
    },
  };
}
