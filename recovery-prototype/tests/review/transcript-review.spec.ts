// Stage 3A final hardening — transcript review on a phone, end to end. The REAL built app (390×844, touch) talks to
// the REAL local database through tests/pipeline/fakeSupabase.ts (every query runs as the signed-in user: RLS,
// grants and the confirmation rules decide); Edge Function calls are answered by the real handlers; the screenshots
// are read by the real extraction step against a local mock of the provider API that replays archived answers
// (run 71 for the six fixtures; synthetic answers for the S05 images). No network, no paid request, synthetic data.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createExtractScreenshotsHandler, createRebuildTranscriptHandler, createScreenshotViewHandler } from '../../supabase/functions/_shared/extraction/handlers.ts';
import { createAnalyzeCaseHandler } from '../../supabase/functions/_shared/edge/handler.ts';
import { FakeSupabase, PUBLISHABLE, SECRET } from '../pipeline/fakeSupabase';
import { BIZ_A, CLIENT_A, enableTestSpending, FOUNDER, makeRoomForCase, one, sql } from '../pipeline/psqlDb';
import { REVIEW_SUPABASE_URL as URL_ } from '../../playwright.review.config';

const V = fileURLToPath(new URL('../../validation/real-android-v1/', import.meta.url));
const B = fileURLToPath(new URL('../../benchmarks/screenshot-extraction/', import.meta.url));
const manifest = JSON.parse(readFileSync(`${V}fixtures-manifest.json`, 'utf8'));
const RUN71 = readFileSync(`${V}results/val-fixtures-2026-11-30-1-run46492818332.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const KIMI_KEY = `sk-TESTONLY${'r'.repeat(24)}`;
// Stage 3A-1: the transcript review is the FOUNDER's (the business never sees the transcript)
const PASSWORD = 'review-founder-pass-123';
const EMAIL = 'founder-review@synthetic.test';
let FOUNDER_OLD_EMAIL = '';

// ---------------------------------------------------------------- provider mock: archived / synthetic answers by image hash
const answers = new Map<string, string>();
for (const r of RUN71) answers.set(r.image_sha256, r.raw_answer);
const s05 = JSON.parse(readFileSync(`${B}scenarios/S05-overlap.json`, 'utf8'));
const m = (side: string, text: string, time: string) => ({ side, sender_label: null, text, time_raw: time, date_label: null, kind: 'TEXT', quoted: null, flags: [], box: null, confidence: 'HIGH' });
const ext = (messages: unknown[]) => JSON.stringify({ chat_type: 'ONE_TO_ONE', theme: 'LIGHT', readable: 'YES', notes: [], messages });
answers.set(s05.images[0].sha256, ext([m('LEFT', 'Is the terrace still available?', '09:00'), m('RIGHT', 'Yes it is. Shall I hold it for you?', '09:01'),
  m('LEFT', 'Ok', '09:02'), m('LEFT', 'Ok', '09:02'), m('RIGHT', 'Then pay a deposit of ₦10m this week', '09:05')]));
answers.set(s05.images[1].sha256, ext([m('RIGHT', 'Yes it is. Shall I hold it for you?', '09:01'), m('LEFT', 'Ok', '09:02'), m('LEFT', 'Ok', '09:02'),
  m('RIGHT', 'Then pay a deposit of ₦1m this week', '09:05'), m('LEFT', 'I will pay on Friday', '09:07')]));

const fake = new FakeSupabase();
let kimi: Server; let KIMI_URL = '';
const kimiCalls: string[] = [];
test.beforeAll(async () => {
  sql('select tests.seed() where not exists (select 1 from public.founders)');
  await fake.start();
  FOUNDER_OLD_EMAIL = one(`select email from auth.users where id = :'u'`, { u: FOUNDER })!;
  sql(`update auth.users set email = :'e' where id = :'u'`, { e: EMAIL, u: FOUNDER });
  fake.passwords.set(EMAIL, PASSWORD);
  kimi = createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
      const send = (s: number, j: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.headers.authorization !== `Bearer ${KIMI_KEY}`) return send(401, {});
      kimiCalls.push(req.url ?? '');
      if (req.url === '/v1/tokenizers/estimate-token-count') return send(200, { data: { total_tokens: 4095 } });
      if (req.url === '/v1/chat/completions') {
        const b = JSON.parse(body);
        const sha = createHash('sha256').update(Buffer.from(b.messages[1].content[0].image_url.url.split(',')[1], 'base64')).digest('hex');
        return send(200, { id: `chatcmpl-${kimiCalls.length}`, model: 'kimi-k3', choices: [{ finish_reason: 'stop', message: { content: answers.get(sha) } }],
          usage: { prompt_tokens: 4472, completion_tokens: 600, total_tokens: 5072 } });
      }
      return send(404, {});
    });
  });
  await new Promise<void>((r) => kimi.listen(0, '127.0.0.1', () => r()));
  KIMI_URL = `http://127.0.0.1:${(kimi.address() as { port: number }).port}`;
});
test.afterAll(async () => {
  sql(`update auth.users set email = :'e' where id = :'u'`, { e: FOUNDER_OLD_EMAIL, u: FOUNDER });
  await fake.stop(); await new Promise((r) => kimi.close(r));
});
test.beforeEach(() => {
  enableTestSpending();
  sql(`update private.extraction_spend_config set enabled = true, monthly_allowance_usd = 5, per_business_daily_usd = 5 where id = 1`);
  kimiCalls.length = 0;
});

