import { Component, HostListener, NgZone, OnDestroy } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router, RouterModule } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { TagModule } from 'primeng/tag';
import { DividerModule } from 'primeng/divider';
import { Subscription, timeout } from 'rxjs';
import { AuthService } from '../../services/auth.service';
import { planButtonDisabled, planButtonLabel } from './pricing-cta';
import {
  DisplayCurrency,
  INR_PRICING,
  checkoutCurrencyUrl,
  formatInr,
  indiaCheckoutFromResponse,
  readCurrencyPreference,
  inrAmount,
  inrListPrice,
  inrOfferPercent,
} from './inr-pricing.config';
import { trackConversion } from '../../analytics/conversion';
import { rememberIntentPlan } from '../../analytics/intent-plan';
import { environment } from '../../../environments/environment';
import {
  BillingCycle,
  LaunchOfferState,
  applyLaunchOfferResponse,
  cycleListPrice,
  defaultLaunchOffer,
  discountedAmount,
  formatPlanAmount,
  launchOfferLine,
  launchOfferUrl,
  launchSpotsLabel,
  planPriceLabel,
  yearlyPerMonth,
} from '../../growth/launch-offer';

interface Plan {
  type: string;
  name: string;
  price: number;
  description: string;
  apiKeyLimit: number | string;
  eventLimit: number | string;
  features: string[];
  popular?: boolean;
}

@Component({
  selector: 'app-pricing',
  standalone: true,
  imports: [CommonModule, RouterModule, ButtonModule, CardModule, TagModule, DividerModule],
  templateUrl: './pricing.html',
  styleUrl: './pricing.scss',
})
export class Pricing implements OnDestroy {
  private scrollMilestonesHit = new Set<number>();
  private offerSub: Subscription | null = null;
  private currencySub: Subscription | null = null;
  indiaCheckout = false;

  /** Defaults on. The public offer endpoint can set active=false; failures keep this. */
  launchOffer: LaunchOfferState = defaultLaunchOffer();
  billingCycle: BillingCycle = 'month';
  inrEnabled = INR_PRICING.enabled;
  inrYearlyDiscount = INR_PRICING.yearlyDiscountPercent;
  displayCurrency: DisplayCurrency = 'USD';
  private inrPricing = { formatInr, inrAmount, inrListPrice, inrOfferPercent };
  formatPlanAmount = formatPlanAmount;
  cycleListPrice = cycleListPrice;
  discountedAmount = discountedAmount;
  planPriceLabel = planPriceLabel;
  launchOfferLine = launchOfferLine;
  launchSpotsLabel = launchSpotsLabel;
  yearlyPerMonth = yearlyPerMonth;

