// Stage 3C — the analysis-worker request handler (runtime-neutral: the Deno entry point and the Node tests both call it).
//
// Called only by the database (pg_net, after the commit that queued a stage, or by the minute sweep). It has the platform
// JWT check OFF (a database kick carries no user session) and instead requires a fresh single-use token that the database
// created for this kick (only its SHA-256 is stored; 3-minute expiry; redeemed exactly once). The request carries no
// input: the database decides what runs. It answers at once (202) and runs ONE stage in the background
// (EdgeRuntime.waitUntil), so pg_net's short timeout never cuts the work and the founder's browser plays no part.
//
//   202 {"state":"STARTED"}   token redeemed; one stage (or nothing, if none is due) runs in the background
//   401 {"state":"UNAUTHORIZED"}  missing, malformed, unknown, expired or already used token
//   405 / 503 (configuration)
//
// One stage per invocation: claim (atomic, fenced) → provider lease (Kimi): a wait that would shorten the stage's model
// window is not taken here — the stage goes back to the queue with no dispatch — → runStage → release the lease.

import {
  runStage, stageWaitAllowanceMs, STAGE_TIMING, type AnalysisProvider, type ModelConfig, type PipelineLogger, type StageJob, type StageResult,
} from '../analysis-pipeline/index.ts';
import { readConfig } from './config.ts';
import { FAKE_MODEL_CONFIG, FakeAnalysisProvider } from './fakeProvider.ts';
import { KimiProvider, kimiModelConfig } from './kimiProvider.ts';
import { capacityDb, withProviderSlots, type CapacityDb } from './providerCapacity.ts';
import { serviceClient, stageRest, UUID } from './supabaseRest.ts';

export const TOKEN = /^[0-9a-f]{64}$/;
/** The provider lease outlives the 150 s wall clock (as the claim's 170 s TTL does). */
const LEASE_TTL_S = 170;

