import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { conversionPayload, trackConversion } from './conversion.ts';
import { normalizePlan, rememberIntentPlan, readIntentPlan, INTENT_PLAN_KEY } from './intent-plan.ts';

const dir = dirname(fileURLToPath(import.meta.url));

test('cta_click is sent with a location and a missing tracker is a no-op', () => {
  const calls: unknown[][] = [];
  (globalThis as { PulzivoAnalytics?: (...args: unknown[]) => void }).PulzivoAnalytics = (...args) => {
    calls.push(args);
  };
  trackConversion('cta_click', { location: 'hero' });
  assert.deepEqual(calls, [['event', 'cta_click', { location: 'hero' }]]);

  delete (globalThis as { PulzivoAnalytics?: unknown }).PulzivoAnalytics;
  assert.doesNotThrow(() => trackConversion('signup_started'));
});

test('a throwing tracker does not escape into the page', () => {
  (globalThis as { PulzivoAnalytics?: () => void }).PulzivoAnalytics = () => {
    throw new Error('tracker down');
  };
  assert.doesNotThrow(() => trackConversion('signup_complete', { method: 'email' }));
  delete (globalThis as { PulzivoAnalytics?: unknown }).PulzivoAnalytics;
});

test('conversion payloads drop emails, names, passwords, and tokens', () => {
  assert.deepEqual(
    conversionPayload({
      plan: 'free',
      email: 'ada@pulzivo.com',
      password: 'secret',
      name: 'Ada',
      token: 'abc',
      reason: '409',
    }),
    { plan: 'free', reason: '409' },
  );
});

test('signup funnel events fire in order and carry no PII', () => {
  const calls: unknown[][] = [];
  (globalThis as { PulzivoAnalytics?: (...args: unknown[]) => void }).PulzivoAnalytics = (...args) => {
    calls.push(args);
  };
  trackConversion('signup_started', { location: 'signup', plan: 'free' });
  trackConversion('signup_form_interact');
  trackConversion('signup_submit', { plan: 'free' });
  trackConversion('signup_error', { reason: 'email', email: 'ada@pulzivo.com' });
  trackConversion('signup_submit', { plan: 'free' });
  trackConversion('signup_complete', { method: 'email', plan: 'free' });
  assert.deepEqual(calls.map((call) => call[1]), [
    'signup_started',
    'signup_form_interact',
    'signup_submit',
    'signup_error',
    'signup_submit',
    'signup_complete',
  ]);
  for (const call of calls) {
    const payload = JSON.stringify(call[2] ?? {});
    assert.equal(payload.includes('@'), false);
    assert.equal(payload.includes('password'), false);
    assert.equal(payload.includes('Ada'), false);
  }
  delete (globalThis as { PulzivoAnalytics?: unknown }).PulzivoAnalytics;
});

test('signup dialog source uses the canonical start event and the new funnel steps', () => {
  const source = readFileSync(join(dir, '../components/modals/sign-up/sign-up.ts'), 'utf8');
  const started = source.indexOf("trackConversion('signup_started'");
  const interact = source.indexOf("trackConversion('signup_form_interact'");
  const submit = source.indexOf("trackConversion('signup_submit'");
  const error = source.indexOf("trackConversion('signup_error'");
  const complete = source.indexOf("trackConversion('signup_complete'");
  assert.ok(started >= 0 && interact > started && submit > interact && error > submit && complete > error);
  assert.doesNotMatch(source, /signup_start'/);
  assert.match(source, /signup_complete/);
});

test('only real plan ids are remembered', () => {
  const store = new Map<string, string>();
  const memory = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  Object.defineProperty(globalThis, 'sessionStorage', { value: memory, configurable: true });

  assert.equal(normalizePlan(' Pro '), 'pro');
  assert.equal(normalizePlan('founder'), null);
  assert.equal(rememberIntentPlan('starter'), 'starter');
  assert.equal(readIntentPlan(), 'starter');
  assert.equal(store.get(INTENT_PLAN_KEY), 'starter');
  assert.equal(rememberIntentPlan(''), null);
  assert.equal(readIntentPlan(), 'starter');
});
