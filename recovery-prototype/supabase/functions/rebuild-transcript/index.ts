// Stage 3A — Supabase Edge Function `rebuild-transcript` (Deno entry point). The business corrects the order of its
// screenshots; the draft transcript is rebuilt deterministically from the readings already stored — no provider is
// called and no provider key is configured for it. Authorisation, staleness, order checks and the audit trail are in
// the database (client_request_transcript_reorder, internal_save_reordered_transcript). Logic: ../_shared/extraction/handlers.ts.
// NOT deployed by this stage (separate approval).
import { createRebuildTranscriptHandler } from '../_shared/extraction/handlers.ts';

Deno.serve(createRebuildTranscriptHandler({
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  log: (line) => console.log(line),
}));
