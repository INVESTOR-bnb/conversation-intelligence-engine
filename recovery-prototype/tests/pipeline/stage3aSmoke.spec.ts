// Offline rehearsal of the post-deployment smoke tests (supabase/scripts/stage3a-smoke.mjs) against the REAL local
// database (Stage 3A installed) through the fake Supabase HTTP layer and the real Edge Function handlers. Zero provider
// cost by construction: no provider is reachable, and the script must never create an analysis or an extraction job.
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createExtractScreenshotsHandler, createRebuildTranscriptHandler, createScreenshotViewHandler } from '../../supabase/functions/_shared/extraction/handlers.ts';
import { FakeSupabase, PUBLISHABLE, SECRET } from './fakeSupabase';
import { BIZ_A, CLIENT_A, CLIENT_B, makeRoomForCase, one, sql } from './psqlDb';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const fake = new FakeSupabase();
const ACCOUNTS = { CLIENT_A: ['client-a@synthetic.test', 'smoke-a-pass-123'], CLIENT_B: ['client-b@synthetic.test', 'smoke-b-pass-123'], FOUNDER: ['founder@synthetic.test', 'smoke-f-pass-123'] } as const;
const kimiTried: string[] = [];
let shotCase = '';

test.beforeAll(async () => {
  sql('select tests.seed() where not exists (select 1 from public.founders)');
  await fake.start();
  for (const [e, p] of Object.values(ACCOUNTS)) fake.passwords.set(e, p);
  const env = (n: string) => ({ SUPABASE_URL: fake.url, SUPABASE_ANON_KEY: PUBLISHABLE, SUPABASE_SERVICE_ROLE_KEY: SECRET, ALLOW_PAID_PROVIDER: 'staging-only',
    KIMI_API_KEY: `sk-TESTONLY${'s'.repeat(24)}` } as Record<string, string>)[n];
  const noProvider = ((input: RequestInfo | URL, init?: RequestInit) => { const u = String(input); if (!u.startsWith(fake.url)) { kimiTried.push(u); return Promise.reject(new Error('blocked')); } return fetch(input, init); }) as typeof fetch;
  fake.functions = {
    'screenshot-view': (r) => createScreenshotViewHandler({ env, fetch: noProvider, log: () => {} })(r),
    'rebuild-transcript': (r) => createRebuildTranscriptHandler({ env: (n) => (n === 'KIMI_API_KEY' ? undefined : env(n)), fetch: noProvider, log: () => {} })(r),
    'extract-screenshots': (r) => createExtractScreenshotsHandler({ env, fetch: noProvider, log: () => {}, kimiBaseUrl: 'http://127.0.0.1:9' })(r),
  };
  // staging after the deployment: the approved business SYNTHETIC, every other business UNCLASSIFIED, extraction OFF
  sql(`update public.businesses set data_class = case when id = '${BIZ_A}' then 'SYNTHETIC' else 'UNCLASSIFIED' end;
       update private.extraction_spend_config set enabled = false where id = 1`);
  makeRoomForCase();
  shotCase = one(`select public.client_create_case(gen_random_uuid(), 'SMOKE-SHOT', 'Synthetic terrace', 'Referral', 'SCREENSHOTS')`, {}, { role: 'authenticated', sub: CLIENT_A })!;
  sql(`select public.client_set_screenshot_owner_role(:'c', 'SELLER')`, { c: shotCase }, { role: 'authenticated', sub: CLIENT_A });
  const path = `${BIZ_A}/${shotCase}/1-${'a'.repeat(64)}.png`;
  fake.storage.set(path, new Uint8Array([137, 80, 78, 71]));
  sql(`begin; set local session_replication_role = replica;
       insert into storage.objects (bucket_id, name, owner_id, metadata) values ('case-screenshots', :'p', :'u', '{"mimetype": "image/png"}');
       insert into public.case_screenshots (case_id, business_id, position, storage_path, mime_type, size_bytes, sha256, created_by)
         values (:'c', :'b', 1, :'p', 'image/png', 4, :'h', :'u'); commit;
       update public.cases set workflow_state = 'SUBMITTED', evidence_version = 1 where id = :'c'`, { c: shotCase, b: BIZ_A, p: path, h: 'a'.repeat(64), u: CLIENT_A });
  makeRoomForCase('10000000-0000-4000-8000-00000000000b');
  const tc = one(`select public.client_create_case(gen_random_uuid(), 'SMOKE-B', 'Synthetic course', 'Referral', 'TEXT', 'Prospect: when does it start?')`, {}, { role: 'authenticated', sub: CLIENT_B })!;
  sql(`select public.client_submit_case(:'c')`, { c: tc }, { role: 'authenticated', sub: CLIENT_B });
});
test.afterAll(async () => { sql(`update public.businesses set data_class = 'SYNTHETIC'`); await fake.stop(); });

