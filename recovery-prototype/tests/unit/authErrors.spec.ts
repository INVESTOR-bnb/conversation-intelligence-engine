// Sign-in error messages: a wrong password, a server outage and a missing connection must read differently.
// Errors are built with the real supabase-js classes, so the test follows the library's own classification.
import { expect, test } from '@playwright/test';
import { AuthApiError, AuthRetryableFetchError, AuthUnknownError } from '@supabase/supabase-js';
import { friendlyAuthError } from '../../src/live/auth';

const OFFLINE = 'Could not reach the server. Check your connection and try again.';
const DOWN = 'The sign-in service is temporarily unavailable. Please try again in a few minutes.';

test('a wrong password or unknown account is "incorrect", never a network error', () => {
  expect(friendlyAuthError(new AuthApiError('Invalid login credentials', 400, 'invalid_credentials'))).toBe('Email or password is incorrect.');
  expect(friendlyAuthError(new AuthApiError('Email not confirmed', 400, 'email_not_confirmed'))).toContain('not been confirmed');
  expect(friendlyAuthError(new AuthApiError('Too many', 429, 'over_request_rate_limit'))).toContain('Too many attempts');
});

test('no response at all (status 0: offline, DNS, TLS, blocked domain) is a connection problem', () => {
  expect(friendlyAuthError(new AuthRetryableFetchError('Failed to fetch', 0))).toBe(OFFLINE);
  expect(friendlyAuthError(new TypeError('Failed to fetch'))).toBe(OFFLINE);
});

test('a server error from the auth service (500-530, e.g. a paused or failing project) is NOT blamed on the user\'s connection', () => {
  for (const status of [500, 502, 503, 504, 520, 522, 530]) {
    expect(friendlyAuthError(new AuthRetryableFetchError(`HTTP ${status}`, status)), String(status)).toBe(DOWN);
  }
});

test('anything else stays generic', () => {
  expect(friendlyAuthError(new AuthUnknownError('Unexpected token <', null))).toBe('Something went wrong. Please try again.');
  expect(friendlyAuthError(null)).toBe('Something went wrong. Please try again.');
});
