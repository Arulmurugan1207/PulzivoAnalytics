/**
 * Proposed India pricing. Display only: every checkout still uses the existing USD prices.
 * Edit the values below to set the final INR prices. Set enabled to false to show only USD.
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