const ENV: Record<string, string> = { SUPABASE_ANON_KEY: PUBLISHABLE, SUPABASE_SERVICE_ROLE_KEY: SECRET, ALLOW_PAID_PROVIDER: 'staging-only', KIMI_API_KEY: KIMI_KEY,
  ANALYSIS_PROVIDER: 'fake', ALLOW_FAKE_PROVIDER: 'staging-only' };
const env = (name: string) => (name === 'SUPABASE_URL' ? fake.url : ENV[name]);
const noKimiEnv = (name: string) => (name === 'KIMI_API_KEY' ? undefined : env(name)); // the rebuild has no provider key at all
const logs: string[] = [];
let inv = 0;
const post = (fn: string, body: unknown, token: string) => new Request(`http://fn/${fn}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const extract = (body: unknown, token: string) => createExtractScreenshotsHandler({ env, fetch, log: (l) => logs.push(l), kimiBaseUrl: KIMI_URL, invocationId: () => `rv${++inv}-0000` })(post('extract-screenshots', body, token));
const FUNCTIONS: Record<string, (r: Request) => Promise<Response>> = {
  'rebuild-transcript': (r) => createRebuildTranscriptHandler({ env: noKimiEnv, fetch, log: (l) => logs.push(l) })(r),
  'screenshot-view': (r) => createScreenshotViewHandler({ env, fetch, log: (l) => logs.push(l) })(r),
};

/** A submitted screenshot case of client A, read by the real extraction step; returns the case id. */
async function readCase(images: { file: string; sha256: string }[]): Promise<string> {
  makeRoomForCase();
  const c = one(`select public.client_create_case(gen_random_uuid(), :'ref', 'Synthetic terrace', 'Referral', 'SCREENSHOTS')`, { ref: `RV-${Date.now() % 1e8}-${++inv}` }, { role: 'authenticated', sub: CLIENT_A })!;
  sql(`select public.client_set_screenshot_owner_role(:'c', 'SELLER')`, { c }, { role: 'authenticated', sub: CLIENT_A });
  images.forEach((im, i) => {
    const bytes = new Uint8Array(readFileSync(im.file));
    const path = `${BIZ_A}/${c}/${i + 1}-${im.sha256}.png`;
    fake.storage.set(path, bytes);
    sql(`begin; set local session_replication_role = replica;
         insert into storage.objects (bucket_id, name, owner_id, metadata) values ('case-screenshots', :'path', :'u', '{"mimetype": "image/png"}');
         insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by, width, height)
           values (:'c', :'b', :'p', :'path', 'image/png', :'size', :'sha', :'u', 1082, 2402); commit;`,
      { c, b: BIZ_A, p: String(i + 1), path, size: String(bytes.length), sha: im.sha256, u: CLIENT_A });
  });
  sql(`update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = :'c'`, { c });
  const job = JSON.parse(one(`select public.founder_request_extraction(:'c', gen_random_uuid())`, { c }, { role: 'authenticated', sub: FOUNDER })!).job_id;
  const founder = fake.tokenFor(FOUNDER);
  for (let i = 0; i < 30; i++) {
    const r = await (await extract({ job_id: job }, founder)).json() as { state: string };
    if (r.state === 'COMPLETE') return c;
  }
  throw new Error('extraction did not complete');
}
const fixture = (name: string) => { const f = manifest.fixtures.find((x: { file: string }) => x.file === `images/${name}.png`); return { file: `${V}${f.file}`, sha256: f.sha256 }; };
const s05img = (i: number) => ({ file: `${B}${s05.images[i].file}`, sha256: s05.images[i].sha256 });

// ---------------------------------------------------------------- the phone: all Supabase traffic to the real database
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range, x-supabase-api-version' };
async function connect(context: BrowserContext) {
  await context.route(`${URL_}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const fn = /^\/functions\/v1\/([a-z-]+)$/.exec(u.pathname)?.[1];
    if (fn) {
      const handler = FUNCTIONS[fn];
      if (!handler) return route.fulfill({ status: 404, headers: CORS, body: '{}' });
      const r = await handler(new Request(`http://fn/${fn}`, { method: 'POST', headers: { authorization: req.headers().authorization ?? '', 'content-type': 'application/json' }, body: req.postData() ?? '' }));
      return route.fulfill({ status: r.status, headers: { ...CORS, 'content-type': 'application/json' }, body: await r.text() });
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers())) if (['apikey', 'authorization', 'content-type', 'accept', 'accept-profile', 'content-profile', 'prefer'].includes(k)) headers[k] = v;
    const r = await fetch(`${fake.url}${u.pathname}${u.search}`, { method: req.method(), headers, body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() ?? undefined });
    return route.fulfill({ status: r.status, headers: { ...CORS, 'content-type': r.headers.get('content-type') ?? 'application/json' }, body: Buffer.from(await r.arrayBuffer()) });
  });
}
async function signIn(page: Page, caseId: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/app\/founder/);
  await page.goto(`/app/founder/case/${caseId}`);
  await expect(page.getByText('Check the transcript against the screenshots')).toBeVisible();
}
const card = (page: Page, text: string) => page.getByTestId(/^tr-msg-\d+$/).filter({ hasText: text });
const blockers = (page: Page) => page.getByTestId('tr-blockers');
const state = (c: string) => JSON.parse(one(`select public.client_transcript_state(:'c')`, { c }, { role: 'authenticated', sub: FOUNDER })!);
/** The browser session calls the confirmation RPC itself (what a modified or stale page could do): the database decides. */
const confirmFromPage = (page: Page, c: string, version: number, sha: string) => page.evaluate(async ({ url, key, c, version, sha }) => {
  const token = JSON.parse(localStorage.getItem('rre-auth') ?? '{}').access_token;
  const r = await fetch(`${url}/rest/v1/rpc/client_confirm_transcript`, { method: 'POST', headers: { apikey: key, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_case_id: c, p_version: version, p_sha256: sha }) });
  return { status: r.status, body: await r.text() };
}, { url: URL_, key: PUBLISHABLE, c, version, sha });

