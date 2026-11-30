// Stage 3A — Supabase Edge Function `screenshot-view` (Deno entry point). A member of the case's business (or the
// founder) receives 5-minute signed URLs of that case's screenshots for transcript review; authorisation, rate limit
// and audit are in the database (client_authorize_screenshot_view). Logic: ../_shared/extraction/handlers.ts.
// NOT deployed by this stage (separate approval).
import { createScreenshotViewHandler } from '../_shared/extraction/handlers.ts';

Deno.serve(createScreenshotViewHandler({
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  log: (line) => console.log(line),
}));
