// Stage 3A — the two Kimi requests of one screenshot, exactly as validated by benchmark runs 58 + 60:
//   POST /v1/tokenizers/estimate-token-count {model, messages}            (free; reservation input)
//   POST /v1/chat/completions {model, messages, max_completion_tokens, reasoning_effort: 'low',
//        response_format: json_schema strict rre_screenshot_extract}      (paid; one attempt, never retried)
// The key is sent only in the Authorization header and never logged or returned.
import { KIMI_API_URL } from '../edge/kimiProvider.ts';
import { EXTRACT_MODEL, EXTRACT_SCHEMA, EXTRACT_SYSTEM, extractUser } from './prompt.ts';

// The endpoint is defined once, in the reviewed Kimi adapter (the source guard allows it nowhere else).
export { KIMI_API_URL };
export const ESTIMATE_TIMEOUT_MS = 15_000;
export const EXTRACT_TIMEOUT_MS = 60_000;

export type VisionMessages = { role: string; content: unknown }[];
export function visionMessages(mime: string, base64: string, position: number): VisionMessages {
  return [
    { role: 'system', content: EXTRACT_SYSTEM },
    { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }, { type: 'text', text: extractUser(position) }] },
  ];
}

export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

const tok = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const safeId = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);

export interface VisionClient {
  estimate(messages: VisionMessages): Promise<number | null>;
  extract(messages: VisionMessages, maxOutputTokens: number, timeoutMs?: number): Promise<ExtractResult>;
}
export type ExtractResult =
  | { ok: true; content: string; inputTokens: number; outputTokens: number; requestId: string | null; finishReason: string | null; latencyMs: number }
  /** sent: the request may have reached the provider (so it may be billed); usage known only if reported. */
  | { ok: false; code: string; sent: boolean; inputTokens: number | null; outputTokens: number | null; requestId: string | null; latencyMs: number };

export function kimiVisionClient(apiKey: string, fetchFn: typeof fetch, baseUrl = KIMI_API_URL, now: () => number = () => Date.now()): VisionClient {
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  return {
    async estimate(messages) {
      try {
        const res = await fetchFn(`${baseUrl}/v1/tokenizers/estimate-token-count`, { method: 'POST', headers, redirect: 'error',
          body: JSON.stringify({ model: EXTRACT_MODEL, messages }), signal: AbortSignal.timeout(ESTIMATE_TIMEOUT_MS) });
        if (!res.ok) { await res.body?.cancel(); return null; }
        const j = (await res.json()) as { data?: { total_tokens?: unknown } };
        return tok(j?.data?.total_tokens) || null;
      } catch {
        return null;
      }
    },
    async extract(messages, maxOutputTokens, timeoutMs = EXTRACT_TIMEOUT_MS) {
      const t0 = now();
      let res: Response;
      try {
        res = await fetchFn(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(Math.max(1000, Math.min(EXTRACT_TIMEOUT_MS, timeoutMs))),
          body: JSON.stringify({ model: EXTRACT_MODEL, messages, max_completion_tokens: maxOutputTokens, reasoning_effort: 'low',
            response_format: { type: 'json_schema', json_schema: { name: 'rre_screenshot_extract', strict: true, schema: EXTRACT_SCHEMA } } }) });
      } catch (e) {
        const timeout = e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError');
        return { ok: false, code: timeout ? 'PROVIDER_TIMEOUT' : 'PROVIDER_NETWORK', sent: true, inputTokens: null, outputTokens: null, requestId: null, latencyMs: now() - t0 };
      }
      let j: Record<string, unknown> = {};
      try { j = (await res.json()) as Record<string, unknown>; } catch { /* not JSON */ }
      const u = (j.usage ?? {}) as Record<string, unknown>;
      const inputTokens = tok(u.prompt_tokens); const outputTokens = tok(u.completion_tokens);
      const requestId = safeId(j.id) ?? safeId(res.headers.get('x-request-id'));
      const latencyMs = now() - t0;
      if (!res.ok) return { ok: false, code: `PROVIDER_HTTP_${res.status}`, sent: true, inputTokens, outputTokens, requestId, latencyMs };
      if (j.model !== EXTRACT_MODEL) return { ok: false, code: 'MODEL_MISMATCH', sent: true, inputTokens, outputTokens, requestId, latencyMs };
      if (inputTokens === null || outputTokens === null) return { ok: false, code: 'USAGE_MISSING', sent: true, inputTokens: null, outputTokens: null, requestId, latencyMs };
      const choice = (Array.isArray(j.choices) ? j.choices[0] : null) as Record<string, unknown> | null;
      const content = typeof (choice?.message as Record<string, unknown> | undefined)?.content === 'string' ? String((choice!.message as Record<string, unknown>).content) : '';
      return { ok: true, content, inputTokens, outputTokens, requestId, finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null, latencyMs };
    },
  };
}