test.beforeEach(async ({ context }) => { await connect(context); });

// ---------------------------------------------------------------- 1. choose the correct reading; genuine repeats; confirm; analysis
test('choose the correct reading of a conflicting amount, genuine "Ok" kept, refusal while unresolved, confirmation after, analysis reads only the confirmed text', async ({ page }) => {
  const c = await readCase([s05img(0), s05img(1)]);
  await signIn(page, c);
  const dep = card(page, 'Then pay a deposit');
  await expect(dep.getByTestId(/^tr-readings-/)).toContainText('Screenshot 1: “Then pay a deposit of ₦10m this week”');
  await expect(dep.getByTestId(/^tr-readings-/)).toContainText('Screenshot 2: “Then pay a deposit of ₦1m this week”');
  await expect(blockers(page)).toContainText('1 possible duplicate or conflicting reading: decide each one.');
  await page.getByLabel('I confirm this matches the screenshots.').check();
  await expect(page.getByRole('button', { name: 'Confirm transcript' })).toBeDisabled();
  // genuine repeats on one screenshot: both shown, no decision asked
  const oks = page.getByTestId(/^tr-msg-\d+$/).filter({ has: page.locator('.tr-text', { hasText: /^Ok$/ }) });
  await expect(oks).toHaveCount(2);
  await expect(oks.getByText('Same message — keep this copy')).toHaveCount(0);
  // the database refuses even if the page tried
  const st = state(c);
  const refused = await confirmFromPage(page, c, st.latest.version, st.latest.sha256);
  expect(refused.status).toBe(400);
  expect(refused.body).toContain('VALIDATION: resolve every possible duplicate and every conflicting reading first');
  // the screenshot shows ₦10m: use that reading
  await dep.getByRole('button', { name: 'Use this reading' }).first().click();
  await expect(blockers(page)).toHaveCount(0);
  await expect(page.getByTestId('run-analysis-screenshots')).toBeVisible(); // before confirmation the analysis is blocked
  await page.getByRole('button', { name: 'Confirm transcript' }).click();
  await expect(page.getByText('The transcript is confirmed.').or(page.getByText(/Transcript version \d+ is confirmed/)).first()).toBeVisible();
  // the analysis panel on the same page follows the confirmation without a manual reload (HOSTED-P1-P4-001, 2 Dec 2026)
  await expect(page.getByTestId('run-analysis-screenshots')).toHaveCount(0);
  await expect(page.getByTestId('run-analysis')).not.toHaveAttribute('data-gate', 'transcript-not-confirmed');
  const head = JSON.parse(one(`select jsonb_build_object('t', h.transcript_id, 'm', h.message_id, 'body', cm.body)::text from public.case_transcript_heads h join public.case_messages cm on cm.id = h.message_id where h.case_id = :'c'`, { c })!);
  expect(head.body).toContain('₦10m');
  expect(head.body).not.toContain('₦1m');
  expect((head.body.match(/"Ok"/g) ?? []).length).toBe(2);
  // the analysis reads exactly this confirmed transcript message
  const a = await (await createAnalyzeCaseHandler({ env, fetch, log: (l) => logs.push(l) })(post('analyze-case', { case_id: c }, fake.tokenFor(FOUNDER)))).json() as { outcome: string; analysis_id: string };
  // the analysis ran on the evidence frozen at its start (the fake provider's canned answer quotes another conversation,
  // so the database's analysis contract rejects recording it — that refusal is the contract working, not this test's subject)
  expect(a.analysis_id, JSON.stringify(a)).toMatch(/^[0-9a-f-]{36}$/);
  expect(logs.some((l) => l.includes('"role":"ANALYST","ok":true') && l.includes(a.analysis_id))).toBe(true);
  const mf = JSON.parse(one(`select evidence_manifest::text from public.analyses where id = :'a'`, { a: a.analysis_id })!);
  expect(mf.manifest_version).toBe(3);
  expect(mf.provenance).toMatchObject({ transcript_id: head.t, transcript_message_id: head.m });
  expect(mf.messages.filter((x: { kind: string }) => x.kind === 'PASTED_CONVERSATION').map((x: { id: string }) => x.id)).toEqual([head.m]);
});

