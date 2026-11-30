// Stage 3A — Supabase Edge Function `extract-screenshots` (Deno entry point). Founder-only; processes at most ONE
// screenshot per call; state lives in the database (resumable). Logic: ../_shared/extraction/handlers.ts.
// NOT deployed by this stage (separate approval; deploy after the Stage 3A migration).
import { createExtractScreenshotsHandler } from '../_shared/extraction/handlers.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

Deno.serve(createExtractScreenshotsHandler({
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  log: (line) => console.log(line),
  waitUntil: typeof EdgeRuntime !== 'undefined' ? (p) => EdgeRuntime!.waitUntil(p) : undefined,
}));
