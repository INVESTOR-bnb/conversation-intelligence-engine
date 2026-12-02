// Stage 3C — Supabase Edge Function `analysis-worker` (Deno entry point). Called only by the database (pg_net kick or the
// minute sweep), never by a browser. Platform JWT check OFF (deployed with --no-verify-jwt): every request must instead
// carry a fresh single-use token created by the database. Runs ONE analyst or reviewer stage in the background.
// Logic: ../_shared/edge/workerHandler.ts. NOT deployed by this stage (separate approval).
import { createAnalysisWorkerHandler } from '../_shared/edge/workerHandler.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

Deno.serve(createAnalysisWorkerHandler({
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  log: (line) => console.log(line),
  waitUntil: typeof EdgeRuntime !== 'undefined' ? (p) => EdgeRuntime!.waitUntil(p) : undefined,
}));