// ---------------------------------------------------------------- 2. run-71 readings: keep one copy, reopen, resolve, confirm
test('run-71 readings on a phone: keep one copy of each repeat, decisions survive reopening, emoji conflicts resolved, confirmed; analysis never sees rejected readings', async ({ page }) => {
  const c = await readCase(['P1', 'P2', 'P3', 'P4'].map(fixture));
  expect(state(c).latest.transcript.messages).toHaveLength(30);
  await signIn(page, c);
  await expect(blockers(page)).toContainText('4 possible duplicates or conflicting readings: decide each one.');
  // exact repeats from the cut-off start of screenshot 3: keep the first copy
  for (const t of ['Thank you Kemi', 'Good morning sir. Just a heads-up']) {
    await card(page, t).first().getByRole('button', { name: 'Same message — keep this copy' }).click();
    await expect(card(page, t)).toHaveCount(1);
  }
  await expect(blockers(page)).toContainText('2 possible duplicates or conflicting readings');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved.')).toBeVisible();
  // reopen: the saved decisions are still there
  await page.reload();
  await expect(page.getByText('Check the transcript against the screenshots')).toBeVisible();
  await expect(card(page, 'Thank you Kemi')).toHaveCount(1);
  await expect(card(page, 'Thank you Kemi')).toContainText('Checked by you');
  await expect(blockers(page)).toContainText('2 possible duplicates or conflicting readings');
  // conflicting emoji readings: the screenshots show 😄 and 👏🏾; correct the first copy and keep it
  for (const [t, fixed] of [['It was beautiful!', 'It was beautiful! She finished with a 2:1 😄 Thanks for remembering'], ['Congratulations to her!', 'Congratulations to her! 👏🏾']]) {
    const first = card(page, t).first();
    await first.getByRole('button', { name: 'Edit text' }).click();
    await first.getByRole('textbox').fill(fixed);
    await first.getByRole('button', { name: 'Done' }).click();
    await card(page, t).first().getByRole('button', { name: 'Same message — keep this copy' }).click();
  }
  await expect(card(page, 'Thanks for remembering')).toHaveCount(1); // the cut-off copy is gone, the full one kept
  await expect(blockers(page)).toHaveCount(0);
  await page.getByLabel('I confirm this matches the screenshots.').check();
  await page.getByRole('button', { name: 'Confirm transcript' }).click();
  await expect(page.getByText('The transcript is confirmed.').or(page.getByText(/Transcript version \d+ is confirmed/)).first()).toBeVisible();
  const body = sql(`select cm.body from public.case_transcript_heads h join public.case_messages cm on cm.id = h.message_id where h.case_id = :'c'`, { c }).join('\n');
  expect(body).toContain('2:1 😄 Thanks for remembering');
  expect(body).not.toContain('😊 Thanks');
  expect(body).toContain('Congratulations to her! 👏🏾');
  expect(body).not.toContain('👏🏽');
  expect((body.match(/"Ok"/g) ?? []).length).toBe(2);
  expect((body.match(/^\[\d+\]/gm) ?? []).length).toBe(26);
  const a = await (await createAnalyzeCaseHandler({ env, fetch, log: (l) => logs.push(l) })(post('analyze-case', { case_id: c }, fake.tokenFor(FOUNDER)))).json() as { outcome: string; analysis_id: string };
  expect(a.analysis_id, JSON.stringify(a)).toMatch(/^[0-9a-f-]{36}$/); // started on the confirmed transcript (see test 1 on the canned answer)
  const mf = JSON.parse(one(`select evidence_manifest::text from public.analyses where id = :'a'`, { a: a.analysis_id })!);
  const headMsg = one(`select message_id::text from public.case_transcript_heads where case_id = :'c'`, { c });
  expect(mf.provenance.transcript_message_id).toBe(headMsg);
  expect(mf.messages.filter((x: { kind: string }) => x.kind === 'PASTED_CONVERSATION')).toHaveLength(1);
});

