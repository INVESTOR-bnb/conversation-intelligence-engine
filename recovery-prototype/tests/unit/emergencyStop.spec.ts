// Emergency off-switches that do NOT depend on the (read-only) access token or the GitHub workflow.
//   1. supabase/admin/emergency_stop.sql in the Supabase SQL Editor — behaviour verified in supabase/tests/25_emergency_stop.test.sql
//   2. removing KIMI_API_KEY (or ALLOW_PAID_PROVIDER) from the Edge Function secrets — every paid function fails closed:
//      analysis pinned in kimiProvider.spec.ts (13a); extraction pinned here.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { readFnConfig } from '../../supabase/functions/_shared/extraction/handlers.ts';
import { STAGING_URL } from '../../supabase/functions/_shared/edge/config.ts';

const STOP = readFileSync(new URL('../../supabase/admin/emergency_stop.sql', import.meta.url), 'utf8');
const env = (over: Record<string, string | undefined> = {}) => (k: string) => ({
  SUPABASE_URL: STAGING_URL, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_SyntheticTestKey_0123' }),
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_SyntheticTestKey_0123' }), ALLOW_PAID_PROVIDER: 'staging-only',
  KIMI_API_KEY: `sk-TESTONLY${'e'.repeat(24)}`, ...over,
} as Record<string, string | undefined>)[k];

test('off-switch 2: without the provider key or the paid flag, extraction refuses every call (fail closed); the rebuild never needs a key', () => {
  expect(readFnConfig(env(), true)).toMatchObject({ ok: true });
  expect(readFnConfig(env({ KIMI_API_KEY: undefined }), true)).toEqual({ ok: false, code: 'PROVIDER_KEY_INVALID' });
  expect(readFnConfig(env({ ALLOW_PAID_PROVIDER: undefined }), true)).toEqual({ ok: false, code: 'PAID_PROVIDER_NOT_ALLOWED' });
  expect(readFnConfig(env({ KIMI_API_KEY: undefined, ALLOW_PAID_PROVIDER: undefined }), false)).toMatchObject({ ok: true }); // screenshot-view, rebuild-transcript
});

test('off-switch 1: the emergency SQL switches off both paid paths atomically, deletes nothing, needs no token, and is safe to repeat', () => {
  expect(STOP).toContain('update private.ai_spend_config set enabled = false where id;');
  expect(STOP).toContain("update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1");
  expect(STOP).toMatch(/do \$stop\$[\s\S]*end\s*\$stop\$;/); // one atomic block
  const code = STOP.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  expect(code).not.toMatch(/\b(begin|commit|rollback)\s*;/i); // no transaction control: runs as-is in the SQL Editor or inside a test
  expect(code).not.toMatch(/\b(delete|drop|truncate|grant|revoke)\b/i);
  expect(code).not.toMatch(/enabled\s*=\s*true/i);
});
