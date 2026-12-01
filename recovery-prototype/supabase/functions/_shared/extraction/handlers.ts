// Stage 3A — HTTP handlers of the two screenshot functions (Deno entry points in ../../extract-screenshots and
// ../../screenshot-view; also exercised by the Node tests). Same conventions as analyze-case: allowlisted origins,
// POST only, small exact JSON bodies, fixed response codes (never provider or database text), no secrets in logs.
import { authenticateFounder, bearerJwt } from '../edge/auth.ts';
import { DEFAULT_ALLOWED_ORIGINS, isLocalUrl, STAGING_URL } from '../edge/config.ts';
import { capacityDb } from '../edge/providerCapacity.ts';
import { serviceClient, userClient, UUID } from '../edge/supabaseRest.ts';
import { kimiVisionClient, KIMI_API_URL, type VisionClient } from './kimiVision.ts';
import { buildDraftTranscript } from './merge.ts';
import { inputsFromResults, runExtractionStep, type ExtractionDb, type StepResult } from './step.ts';

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const MAX_BODY = 512;
const KIMI_KEY = /^sk-[A-Za-z0-9_-]{20,300}$/;
export const VIEW_EXPIRY_SECONDS = 300;
/** Bounded execution per extraction step: 90–140 s (default 120 s), below the hosted function wall clock. */
export function stepDeadline(v: string | undefined): number {
  const n = Number(v ?? '');
  return Number.isFinite(n) && n > 0 ? Math.min(140_000, Math.max(90_000, Math.trunc(n))) : 120_000;
}

export interface FnConfig { supabaseUrl: string; publishableKey: string; serviceKey: string; allowedOrigins: string[]; kimiKey: string | null }
export type FnConfigResult = { ok: true; config: FnConfig } | { ok: false; code: string };

function defaultKey(json: string | undefined): string | null {
  if (!json) return null;
  try { const v = JSON.parse(json) as Record<string, unknown>; return typeof v?.default === 'string' && v.default ? v.default : null; } catch { return null; }
}

/** Staging or local only; extraction additionally needs ALLOW_PAID_PROVIDER=staging-only and a Kimi key. */
export function readFnConfig(env: (n: string) => string | undefined, needKimi: boolean): FnConfigResult {
  let url: URL;
  try { url = new URL(env('SUPABASE_URL') ?? ''); } catch { return { ok: false, code: 'CONFIG_INVALID' }; }
  const local = isLocalUrl(url);
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')
      || !(url.protocol === 'https:' || (url.protocol === 'http:' && local))) return { ok: false, code: 'CONFIG_INVALID' };
  if (!(url.origin === STAGING_URL || local)) return { ok: false, code: 'PROJECT_NOT_ALLOWED' };
  const publishableKey = defaultKey(env('SUPABASE_PUBLISHABLE_KEYS')) ?? env('SUPABASE_ANON_KEY') ?? '';
  const serviceKey = defaultKey(env('SUPABASE_SECRET_KEYS')) ?? env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!/^(sb_publishable_[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_.-]{20,})$/.test(publishableKey)
      || !/^(sb_secret_[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_.-]{20,})$/.test(serviceKey) || publishableKey === serviceKey) return { ok: false, code: 'CONFIG_INVALID' };
  let kimiKey: string | null = null;
  if (needKimi) {
    if (env('ALLOW_PAID_PROVIDER') !== 'staging-only') return { ok: false, code: 'PAID_PROVIDER_NOT_ALLOWED' };
    kimiKey = env('KIMI_API_KEY') ?? '';
    if (!KIMI_KEY.test(kimiKey) || kimiKey.startsWith('sk-ant-')) return { ok: false, code: 'PROVIDER_KEY_INVALID' };
  }
  const origins = (env('ANALYZE_ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const allowedOrigins = origins.length ? origins : DEFAULT_ALLOWED_ORIGINS;
  if (allowedOrigins.some((o) => { try { return new URL(o).origin !== o; } catch { return true; } })) return { ok: false, code: 'CONFIG_INVALID' };
  return { ok: true, config: { supabaseUrl: url.origin, publishableKey, serviceKey, allowedOrigins, kimiKey } };
}

export interface FnDeps {
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  log: (line: string) => void;
  /** Supabase Edge Runtime background task: the step continues even if the browser goes away. */
  waitUntil?: (p: Promise<unknown>) => void;
  /** Tests: Kimi base URL, virtual sleep/clock, deterministic invocation ids. */
  kimiBaseUrl?: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  invocationId?: () => string;
  vision?: VisionClient;
}

function cors(origin: string | null, allowed: string[]): Record<string, string> {
  if (!origin || !allowed.includes(origin)) return {};
  return { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info', 'access-control-max-age': '600', vary: 'Origin' };
}
function respond(status: number, body: Record<string, unknown>, h: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...h } });
}
const code = (c: unknown) => (typeof c === 'string' && CODE.test(c) ? c : 'INTERNAL_ERROR');

