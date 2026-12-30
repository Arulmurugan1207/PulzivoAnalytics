import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authResponseHasToken, noteAuthResponse } from './auth-console.ts';

const dir = dirname(fileURLToPath(import.meta.url));

function spyConsole() {
  const lines: string[] = [];
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
    debug: console.debug,
  };
  const capture = (...args: unknown[]) => {
    lines.push(args.map((arg) => {
      try { return typeof arg === 'string' ? arg : JSON.stringify(arg); }
      catch { return String(arg); }
    }).join(' '));
  };
  console.log = capture;
  console.warn = capture;
  console.error = capture;
  console.info = capture;
  console.debug = capture;
  return {
    lines,
    restore() {
      console.log = original.log;
      console.warn = original.warn;
      console.error = original.error;
      console.info = original.info;
      console.debug = original.debug;
    },
  };
}

test('signup and signin responses with a session token are not written to the console', () => {
  const spy = spyConsole();
  const response = {
    status: 200,
    message: 'ok',
    user: {
      email: 'ada@pulzivo.com',
      firstname: 'Ada',
      token: 'session-token-secret',
    },
  };
  try {
    assert.equal(authResponseHasToken(response), true);
    noteAuthResponse('signup', response);
    noteAuthResponse('signin', response);
    const dumped = spy.lines.join('\n');
    assert.equal(dumped.includes('session-token-secret'), false);
    assert.equal(dumped.includes('ada@pulzivo.com'), false);
    assert.equal(dumped.includes('Signup response'), false);
    assert.equal(dumped.includes('Signin response'), false);
  } finally {
    spy.restore();
  }
});

test('auth, app, and dashboard sources do not log tokens, emails, or API keys', () => {
  const files = [
    'auth-console.ts',
    '../services/auth.service.ts',
    '../app.ts',
    '../pages/dashboard/overview/overview.ts',
    '../services/api-key-management.service.ts',
    '../components/modals/sign-up/sign-up.ts',
    '../components/modals/sign-in/sign-in.ts',
    '../pages/auth/sign-in-page.ts',
  ];
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8');
    assert.doesNotMatch(text, /console\.log\(\s*['"]Signup response/);
    assert.doesNotMatch(text, /console\.log\(\s*['"]Signin response/);
    assert.doesNotMatch(text, /console\.log\(\s*['"]User data:/);
    assert.doesNotMatch(text, /console\.log\([^)]*apiKey/);
    assert.doesNotMatch(text, /Loading user data/);
  }
});