// ---------------------------------------------------------------- 3. correct the screenshot order on the phone
test('screenshots uploaded out of order: the evidence is shown, confirmation is blocked, the business moves a screenshot and rebuilds — no new reading, provenance kept', async ({ page }) => {
  const c = await readCase([fixture('P2'), fixture('P1')]); // uploaded the wrong way round
  const before = state(c).latest;
  expect(before.transcript.order_conflicts).toEqual([{ position: 2, before: 1 }]);
  const readingCalls = kimiCalls.length;
  await signIn(page, c);
  await expect(page.getByTestId('tr-order-warning')).toContainText('Screenshot 2 seems to come before screenshot 1');
  await expect(blockers(page)).toContainText('The screenshots may be out of order');
  await page.getByLabel('I confirm this matches the screenshots.').check();
  await expect(page.getByRole('button', { name: 'Confirm transcript' })).toBeDisabled();
  const refused = await confirmFromPage(page, c, before.version, before.sha256);
  expect(refused.body).toMatch(/VALIDATION: (resolve every possible duplicate|the screenshots may be out of order)/);
  await page.getByRole('button', { name: 'Move screenshot 2 before 1' }).click();
  await expect(page.getByTestId('tr-order-item-0')).toContainText('Screenshot 2');
  await page.getByRole('button', { name: 'Rebuild the transcript in this order' }).click();
  await expect(page.getByText('Transcript rebuilt in the new order. Please check it again.')).toBeVisible();
  await expect(page.getByTestId('tr-order-warning')).toHaveCount(0);
  await expect(blockers(page)).toHaveCount(0); // P1 then P2: the overlap is proven, nothing left to decide
  const after = state(c).latest;
  expect(after.transcript.screenshot_order).toEqual([2, 1]);
  expect(after.transcript.order_conflicts).toEqual([]);
  expect(after.transcript.messages).toHaveLength(16);
  expect(kimiCalls.length).toBe(readingCalls); // rebuilt from the stored readings: no provider request
  expect(one(`select array_agg(position order by position)::text from public.case_screenshots where case_id = :'c'`, { c })).toBe('{1,2}');
  const audit = JSON.parse(one(`select details::text from public.audit_log where case_id = :'c' and action = 'TRANSCRIPT_REORDERED'`, { c })!);
  expect(audit).toMatchObject({ upload_order: [1, 2], from_order: [1, 2], to_order: [2, 1], requested_by: FOUNDER });
  expect(one(`select count(*) from public.case_transcripts where case_id = :'c'`, { c })).toBe('2'); // the first draft is kept
  await page.getByLabel('I confirm this matches the screenshots.').check();
  await page.getByRole('button', { name: 'Confirm transcript' }).click();
  await expect(page.getByText('The transcript is confirmed.').or(page.getByText(/Transcript version \d+ is confirmed/)).first()).toBeVisible();
});