function smoke(): Promise<{ code: number | null; out: string }> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', RRE_SMOKE_TEST: '1', RRE_SUPABASE_URL: fake.url, RRE_PUBLISHABLE_KEY: PUBLISHABLE, SMOKE_APPROVED_BUSINESS_ID: BIZ_A };
  for (const [p, [e, pw]] of Object.entries(ACCOUNTS)) { env[`SMOKE_${p}_EMAIL`] = e; env[`SMOKE_${p}_PASSWORD`] = pw; }
  const child = spawn(process.execPath, [`${APP}supabase/scripts/stage3a-smoke.mjs`], { env });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  return new Promise((r) => child.on('exit', (code) => r({ code, out })));
}
const counts = () => one(`select (select count(*) from public.analyses) || '/' || (select count(*) from public.screenshot_extraction_jobs)`);

test('smoke tests pass after the deployment: access, isolation, screenshots, extraction refused, transcript rules, unclassified refused — nothing created, no provider', async () => {
  const before = counts();
  const r = await smoke();
  expect(r.code, r.out).toBe(0);
  for (const line of ['the founder still sees every case', 'the approved business still lists its own cases', 'business B cannot open a case of the approved business',
    'the founder may view the screenshots', 'its own business may view them only for transcript review', 'business B may not view them', 'an unauthenticated request is refused', 'extraction spending is OFF',
    'the founder cannot start an extraction while it is off', 'a business account cannot run the extraction function', 'business B cannot read the transcript state',
    "the founder cannot confirm on the business's behalf", 'the business cannot confirm a transcript that does not exist', 'business B cannot reorder or rebuild it',
    'an UNCLASSIFIED business is refused (PROCESSOR_NOT_APPROVED)', 'no analysis was created by these checks']) expect(r.out).toContain(`PASS  ${line}`);
  expect(r.out).toMatch(/RESULT: STAGE3A-SMOKE PASSED/);
  // the business's own view is refused before a reading exists and allowed once one does; which one applies depends on
  // what other tests left in the shared database, so only the rule is asserted (the PASS line above)
  expect(r.out).toMatch(/its own business may view them only for transcript review — (refused: no reading yet \(review only\)|allowed: a reading exists)/);
  expect(counts()).toBe(before); // no analysis, no extraction job
  expect(kimiTried).toEqual([]); // no provider was even attempted
  for (const [e, pw] of Object.values(ACCOUNTS)) { expect(r.out).not.toContain(e); expect(r.out).not.toContain(pw); }
});

test('if extraction spending were ON, the smoke test fails that check and does NOT attempt an extraction request', async () => {
  sql(`update private.extraction_spend_config set enabled = true, monthly_allowance_usd = 1 where id = 1`);
  const before = counts();
  const r = await smoke();
  sql(`update private.extraction_spend_config set enabled = false, monthly_allowance_usd = 0 where id = 1`);
  expect(r.code).toBe(1);
  expect(r.out).toContain('FAIL  extraction spending is OFF');
  expect(r.out).toContain('SKIP  extraction refusal not attempted');
  expect(counts()).toBe(before);
});

test('the smoke script refuses a non-staging project or a non-publishable key before connecting (outside the rehearsal)', () => {
  const src = readFileSync(`${APP}supabase/scripts/stage3a-smoke.mjs`, 'utf8');
  expect(src).toContain('stagingUrlProblem(URL_)');
  expect(src).toContain('publishableKeyProblem(KEY)');
  expect(src).not.toMatch(/founder_start_analysis', \{ p_case_id: (caseA|shotA)/); // never on the approved business
});