export interface WorkerDeps {
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  log: (line: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  invocationId?: () => string;
  /** Supabase Edge Runtime background task (the stage outlives the HTTP answer). */
  waitUntil?: (p: Promise<unknown>) => void;
  /** Tests only: a scripted provider in place of the configured one. */
  provider?: AnalysisProvider;
  /** Tests only: the stage timing (scaled down). */
  timing?: typeof STAGE_TIMING;
  /** Tests only: the model configurations matching the scripted provider's synthetic prices. */
  models?: { analyst: ModelConfig; reviewer: ModelConfig };
}

export type WorkerOutcome = { state: 'IDLE' | 'BUSY' | 'DEFERRED' | 'ERROR' | StageResult['outcome']; code: string };

function respond(status: number, body: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

export function createAnalysisWorkerHandler(deps: WorkerDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = (event: string, fields: Record<string, string | number | boolean | null> = {}) => {
    try { deps.log(JSON.stringify({ fn: 'analysis-worker', event, ...fields })); } catch { /* logging never breaks a request */ }
  };

  return async (req: Request): Promise<Response> => {
    const started = now();
    try {
      if (req.method !== 'POST') return respond(405, { state: 'METHOD_NOT_ALLOWED' });
      const token = req.headers.get('x-rre-worker-token') ?? '';
      if (!TOKEN.test(token)) { log('auth.refused', { code: 'TOKEN_MALFORMED' }); return respond(401, { state: 'UNAUTHORIZED' }); }
      const cfg = readConfig(deps.env);
      if (!cfg.ok) { log('config.refused', { code: cfg.code }); return respond(503, { state: cfg.code }); }
      const config = cfg.config;
      if (config.provider === 'anthropic') { log('config.refused', { code: 'PROVIDER_NOT_SUPPORTED' }); return respond(503, { state: 'PROVIDER_NOT_SUPPORTED' }); }
      const rest = { supabaseUrl: config.supabaseUrl, publishableKey: config.publishableKey, fetch: deps.fetch, timeoutMs: 15000, maxFileBytes: 5_242_880 };
      const svc = serviceClient(rest, config.serviceKey);
      let redeemed: unknown;
      try { redeemed = await svc.rpc('internal_worker_redeem', { p_token: token }); } catch { redeemed = false; }
      if (redeemed !== true) { log('auth.refused', { code: 'TOKEN_REFUSED' }); return respond(401, { state: 'UNAUTHORIZED' }); }

      const work = runOnce().catch((): WorkerOutcome => { log('worker.error', { code: 'INTERNAL_ERROR' }); return { state: 'ERROR', code: 'INTERNAL_ERROR' }; });
      if (deps.waitUntil) {
        deps.waitUntil(work);
        return respond(202, { state: 'STARTED' });
      }
      const r = await work;
      return respond(200, { state: r.state, code: r.code });

      async function runOnce(): Promise<WorkerOutcome> {
        const invocation = `w-${deps.invocationId ? deps.invocationId() : crypto.randomUUID()}`;
        const claim = (await svc.rpc('internal_job_claim', { p_invocation: invocation })) as Record<string, unknown> | null;
        if (!claim || claim.claimed !== true) {
          const code = typeof claim?.code === 'string' ? claim.code : 'IDLE';
          log('worker.nothing_claimed', { code });
          return { state: code === 'BUSY' ? 'BUSY' : 'IDLE', code };
        }
        const job: StageJob = {
          analysisId: String(claim.analysis_id), caseId: String(claim.case_id), stage: claim.stage === 'REVIEWER' ? 'REVIEWER' : 'ANALYST',
          fence: Number(claim.fence), reusesAnalystOf: typeof claim.reuses_analyst_of === 'string' ? claim.reuses_analyst_of : null,
        };
        if (!UUID.test(job.analysisId) || !UUID.test(job.caseId) || !Number.isSafeInteger(job.fence)) return { state: 'ERROR', code: 'CLAIM_INVALID' };
        log('worker.claimed', { analysisId: job.analysisId, stage: job.stage, fence: job.fence });
        const timing = deps.timing ?? STAGE_TIMING;
        const defer = async (waitMs: number, code: string): Promise<WorkerOutcome> => {
          await svc.rpc('internal_job_defer', { p_analysis_id: job.analysisId, p_fence: job.fence, p_wait_ms: Math.ceil(waitMs), p_code: code });
          log('worker.deferred', { analysisId: job.analysisId, stage: job.stage, waitMs: Math.ceil(waitMs), code });
          return { state: 'DEFERRED', code };
        };

        // Kimi is shared with screenshot extraction: the stage takes the provider lease BEFORE anything is dispatched.
        const kimi = config.kimi;
        const capacity: CapacityDb | null = kimi && !deps.provider ? capacityDb((fn, args) => svc.rpc(fn, args)) : null;
        const holder = `analysis-stage:${invocation}`.slice(0, 100);
        if (capacity) {
          for (let busy = 0; ; busy++) {
            let lease;
            try { lease = await capacity.acquire('ANALYSIS', holder, LEASE_TTL_S); } catch { return defer(30_000, 'PROVIDER_CAPACITY_UNAVAILABLE'); }
            if (lease.granted) break;
            const wait = Math.max(1000, lease.retryAfterMs ?? 30_000);
            const allowance = stageWaitAllowanceMs(job.stage, now() - started, timing);
            // waiting here must leave the stage's full model window intact; otherwise wait in the queue, not the worker
            if (wait <= allowance) { await sleep(wait); continue; }
            // the previous stage's invocation may still be releasing its lease (its kick can arrive first): look again shortly
            if (busy < 3 && allowance >= 2000) { await sleep(2000); continue; }
            return defer(Math.min(wait, 60_000), 'PROVIDER_BUSY'); // re-evaluated at the next claim, never later than a minute
          }
        }
        try {
          const base = deps.provider ?? (kimi ? new KimiProvider({ apiKey: kimi.apiKey, fetch: deps.fetch }) : new FakeAnalysisProvider());
          const slotted: AnalysisProvider = capacity ? withProviderSlots(base, capacity, holder, deps.sleep, now) : base;
          // after the lease, a scheduler wait may never eat into the model window: it is capped at the stage's allowance
          const provider: AnalysisProvider = {
            maxRetries: 0,
            call: (r) => slotted.call(r),
            ...(slotted.countInputTokens ? { countInputTokens: (r: Parameters<NonNullable<AnalysisProvider['countInputTokens']>>[0]) => slotted.countInputTokens!(r) } : {}),
            ...(slotted.awaitSlot ? { awaitSlot: (role: StageJob['stage'], purpose: 'ESTIMATE' | 'GENERATE', maxWaitMs: number) =>
              slotted.awaitSlot!(role, purpose, Math.min(maxWaitMs, Math.max(2000, stageWaitAllowanceMs(job.stage, now() - started, timing)))) } : {}),
          };
          const logger: PipelineLogger = { event: (name, fields) => log(name, fields ?? {}) };
          const modelCfg = kimi ? kimiModelConfig(kimi.model)! : FAKE_MODEL_CONFIG;
          const models = deps.models ?? { analyst: modelCfg, reviewer: modelCfg };
          const result = await runStage(job, {
            db: stageRest(rest, config.serviceKey), provider, logger,
            config: { ...models, textOnly: kimi !== null, maxScreenshotBytes: 5_242_880, startedAt: started, now, timing },
          });
          log('worker.done', { analysisId: job.analysisId, stage: job.stage, outcome: result.outcome, code: result.code, ms: now() - started });
          return { state: result.outcome, code: result.code };
        } finally {
          if (capacity) { try { await capacity.release(holder); } catch { log('capacity.release_failed', {}); } }
        }
      }
    } catch {
      log('request.error', { code: 'INTERNAL_ERROR' });
      return respond(500, { state: 'ERROR' });
    }
  };
}
