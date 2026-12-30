/**
 * Funnel events for Pulzivo's own tracker. One call, no listeners, no batching.
 * Missing or broken tracker must never block signup.
 * Event payloads must stay free of emails, names, passwords, and tokens.
 */

export type ConversionEvent =
  | 'cta_click'
  | 'signup_started'
  | 'signup_form_interact'
  | 'signup_submit'
  | 'signup_error'
  | 'signup_complete'
  | 'login_submit'
  | 'login_error'
  | 'script_installed';

const PII_KEY = /^(email|password|name|firstname|lastname|first_name|last_name|token|mobileno|phone|user)$/i;

export function conversionPayload(data: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (PII_KEY.test(key)) continue;
    if (typeof value === 'string' && value.includes('@')) continue;
    out[key] = value;
  }
  return out;
}

export function trackConversion(name: ConversionEvent, data: Record<string, unknown> = {}): void {
  const tracker = (globalThis as { PulzivoAnalytics?: unknown }).PulzivoAnalytics;
  if (typeof tracker !== 'function') return;
  try {
    tracker('event', name, conversionPayload(data));
  } catch {
    // The page action already happened. Analytics must not throw into it.
  }
}
