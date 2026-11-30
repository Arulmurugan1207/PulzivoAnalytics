/**
 * Sitewide launch-offer bar. The sentence is the public offer:
 * 50% off any paid plan for 12 months, for the first 100 users.
 * spotsRemaining is never shown. A failed storage read keeps the bar visible.
 * Defaults match LAUNCH_OFFER_PERCENT / MONTHS / USER_CAP. Kept literal so this
 * file loads under node:test without a TypeScript path extension.
 */

export const OFFER_BAR_DISMISS_KEY = 'pulz_offer_bar_dismissed_v1';

/** Auth and app shells. Marketing pages (home, pricing, docs, blog, guides) stay on. */
export const OFFER_BAR_HIDDEN_PREFIXES = [
  '/login',
  '/signin',
  '/signup',
  '/register',
  '/reset-password',
  '/dashboard',
  '/demo',
  '/share',
] as const;

export function offerBarSentence(percent = 50, months = 12, userCap = 100): string {
  return `Launch offer: ${percent}% off any paid plan for ${months} months, for the first ${userCap} users.`;
}

export function offerBarHiddenPath(url: string): boolean {
  const raw = (url || '/').split('?')[0].split('#')[0];
  const stripped = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
  const path = stripped.startsWith('/') ? stripped : `/${stripped || ''}`;
  const normalized = path || '/';
  return OFFER_BAR_HIDDEN_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

export function readOfferBarDismissed(storage?: Pick<Storage, 'getItem'> | null): boolean {
  const store = storage === undefined ? browserStorage() : storage;
  if (!store) return false;
  try {
    return store.getItem(OFFER_BAR_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeOfferBarDismissed(storage?: Pick<Storage, 'setItem'> | null): void {
  const store = storage === undefined ? browserStorage() : storage;
  if (!store) return;
  try {
    store.setItem(OFFER_BAR_DISMISS_KEY, '1');
  } catch {
    // Private mode and blocked storage still hide the bar for this view.
  }
}

/** `offer-bar-off` hides the bar and drops --offer-bar-h. Absent, the bar stays open. */
export function setOfferBarOpen(open: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('offer-bar-off', !open);
}

function browserStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}