test('the business may also state that the order is right (an explicit, saved decision the database checks)', async ({ page }) => {
  const c = await readCase([fixture('P2'), fixture('P1')]);
  await signIn(page, c);
  await page.getByRole('button', { name: 'The order is right' }).click();
  await expect(page.getByText('You confirmed the order is right.')).toBeVisible();
  await expect(blockers(page)).not.toContainText('out of order');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('You confirmed the order is right.')).toBeVisible();
  expect(state(c).latest.transcript.order_confirmed).toBe(true);
});

// ---------------------------------------------------------------- 5. only the CURRENT confirmed transcript reaches the analysis
test('a correction confirmed after the first confirmation supersedes it: the analysis reads only the newest confirmed transcript', async ({ page }) => {
  const c = await readCase([s05img(0), s05img(1)]);
  await signIn(page, c);
  await card(page, 'Then pay a deposit').getByRole('button', { name: 'Use this reading' }).nth(1).click(); // first chose ₦1m …
  await page.getByLabel('I confirm this matches the screenshots.').check();
  await page.getByRole('button', { name: 'Confirm transcript' }).click();
  await expect(page.getByText('The transcript is confirmed.').or(page.getByText(/Transcript version \d+ is confirmed/)).first()).toBeVisible();
  const first = one(`select message_id::text from public.case_transcript_heads where case_id = :'c'`, { c });
  // … then corrected it to ₦10m and confirmed again (the business's own server calls)
  const st = state(c).latest;
  const t = structuredClone(st.transcript);
  const dep = t.messages.find((x: { text: string }) => x.text.includes('deposit'));
  dep.original_text ??= dep.text; dep.text = 'Then pay a deposit of ₦10m this week';
  const saved = JSON.parse(one(`select public.client_save_transcript_version(:'c', :'v', :'t', 'corrected the amount')`, { c, v: String(st.version), t: JSON.stringify(t) }, { role: 'authenticated', sub: FOUNDER })!);
  sql(`select public.client_confirm_transcript(:'c', :'v', :'s')`, { c, v: String(saved.version), s: saved.sha256 }, { role: 'authenticated', sub: FOUNDER });
  const head = one(`select message_id::text from public.case_transcript_heads where case_id = :'c'`, { c });
  expect(head).not.toBe(first);
  const a = await (await createAnalyzeCaseHandler({ env, fetch, log: (l) => logs.push(l) })(post('analyze-case', { case_id: c }, fake.tokenFor(FOUNDER)))).json() as { analysis_id: string };
  const mf = JSON.parse(one(`select evidence_manifest::text from public.analyses where id = :'a'`, { a: a.analysis_id })!);
  expect(mf.provenance.transcript_message_id).toBe(head);
  const ids = mf.messages.map((x: { id: string }) => x.id);
  expect(ids).toContain(head);
  expect(ids).not.toContain(first); // the superseded confirmation never reaches the model
  expect(sql(`select body from public.case_messages where id = :'h'`, { h: head! }).join('\n')).toContain('₦10m');
});

