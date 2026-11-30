// Stage 3A — provider-wide ownership and request scheduling, shared by `analyze-case` and `extract-screenshots`
// (one Kimi account: 3 request starts per rolling 60 s, one request at a time). The rules live in the database
// (internal_acquire_provider_owner / internal_schedule_provider_request, one row lock each); this module only calls
// them, waits as told, and never sends a request whose start was not admitted and logged first.
import type { AnalysisProvider, ProviderRequest, ProviderResponse, Role } from '../analysis-pipeline/types.ts';

export type Purpose = 'ESTIMATE' | 'GENERATE';
export interface CapacityDb {
  acquire(kind: 'ANALYSIS' | 'EXTRACTION', holder: string, ttlSeconds: number): Promise<{ granted: boolean; code?: string; retryAfterMs?: number }>;
  release(holder: string): Promise<void>;
  schedule(holder: string, purpose: Purpose): Promise<{ granted: boolean; waitMs?: number }>;
}

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function capacityDb(rpc: Rpc, provider = 'kimi'): CapacityDb {
  return {
    async acquire(kind, holder, ttlSeconds) {
      const r = obj(await rpc('internal_acquire_provider_owner', { p_provider: provider, p_kind: kind, p_holder: holder, p_ttl_seconds: ttlSeconds }));
      return { granted: r.granted === true, code: typeof r.code === 'string' ? r.code : undefined,
        retryAfterMs: typeof r.retry_after_ms === 'number' ? r.retry_after_ms : undefined };
    },
    async release(holder) {
      await rpc('internal_release_provider_owner', { p_provider: provider, p_holder: holder });
    },
    async schedule(holder, purpose) {
      const r = obj(await rpc('internal_schedule_provider_request', { p_provider: provider, p_holder: holder, p_purpose: purpose }));
      return { granted: r.granted === true, waitMs: typeof r.wait_ms === 'number' ? r.wait_ms : undefined };
    },
  };
}

export class SlotUnavailable extends Error {
  constructor(readonly code: 'SLOT_DEADLINE' | 'SLOT_REFUSED') { super(code); }
}

/** Waits (sleeping as the database says) until one request start is admitted, or gives up within maxWaitMs. */
export async function awaitProviderSlot(db: CapacityDb, holder: string, purpose: Purpose, maxWaitMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), now: () => number = () => Date.now()): Promise<void> {
  const until = now() + Math.max(0, maxWaitMs);
  for (let i = 0; i < 200; i++) {
    let r;
    try {
      r = await db.schedule(holder, purpose);
    } catch {
      throw new SlotUnavailable('SLOT_REFUSED'); // includes LEASE_NOT_HELD: nothing is sent
    }
    if (r.granted) return;
    const wait = Math.max(50, r.waitMs ?? 1000);
    if (now() + wait > until) throw new SlotUnavailable('SLOT_DEADLINE');
    await sleep(wait);
  }
  throw new SlotUnavailable('SLOT_REFUSED');
}

/** The analysis provider with every Kimi request start scheduled (awaitSlot); call/count are unchanged. */
export function withProviderSlots(inner: AnalysisProvider, db: CapacityDb, holder: string,
  sleep?: (ms: number) => Promise<void>, now?: () => number): AnalysisProvider {
  return {
    maxRetries: 0,
    call: (r: ProviderRequest): Promise<ProviderResponse> => inner.call(r),
    ...(inner.countInputTokens ? { countInputTokens: (r: ProviderRequest) => inner.countInputTokens!(r) } : {}),
    awaitSlot: (_role: Role, purpose: Purpose, maxWaitMs: number) => awaitProviderSlot(db, holder, purpose, maxWaitMs, sleep, now),
  };
}