  @HostListener('window:scroll')
  onScroll() {
    const scrolled = window.scrollY + window.innerHeight;
    const total = document.documentElement.scrollHeight;
    const pct = Math.round((scrolled / total) * 100);
    for (const milestone of [25, 50, 75, 100]) {
      if (pct >= milestone && !this.scrollMilestonesHit.has(milestone)) {
        this.scrollMilestonesHit.add(milestone);
        this.ngZone.runOutsideAngular(() => {
          if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
            (window as any).PulzivoAnalytics('event', 'scroll_depth', { page: 'pricing', depth: milestone });
          }
        });
      }
    }
  }

  ngOnDestroy() {
    this.offerSub?.unsubscribe();
    this.currencySub?.unsubscribe();
  }

  toggleBillingCycle(): void {
    this.billingCycle = this.billingCycle === 'month' ? 'year' : 'month';
  }

  currentPlan: Plan = {
    type: 'free',
    name: 'Free',
    price: 0,
    description: 'Perfect for testing and small projects',
    apiKeyLimit: 1,
    eventLimit: 10000,
    features: []
  };

  constructor(private authService: AuthService, private meta: Meta, private titleService: Title, private router: Router, private ngZone: NgZone, private http: HttpClient) {

    // Load actual plan from stored user data
    if (this.authService.isAuthenticated()) {
      const userData = this.authService.getUserData();
      if (userData?.plan) {
        const matched = this.plans.find(p => p.type === userData.plan);
        if (matched) this.currentPlan = matched;
      }
    }

    // Funnel: user reached pricing page (strong purchase intent signal)
    if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
      (window as any).PulzivoAnalytics('event', 'pricing_viewed', {
        logged_in: this.authService.isAuthenticated()
      });
    }

    // Match checkout: INR only when the billing API reports this request is in India.
    // A failed lookup stays on USD so the page never shows rupees while checkout charges dollars.
    this.currencySub = this.http.get(checkoutCurrencyUrl(environment.apiUrl)).pipe(timeout(4000)).subscribe({
      next: (body) => {
        this.ngZone.run(() => {
          this.indiaCheckout = this.inrEnabled && indiaCheckoutFromResponse(body);
          const pref = readCurrencyPreference();
          this.displayCurrency = this.indiaCheckout && pref !== 'USD' ? 'INR' : 'USD';
        });
      },
      error: () => {
        this.indiaCheckout = false;
        this.displayCurrency = 'USD';
      },
    });

    // GET {apiUrl}/billing/launch-offer — path must match node-server-api.
    // The page already shows the config default, so a miss or a non-JSON body
    // does not hide the offer or move the layout.
    this.offerSub = this.http.get(launchOfferUrl(environment.apiUrl)).pipe(timeout(4000)).subscribe({
      next: (body) => {
        this.ngZone.run(() => {
          this.launchOffer = applyLaunchOfferResponse(this.launchOffer, body);
        });
      },
      error: () => {},
    });
  }

  get showInr(): boolean {
    return this.inrEnabled && this.displayCurrency === 'INR';
  }

  get showLaunchOffer(): boolean {
    return this.showInr ? this.inrPricing.inrOfferPercent(this.launchOffer) > 0 : this.launchOffer.active;
  }

  setDisplayCurrency(currency: DisplayCurrency): void {
    const next: DisplayCurrency = this.indiaCheckout && currency === 'INR' ? 'INR' : 'USD';
    this.displayCurrency = next;
    try {
      sessionStorage.setItem('pulzivo_display_currency', next);
    } catch {
      // Ignore storage failures.
    }
  }

  inrNumber(planType: string): string {
    return this.inrPricing.formatInr(this.inrPricing.inrAmount(planType, this.billingCycle, this.launchOffer)).substring(1);
  }

  inrLabel(planType: string, cycle: BillingCycle = this.billingCycle, list = false): string {
    const amount = list ? this.inrPricing.inrListPrice(planType, cycle) : this.inrPricing.inrAmount(planType, cycle, this.launchOffer);
    return this.inrPricing.formatInr(amount) + (cycle === 'year' ? '/year' : '/mo');
  }

  inrPlain(planType: string): string {
    return this.inrPricing.formatInr(this.inrPricing.inrListPrice(planType, 'month'));
  }

  inrYearlyPerMonth(planType: string): string {
    return this.inrPricing.formatInr(this.inrPricing.inrAmount(planType, 'year', this.launchOffer) / 12);
  }

  faqAnswer(item: { question: string; answer: string }): string {
    if (!this.showInr) return item.answer;
    if (item.question === 'What is the launch offer?') {
      if (this.showLaunchOffer) {
        return this.launchOffer.percent + '% off the proposed INR prices for the first ' + this.launchOffer.months +
          ' months. Checkout currently charges the existing USD prices.';
      }
      return 'These INR prices are the India prices charged at checkout. The launch discount applies to USD checkout, not to these INR prices. Switch to USD to see the USD checkout prices.';
    }
    if (item.question === 'How does the yearly discount work?') {
      return 'Yearly INR prices are ' + this.inrYearlyDiscount + '% off twelve monthly payments, rounded to the nearest rupee.';
    }
    return item.answer;
  }

  get isLoggedIn(): boolean {
    return this.authService.isAuthenticated();
  }

  readonly faqs = [
    {
      question: 'What does the free plan include?',
      answer:
        'The free plan is 10,000 events a month on one website, with 30 days of retention. It includes page views, clicks, custom events, scroll depth, and Web Vitals (LCP, INP, and CLS).',
    },
    {
      question: 'Do I need a credit card to start?',
      answer:
        'No. The free plan does not ask for a card, and creating an account does not start a paid subscription.',
    },
    {
      question: 'What is the launch offer?',
      answer:
        '50% off your first 12 months, launch offer until we reach 100 users. List prices stay Starter $9, Pro $29, and Enterprise $99 a month. Checkout applies the offer price for those 12 months.',
    },
    {
      question: 'How does the yearly discount work?',
      answer:
        'Yearly billing is 20% off the monthly list price. When the launch offer is on, that discount applies to the yearly amount for the first year.',
    },
    {
      question: 'Can I cancel a paid plan?',
      answer:
        'Yes. You can cancel a paid plan whenever you want. The free plan has no subscription to cancel.',
    },
  ];

  plans: Plan[] = [
    {
      type: 'free',
      name: 'Free',
      price: 0,
      description: 'Perfect for side projects and getting started',
      apiKeyLimit: 1,
      eventLimit: 10000,
      features: [
        '1 Website',
        '10,000 events/month',
        '30-day data retention',
        'Page view tracking',
        'Click tracking',
        'Custom event tracking',
        'Scroll depth',
        'Web Vitals (LCP, INP, CLS)',
        'Basic dashboard',
        'Community support'
      ]
    },
    {
      type: 'starter',
      name: 'Starter',
      price: 9,
      description: 'For creators and small sites ready to grow',
      apiKeyLimit: 2,
      eventLimit: 100000,
      features: [
        '2 Websites',
        '100,000 events/month',
        '6-month data retention',
        'Auto click & scroll tracking',
        'Entry & exit page tracking',
        'Session & bounce rate analytics',
        'Unique visitor tracking',
        'Geographic analytics',
        'UTM & attribution tracking',
        'Email support'
      ]
    },
    {
      type: 'pro',
      name: 'Pro',
      price: 29,
      description: 'Full analytics suite for growing businesses',
      apiKeyLimit: 5,
      eventLimit: 500000,
      popular: true,
      features: [
        '5 Websites',
        '500,000 events/month',
        '12-month data retention',
        'Auto impression & click tracking',
        'Scroll depth & engagement',
        'Entry & exit page tracking',
        'Session & bounce rate analytics',
        'Unique visitor tracking',
        'Geographic analytics',
        'Element visibility tracking',
        'Performance metrics',
        'Error & crash tracking',
        'UTM & attribution tracking',
        'Traffic source & referrer data',
        'Identify signed-in users (opt-in, IDs you supply)',
        'Custom exports (CSV)',
        'Email support'
      ]
    },
    {
      type: 'enterprise',
      name: 'Enterprise',
      price: 99,
      description: 'For large organizations with advanced needs',
      apiKeyLimit: 'unlimited',
      eventLimit: 'unlimited',
      features: [
        'Unlimited websites',
        'Unlimited events',
        '24-month data retention',
        'Form tracking & abandonment',
        'Rage click & dead click detection',
        'Resource timing monitoring',
        'Heatmap data collection',
        'Client Hints (browser & OS detection)',
        'Tooltip & UX confusion insights',
        'API access (read data)',
        'Custom exports (CSV/JSON)',
        'Priority support',
        'SLA guarantee',
        'Dedicated account manager'
      ]
    }
  ];

  isCurrentPlan(plan: Plan): boolean {
    return this.isLoggedIn && plan.type === this.currentPlan.type;
  }

  private ctaInput(plan: Plan) {
    return {
      loggedIn: this.isLoggedIn,
      planType: plan.type,
      planPrice: plan.price,
      currentPlanType: this.currentPlan.type,
      currentPlanPrice: this.currentPlan.price,
    };
  }

  planCtaLabel(plan: Plan): string {
    return planButtonLabel(this.ctaInput(plan));
  }

  planCtaDisabled(plan: Plan): boolean {
    return planButtonDisabled(this.ctaInput(plan));
  }

  getPlanLimitDisplay(limit: number | string): string {
    if (limit === 'unlimited') return '∞';
    if (typeof limit === 'number' && limit >= 1000) {
      return `${(limit / 1000).toLocaleString()}K`;
    }
    return limit.toString();
  }

  selectPlan(plan: Plan): void {
    if (!this.authService.isAuthenticated()) {
      rememberIntentPlan(plan.type);
      trackConversion('cta_click', { location: 'pricing', plan: plan.type });
      this.router.navigate(['/signup'], { queryParams: { plan: plan.type } });
      return;
    }

    // Track which plan the user clicked — key intent signal
    if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
      (window as any).PulzivoAnalytics('event', 'plan_selected', {
        plan: plan.type,
        price: plan.price,
        is_upgrade: plan.price > this.currentPlan.price
      });
    }

    this.router.navigate(['/dashboard/plans'], { queryParams: { plan: plan.type } });
  }

  getSavingsText(plan: Plan): string {
    if (plan.price > this.currentPlan.price) {
      const savings = ((plan.eventLimit as number) / (this.currentPlan.eventLimit as number) * 100).toFixed(0);
      return `${savings}x more events`;
    }
    return '';
  }

  getAllFeatures(): string[] {
    const allFeatures = new Set<string>();
    this.plans.forEach(plan => {
      plan.features.forEach(feature => allFeatures.add(feature));
    });
    return Array.from(allFeatures);
  }

  getKeyFeatures(plan: Plan): string[] {
    switch (plan.type) {
      case 'free':
        return ['Page view tracking', 'Click tracking', 'Web Vitals (LCP, INP, CLS)', 'Scroll depth', '30-day data retention'];
      case 'starter':
        return ['Auto click & scroll tracking', 'Session & bounce rate analytics', 'Unique visitor tracking', 'Geographic analytics', 'UTM & attribution tracking'];
      case 'pro':
        return ['Performance metrics', 'Identify signed-in users (opt-in, IDs you supply)', 'Element visibility tracking', 'Entry & exit page tracking', 'Custom exports (CSV)'];
      case 'enterprise':
        return ['Form tracking & abandonment', 'Rage/dead click detection', 'Unlimited websites & events', 'Tooltip & UX confusion insights', 'Client Hints (browser & OS)', 'Priority support'];
      default:
        return plan.features.slice(0, 5);
    }
  }

  getPreviousPlanName(plan: Plan): string {
    const index = this.plans.findIndex(p => p.type === plan.type);
    return index > 0 ? this.plans[index - 1].name : '';
  }

  scrollTo(id: string): void {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  }

  // ── Comparison table ──────────────────────────────────────────────────────
  comparisonCategories: { name: string; rows: { feature: string; [key: string]: string | boolean }[] }[] = [
    {
      name: 'Limits',
      rows: [
        { feature: 'Websites',         free: '1',          starter: '2',          pro: '5',           enterprise: 'Unlimited' },
        { feature: 'Events / month',   free: '10,000',     starter: '100,000',    pro: '500,000',     enterprise: 'Unlimited' },
        { feature: 'Data retention',   free: '30 days',    starter: '6 months',   pro: '12 months',   enterprise: '24 months' },
      ]
    },
    {
      name: 'Core Tracking',
      rows: [
        { feature: 'Page views',             free: true, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Click tracking',         free: true, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Custom events',          free: true, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Auto click tracking',    free: false, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Scroll depth',           free: true,  starter: true,  pro: true,  enterprise: true  },
        { feature: 'Web Vitals (LCP, INP, CLS)', free: true, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Session analytics',      free: false, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Unique visitors',        free: false, starter: true,  pro: true,  enterprise: true  },
      ]
    },
    {
      name: 'Advanced Analytics',
      rows: [
        { feature: 'Entry & exit pages',      free: false, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Geographic analytics',     free: false, starter: true,  pro: true,  enterprise: true  },
        { feature: 'UTM & attribution',        free: false, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Performance metrics',      free: false, starter: false, pro: true,  enterprise: true  },
        { feature: 'Error & crash tracking',   free: false, starter: false, pro: true,  enterprise: true  },
        { feature: 'Identify signed-in users (opt-in, IDs you supply)',   free: false, starter: false, pro: true,  enterprise: true  },
        { feature: 'Element visibility',       free: false, starter: false, pro: true,  enterprise: true  },
        { feature: 'Custom exports (CSV)',     free: false, starter: false, pro: true,  enterprise: true  },
      ]
    },
    {
      name: 'Enterprise Features',
      rows: [
        { feature: 'Form tracking & abandonment',   free: false, starter: false, pro: false, enterprise: true },
        { feature: 'Rage & dead click detection',    free: false, starter: false, pro: false, enterprise: true },
        { feature: 'Heatmap data collection',        free: false, starter: false, pro: false, enterprise: true },
        { feature: 'Client Hints (browser & OS)',    free: false, starter: false, pro: false, enterprise: true },
        { feature: 'Tooltip & UX confusion insights',free: false, starter: false, pro: false, enterprise: true },
        { feature: 'Custom exports (CSV/JSON)',      free: false, starter: false, pro: false, enterprise: true },
        { feature: 'API access (read data)',         free: false, starter: false, pro: false, enterprise: true },
      ]
    },
    {
      name: 'Support',
      rows: [
        { feature: 'Community support',       free: true,  starter: true,  pro: true,  enterprise: true  },
        { feature: 'Email support',            free: false, starter: true,  pro: true,  enterprise: true  },
        { feature: 'Priority support',         free: false, starter: false, pro: false, enterprise: true  },
        { feature: 'SLA guarantee',            free: false, starter: false, pro: false, enterprise: true  },
        { feature: 'Dedicated account manager',free: false, starter: false, pro: false, enterprise: true  },
      ]
    }
  ];
}