// ---------------------------------------------------------------- 6. the founder's "Read screenshots" against the HOSTED function shape
// Supabase's runtime has EdgeRuntime.waitUntil: the function answers 202 {"state":"STARTED"} and runs the step in the
// background (run on 2 Dec 2026: the page sent 40 calls and stopped silently). The page must follow the job state.
test('founder "Read screenshots" with the hosted 202 STARTED answer: the page follows the job to completion and says so (never silently)', async ({ page }) => {
  test.setTimeout(180_000);
  const FOUNDER_EMAIL = EMAIL; const FOUNDER_PASSWORD = PASSWORD;
  const background: Promise<unknown>[] = [];
  FUNCTIONS['extract-screenshots'] = (r) => createExtractScreenshotsHandler({ env, fetch, log: (l) => logs.push(l), kimiBaseUrl: KIMI_URL,
    invocationId: () => `bg${++inv}-0000`, waitUntil: (p) => { background.push(p); } })(r);
  try {
    makeRoomForCase();
    const c = one(`select public.client_create_case(gen_random_uuid(), :'ref', 'Synthetic terrace', 'Referral', 'SCREENSHOTS')`, { ref: `RV-HOSTED-${++inv}` }, { role: 'authenticated', sub: CLIENT_A })!;
    sql(`select public.client_set_screenshot_owner_role(:'c', 'SELLER')`, { c }, { role: 'authenticated', sub: CLIENT_A });
    ['P1', 'P2'].map(fixture).forEach((im, i) => {
      const bytes = new Uint8Array(readFileSync(im.file));
      const path = `${BIZ_A}/${c}/${i + 1}-${im.sha256}.png`;
      fake.storage.set(path, bytes);
      sql(`begin; set local session_replication_role = replica;
           insert into storage.objects (bucket_id, name, owner_id, metadata) values ('case-screenshots', :'path', :'u', '{"mimetype": "image/png"}');
           insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by, width, height)
             values (:'c', :'b', :'p', :'path', 'image/png', :'size', :'sha', :'u', 1082, 2402); commit;`,
        { c, b: BIZ_A, p: String(i + 1), path, size: String(bytes.length), sha: im.sha256, u: CLIENT_A });
    });
    sql(`update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = :'c'`, { c });
    await page.goto('/login');
    await page.getByLabel('Email').fill(FOUNDER_EMAIL);
    await page.getByLabel('Password').fill(FOUNDER_PASSWORD);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForURL(/\/app\/founder/);
    await page.goto(`/app/founder/case/${c}`);
    const panel = page.getByTestId('founder-reading');
    await panel.getByRole('button', { name: 'Read screenshots' }).click();
    await expect(panel.getByText(/Reading the screenshots|Reading… \d of \d read/)).toBeVisible();
    // on completion the case page refreshes; the panel then states the result from the database
    await expect(page.getByTestId('founder-reading').getByText('Run 1: 2 of 2 read — complete.')).toBeVisible({ timeout: 150_000 });
    await expect(page.getByTestId('founder-reading').getByText('Transcript version 1 is waiting for your review and confirmation below.', { exact: false })).toBeVisible();
    await expect(page.getByText('Check the transcript against the screenshots')).toBeVisible(); // the review follows on the same founder page
    await Promise.allSettled(background);
    const st = JSON.parse(one(`select public.client_transcript_state(:'c')`, { c }, { role: 'authenticated', sub: FOUNDER })!);
    expect(st.job.status).toBe('COMPLETE');
    expect(st.latest.version).toBe(1);
    // each image was sent exactly once, however many background calls overlapped
    expect(one(`select count(*) filter (where dispatched_at is not null) || '/' || count(*) from public.screenshot_extraction_images where case_id = :'c'`, { c })).toBe('2/2');
  } finally {
    delete FUNCTIONS['extract-screenshots'];
  }
});