/** Common request gate: origin, method, config, content type, exact body {"<key>": "<uuid>"}. */
async function gate(req: Request, deps: FnDeps, needKimi: boolean, key: string):
  Promise<{ ok: true; config: FnConfig; id: string; h: Record<string, string> } | { ok: false; res: Response }> {
  const g = await gateBody(req, deps, needKimi, (o) => (Object.keys(o).length === 1 && typeof o[key] === 'string' && UUID.test(String(o[key]).toLowerCase()) ? String(o[key]).toLowerCase() : null));
  return g.ok ? { ok: true, config: g.config, id: g.value, h: g.h } : g;
}

/** The same gate with a body validator (returns the validated value, or null for INVALID_REQUEST). */
async function gateBody<T>(req: Request, deps: FnDeps, needKimi: boolean, validate: (o: Record<string, unknown>) => T | null):
  Promise<{ ok: true; config: FnConfig; value: T; h: Record<string, string> } | { ok: false; res: Response }> {
  const origin = req.headers.get('origin');
  const cfg = readFnConfig(deps.env, needKimi);
  const h = cors(origin, cfg.ok ? cfg.config.allowedOrigins : []);
  if (req.method === 'OPTIONS') return { ok: false, res: origin && h['access-control-allow-origin'] ? new Response(null, { status: 204, headers: h }) : respond(403, { code: 'ORIGIN_NOT_ALLOWED' }, {}) };
  if (origin !== null && !h['access-control-allow-origin']) return { ok: false, res: respond(403, { code: 'ORIGIN_NOT_ALLOWED' }, {}) };
  if (req.method !== 'POST') return { ok: false, res: respond(405, { code: 'METHOD_NOT_ALLOWED' }, h) };
  if (!cfg.ok) return { ok: false, res: respond(503, { code: cfg.code }, h) };
  if ((req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') return { ok: false, res: respond(415, { code: 'UNSUPPORTED_MEDIA_TYPE' }, h) };
  let text = '';
  try { text = await req.text(); } catch { return { ok: false, res: respond(400, { code: 'INVALID_REQUEST' }, h) }; }
  if (text.length > MAX_BODY) return { ok: false, res: respond(413, { code: 'BODY_TOO_LARGE' }, h) };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { ok: false, res: respond(400, { code: 'INVALID_JSON' }, h) }; }
  const o = v as Record<string, unknown>;
  const value = o && typeof o === 'object' && !Array.isArray(o) ? validate(o) : null;
  if (value === null) return { ok: false, res: respond(400, { code: 'INVALID_REQUEST' }, h) };
  return { ok: true, config: cfg.config, value, h };
}

/** POST {"job_id"} — founder only. Processes at most ONE screenshot of the job (or builds the draft when done). */
export function createExtractScreenshotsHandler(deps: FnDeps): (req: Request) => Promise<Response> {
  const log = (event: string, f: Record<string, string | number | boolean | null> = {}) => { try { deps.log(JSON.stringify({ fn: 'extract-screenshots', event, ...f })); } catch { /* never breaks */ } };
  return async (req) => {
    let h: Record<string, string> = {};
    try {
      const g = await gate(req, deps, true, 'job_id');
      if (!g.ok) return g.res;
      h = g.h;
      const c = g.config;
      const rest = { supabaseUrl: c.supabaseUrl, publishableKey: c.publishableKey, fetch: deps.fetch, timeoutMs: 15000, maxFileBytes: 5_242_880 };
      const auth = await authenticateFounder(req, { ...rest, timeoutMs: 10000 });
      if (!auth.ok) { log('auth.refused', { code: auth.code }); return respond(auth.status, { code: auth.code }, h); }
      const svc = serviceClient(rest, c.serviceKey);
      const founder = userClient(rest, auth.jwt);
      const asObj = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
      const db: ExtractionDb = {
        claim: async (job, inv) => asObj(await svc.rpc('internal_claim_extraction_image', { p_job_id: job, p_invocation: inv })),
        reserve: async (img, inv, est) => asObj(await svc.rpc('internal_reserve_extraction_image', { p_image_id: img, p_invocation: inv, p_estimate_tokens: est })),
        record: async (p) => asObj(await svc.rpc('internal_record_extraction_image', { p_image_id: p.imageId, p_invocation: p.invocation, p_ok: p.ok, p_sent: p.sent,
          p_raw_answer: p.rawAnswer, p_input_tokens: p.inputTokens, p_output_tokens: p.outputTokens, p_latency_ms: p.latencyMs, p_request_id: p.requestId, p_error_code: p.errorCode })),
        markDispatched: async (img, inv) => asObj(await svc.rpc('internal_mark_extraction_dispatched', { p_image_id: img, p_invocation: inv })),
        release: async (img, inv, reason) => asObj(await svc.rpc('internal_release_extraction_image', { p_image_id: img, p_invocation: inv, p_reason: reason })),
        results: async (job) => asObj(await svc.rpc('internal_extraction_results', { p_job_id: job })),
        saveTranscript: async (job, t) => asObj(await svc.rpc('internal_save_extraction_transcript', { p_job_id: job, p_transcript: t })),
        estimateTargets: async (job) => asObj(await svc.rpc('internal_job_estimate_targets', { p_job_id: job })),
        recordEstimate: async (img, est) => asObj(await svc.rpc('internal_record_preflight_estimate', { p_image_id: img, p_estimate: est })),
        checkBudget: async (job) => asObj(await svc.rpc('internal_check_job_budget', { p_job_id: job })),
      };
      const invocation = `inv-${deps.invocationId ? deps.invocationId() : crypto.randomUUID()}`;
      const step = runExtractionStep(g.id, {
        db, capacity: capacityDb((fn, args) => svc.rpc(fn, args)),
        vision: deps.vision ?? kimiVisionClient(c.kimiKey!, deps.fetch, deps.kimiBaseUrl ?? KIMI_API_URL, deps.now),
        download: (path, max) => founder.download(path, max), invocation, sleep: deps.sleep, now: deps.now, log,
        deadlineMs: stepDeadline(deps.env('EXTRACTION_DEADLINE_MS')),
      });
      if (deps.waitUntil) {
        // the step (and its database writes) completes even if the browser closes; the screen polls the job state
        deps.waitUntil(step.catch(() => log('step.error', { code: 'INTERNAL_ERROR' })));
        return respond(202, { state: 'STARTED' }, h);
      }
      const r: StepResult = await step;
      log('step.done', { state: r.state });
      return respond(200, { ...r, code: 'code' in r ? (r.code === null ? null : code(r.code)) : undefined }, h);
    } catch {
      log('request.error', { code: 'INTERNAL_ERROR' });
      return respond(500, { code: 'INTERNAL_ERROR' }, h);
    }
  };
}

/** POST {"case_id"} — a member of the case's business (or the founder). Returns 5-minute signed URLs. */
export function createScreenshotViewHandler(deps: FnDeps): (req: Request) => Promise<Response> {
  const log = (event: string, f: Record<string, string | number | boolean | null> = {}) => { try { deps.log(JSON.stringify({ fn: 'screenshot-view', event, ...f })); } catch { /* never breaks */ } };
  return async (req) => {
    let h: Record<string, string> = {};
    try {
      const g = await gate(req, deps, false, 'case_id');
      if (!g.ok) return g.res;
      h = g.h;
      const c = g.config;
      const jwt = bearerJwt(req.headers.get('authorization'));
      if (!jwt) return respond(401, { code: 'UNAUTHENTICATED' }, h);
      const rest = { supabaseUrl: c.supabaseUrl, publishableKey: c.publishableKey, fetch: deps.fetch, timeoutMs: 15000, maxFileBytes: 5_242_880 };
      let grant: Record<string, unknown>;
      try {
        // authorisation, rate limit and audit happen in the database under the caller's own identity
        grant = (await userClient(rest, jwt).rpc('client_authorize_screenshot_view', { p_case_id: g.id })) as Record<string, unknown>;
      } catch (e) {
        const k = code((e as { code?: unknown })?.code);
        const status = k === 'NOT_FOUND' ? 404 : k === 'RATE_LIMITED' ? 429 : k === 'PERMISSION_DENIED' || k === 'FORBIDDEN' ? 403 : k === 'INVALID_STATE' || k === 'VALIDATION' ? 409 : 503;
        log('view.refused', { code: k });
        return respond(status, { code: k }, h);
      }
      const shots = Array.isArray(grant?.screenshots) ? grant.screenshots as { position: number; storage_path: string }[] : [];
      const svc = serviceClient(rest, c.serviceKey);
      const out: { position: number; url: string }[] = [];
      for (const s of shots) {
        if (typeof s?.storage_path !== 'string' || !s.storage_path.includes(`/${g.id}/`)) continue; // only this case's folder
        const url = await svc.signedUrl(s.storage_path, VIEW_EXPIRY_SECONDS);
        if (url) out.push({ position: s.position, url });
      }
      log('view.granted', { images: out.length });
      return respond(200, { expires_in_seconds: VIEW_EXPIRY_SECONDS, screenshots: out }, h);
    } catch {
      log('request.error', { code: 'INTERNAL_ERROR' });
      return respond(500, { code: 'INTERNAL_ERROR' }, h);
    }
  };
}

/**
 * POST {"case_id", "order", "based_on_version"} — the business. Rebuilds the draft transcript in the screenshot order the
 * business chose, from the readings ALREADY stored for the case (internal_extraction_results). No provider is called
 * (this function has no provider key). Authorisation, staleness and the order check run in the database as the caller
 * (client_request_transcript_reorder); the rebuilt draft is saved by the service (internal_save_reordered_transcript),
 * which re-checks the order and records the provenance (upload order, previous order, new order, who) in the audit trail.
 */
export function createRebuildTranscriptHandler(deps: FnDeps): (req: Request) => Promise<Response> {
  const log = (event: string, f: Record<string, string | number | boolean | null> = {}) => { try { deps.log(JSON.stringify({ fn: 'rebuild-transcript', event, ...f })); } catch { /* never breaks */ } };
  return async (req) => {
    let h: Record<string, string> = {};
    try {
      const g = await gateBody(req, deps, false, (o) => {
        const order = o.order; const based = o.based_on_version; const id = String(o.case_id ?? '').toLowerCase();
        if (Object.keys(o).length !== 3 || !UUID.test(id) || !Array.isArray(order) || order.length < 1 || order.length > 10) return null;
        if (!order.every((x) => Number.isInteger(x) && x >= 1 && x <= 10) || new Set(order).size !== order.length) return null;
        if (!Number.isInteger(based) || (based as number) < 1 || (based as number) > 500) return null;
        return { caseId: id, order: order as number[], basedOn: based as number };
      });
      if (!g.ok) return g.res;
      h = g.h;
      const c = g.config;
      const jwt = bearerJwt(req.headers.get('authorization'));
      if (!jwt) return respond(401, { code: 'UNAUTHENTICATED' }, h);
      const rest = { supabaseUrl: c.supabaseUrl, publishableKey: c.publishableKey, fetch: deps.fetch, timeoutMs: 15000, maxFileBytes: 5_242_880 };
      const refused = (e: unknown) => {
        const k = code((e as { code?: unknown })?.code);
        const status = k === 'NOT_FOUND' ? 404 : k === 'FORBIDDEN' || k === 'PERMISSION_DENIED' ? 403 : k === 'RATE_LIMITED' ? 429
          : k === 'STALE_VERSION' || k === 'INVALID_STATE' ? 409 : k === 'VALIDATION' ? 422 : 503;
        log('rebuild.refused', { code: k });
        return respond(status, { code: k }, h);
      };
      let grant: Record<string, unknown>;
      try {
        grant = (await userClient(rest, jwt).rpc('client_request_transcript_reorder', { p_case_id: g.value.caseId, p_order: g.value.order, p_based_on_version: g.value.basedOn })) as Record<string, unknown>;
      } catch (e) { return refused(e); }
      const svc = serviceClient(rest, c.serviceKey);
      const results = (await svc.rpc('internal_extraction_results', { p_job_id: grant.job_id })) as Record<string, unknown>;
      const byPosition = new Map(inputsFromResults(results ?? {}).map((i) => [i.position, i]));
      if (!g.value.order.every((p) => byPosition.has(p))) { log('rebuild.refused', { code: 'VALIDATION' }); return respond(422, { code: 'VALIDATION' }, h); }
      const transcript = buildDraftTranscript(g.value.order.map((p) => byPosition.get(p)!)); // deterministic; the stored readings only
      let saved: Record<string, unknown>;
      try {
        saved = (await svc.rpc('internal_save_reordered_transcript', { p_case_id: g.value.caseId, p_job_id: grant.job_id, p_order: g.value.order,
          p_based_on_version: g.value.basedOn, p_transcript: transcript, p_requested_by: grant.user_id })) as Record<string, unknown>;
      } catch (e) { return refused(e); }
      log('rebuild.saved', { version: typeof saved?.version === 'number' ? saved.version : null, order_conflicts: transcript.order_conflicts?.length ?? 0 });
      return respond(200, { version: saved?.version ?? null, order_conflicts: transcript.order_conflicts ?? [] }, h);
    } catch {
      log('request.error', { code: 'INTERNAL_ERROR' });
      return respond(500, { code: 'INTERNAL_ERROR' }, h);
    }
  };
}
