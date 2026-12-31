/**
 * India pricing. INR is shown only when the billing API says this request is in India,
 * so the displayed currency matches checkout. Edit the values below to change INR prices.
 * Set enabled to false to show only USD.
 */
const INR_PRICING = {
  enabled: true,
  autoDetectIndia: true,
  indiaTimeZones: ['Asia/Kolkata', 'Asia/Calcutta'],
  monthly: {
    starter: 299,
    pro: 899,
    enterprise: 2999,
  } as Record<string, number>,
  yearlyDiscountPercent: 20,
  /** The India prices are already localized, so the launch discount is not stacked by default. */
  applyLaunchOffer: false,
};

type DisplayCurrency = 'USD' | 'INR';

function currencyForTimeZone(timeZone: string | undefined | null): DisplayCurrency {
  if (!INR_PRICING.enabled || !INR_PRICING.autoDetectIndia || !timeZone) return 'USD';
  return INR_PRICING.indiaTimeZones.includes(timeZone) ? 'INR' : 'USD';
}

function inrOfferPercent(offer: { active: boolean; percent: number }): number {
  if (!INR_PRICING.applyLaunchOffer || !offer.active) return 0;
  if (!Number.isFinite(offer.percent) || offer.percent <= 0) return 0;
  return Math.min(100, offer.percent);
}

function inrListPrice(planType: string, cycle: 'month' | 'year'): number {
  const monthly = INR_PRICING.monthly[planType];
  if (!Number.isFinite(monthly) || monthly <= 0) return 0;
  if (cycle === 'year') {
    return Math.round(monthly * 12 * (1 - INR_PRICING.yearlyDiscountPercent / 100));
  }
  return monthly;
}

function formatInr(amount: number): string {
  const value = Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
  return '₹' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value);
}

function inrAmount(
  planType: string,
  cycle: 'month' | 'year',
  offer: { active: boolean; percent: number },
): number {
  const list = inrListPrice(planType, cycle);
  return Math.round(list * (1 - inrOfferPercent(offer) / 100) * 100) / 100;
}

export { INR_PRICING, type DisplayCurrency, currencyForTimeZone, inrOfferPercent, inrListPrice, formatInr, inrAmount };

const CHECKOUT_CURRENCY_PATH = '/billing/checkout-currency';
const CURRENCY_PREF_KEY = 'pulzivo_display_currency';

function checkoutCurrencyUrl(apiBase: string): string {
  return String(apiBase || '').replace(/\/$/, '') + CHECKOUT_CURRENCY_PATH;
}

function readCurrencyPreference(): DisplayCurrency | null {
  try {
    const value = sessionStorage.getItem(CURRENCY_PREF_KEY);
    if (value === 'USD' || value === 'INR') return value;
  } catch {
    return null;
  }
  return null;
}

function writeCurrencyPreference(currency: DisplayCurrency): void {
  try {
    sessionStorage.setItem(CURRENCY_PREF_KEY, currency);
  } catch {
    // Ignore storage failures. The current page still switches currency.
  }
}

function indiaCheckoutFromResponse(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const raw = body as { inrAvailable?: unknown; currency?: unknown };
  return raw.inrAvailable === true || raw.currency === 'inr';
}

export {
  CHECKOUT_CURRENCY_PATH,
  checkoutCurrencyUrl,
  readCurrencyPreference,
  writeCurrencyPreference,
  indiaCheckoutFromResponse,
};