// ---------------------------------------------------------------- 7. Stage 3A-1: the business never sees or confirms the transcript
test('the business side shows no transcript, no review and no confirmation for a read screenshot case; the database refuses every review call', async ({ page }) => {
  const c = await readCase(['P1', 'P2'].map(fixture));
  const CLIENT_EMAIL = 'client-a@synthetic.test'; const CLIENT_PASSWORD = 'review-client-pass-123';
  fake.passwords.set(CLIENT_EMAIL, CLIENT_PASSWORD);
  await page.goto('/login');
  await page.getByLabel('Email').fill(CLIENT_EMAIL);
  await page.getByLabel('Password').fill(CLIENT_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/app\/client/);
  await page.goto(`/app/client/case/${c}`);
  await expect(page.getByTestId('client-case')).toBeVisible();
  for (const t of ['Check the transcript', 'Confirm transcript', 'Transcript from the screenshots', 'I confirm this matches']) await expect(page.getByText(t)).toHaveCount(0);
  const asClient = { role: 'authenticated', sub: CLIENT_A } as const;
  const refused = (q: string, vars: Record<string, string>) => { try { one(q, vars, asClient); return 'allowed'; } catch (e) { const m = String((e as { stderr?: unknown; message?: unknown }).stderr ?? '') + String((e as { message?: unknown }).message ?? e); return /\b(NOT_FOUND|FORBIDDEN|STALE_VERSION|INVALID_STATE)\b/.exec(m)?.[1] ?? 'error'; } };
  expect(refused(`select public.client_transcript_state(:'c')`, { c })).toBe('NOT_FOUND');
  expect(refused(`select public.client_confirm_transcript(:'c', 1, :'s')`, { c, s: state(c).latest.sha256 })).toBe('FORBIDDEN');
  expect(refused(`select public.client_authorize_screenshot_view(:'c')`, { c })).toBe('NOT_FOUND');
  expect(one(`select count(*) from public.case_transcripts where case_id = :'c'`, { c }, asClient)).toBe('0');
  expect(await (await FUNCTIONS['screenshot-view'](new Request('http://fn/screenshot-view', { method: 'POST', headers: { authorization: `Bearer ${fake.tokenFor(CLIENT_A)}`, 'content-type': 'application/json' }, body: JSON.stringify({ case_id: c }) }))).status).toBe(404);
});

