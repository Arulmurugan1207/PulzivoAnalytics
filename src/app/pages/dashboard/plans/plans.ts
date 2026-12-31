import { Component, OnInit, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { TagModule } from 'primeng/tag';
import { DialogModule } from 'primeng/dialog';
import { MessageService } from 'primeng/api';
import { ToastModule } from 'primeng/toast';
import { AuthService } from '../../../services/auth.service';
import { HttpClient } from '@angular/common/http';
import { timeout } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { normalizePlan } from '../../../analytics/intent-plan';
import { isFreePlan } from '../../../growth/usage.logic';
import { FounderOfferComponent } from '../../../growth/founder-offer';
import {
  INR_PRICING,
  checkoutCurrencyUrl,
  formatInr,
  indiaCheckoutFromResponse,
  inrListPrice,
  readCurrencyPreference,
  writeCurrencyPreference,
} from '../../pricing/inr-pricing.config';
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
} from '../../../growth/launch-offer';

interface Plan {
  type: 'free' | 'starter' | 'pro' | 'enterprise';
  name: string;
  price: number;
  billingCycle: 'month' | 'year';
  description: string;
  apiKeyLimit: number | string;
  eventLimit: number | string;
  features: string[];
  popular?: boolean;
  currentPlan?: boolean;
}

@Component({
  selector: 'app-dashboard-plans',
  standalone: true,
  imports: [
    CommonModule,
    ButtonModule,
    CardModule,
    TagModule,
    DialogModule,
    ToastModule,
    FounderOfferComponent,
  ],
  providers: [MessageService],
  templateUrl: './plans.html',
  styleUrl: './plans.scss',
})
export class DashboardPlans implements OnInit {
  readonly isFreePlan = isFreePlan;
  currentPlan = signal<'free' | 'starter' | 'pro' | 'enterprise'>('free');
  billingCycle = signal<BillingCycle>('month');
  /** On by default. GET /billing/launch-offer may set active=false. Failures keep the default. */
  launchOffer = signal<LaunchOfferState>(defaultLaunchOffer());
  launchOfferLine = launchOfferLine;
  launchSpotsLabel = launchSpotsLabel;
  showConfirmDialog = signal(false);
  showUpgradeComingSoon = signal(false);
  upgradeIntentPlan: Plan | null = null;
  selectedPlan: Plan | null = null;
  loading = signal(false);
  user: any = null;
  scheduledDowngrade = signal<{ plan: string; cancelAt: string } | null>(null);

  plans: Plan[] = [
    {
      type: 'free',
      name: 'Free',
      price: 0,
      billingCycle: 'month',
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
      billingCycle: 'month',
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
      billingCycle: 'month',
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
        'User identity tracking',
        'Custom exports (CSV)',
        'Email support'
      ]
    },
    {
      type: 'enterprise',
      name: 'Enterprise',
      price: 99,
      billingCycle: 'month',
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

  constructor(
    private authService: AuthService,
    private http: HttpClient,
    private messageService: MessageService,
    private route: ActivatedRoute,
  ) {}

  indiaCheckout = signal(false);
  displayCurrency = signal<'USD' | 'INR'>('USD');

  get showInr(): boolean {
    return INR_PRICING.enabled && this.indiaCheckout() && this.displayCurrency() === 'INR';
  }

  setDisplayCurrency(currency: 'USD' | 'INR'): void {
    const next = this.indiaCheckout() && currency === 'INR' ? 'INR' : 'USD';
    this.displayCurrency.set(next);
    writeCurrencyPreference(next);
  }

  inrPriceLabel(plan: Plan): string {
    if (plan.price === 0) return 'Free';
    return formatInr(inrListPrice(plan.type, this.billingCycle()));
  }

  checkoutCurrency(): 'usd' | 'inr' {
    return this.showInr ? 'inr' : 'usd';
  }

  loadCheckoutCurrency(): void {
    this.http.get(checkoutCurrencyUrl(environment.apiUrl)).pipe(timeout(4000)).subscribe({
      next: (body) => {
        const india = INR_PRICING.enabled && indiaCheckoutFromResponse(body);
        this.indiaCheckout.set(india);
        const pref = readCurrencyPreference();
        this.displayCurrency.set(india && pref !== 'USD' ? 'INR' : 'USD');
      },
      error: () => {
        this.indiaCheckout.set(false);
        this.displayCurrency.set('USD');
      },
    });
  }

  ngOnInit() {
    this.loadCurrentPlan();
    this.loadLaunchOffer();
    this.loadCheckoutCurrency();
    const requested = normalizePlan(this.route.snapshot.queryParamMap.get('plan'));
    if (!requested) return;
    const plan = this.plans.find(p => p.type === requested);
    if (plan && plan.type !== this.currentPlan() && this.canUpgrade(plan)) {
      this.selectPlan(plan);
    }
  }

  loadCurrentPlan() {
    this.user = this.authService.getUserData();
    if (this.user && this.user.plan) {
      this.currentPlan.set(this.user.plan);

      // Only show scheduledDowngrade if it's for a *lower* plan than current
      // (i.e. cancel-to-free). If the user has since upgraded, discard the stale flag.
      const sd = this.user.scheduledDowngrade;
      const planHierarchy: Record<string, number> = { free: 0, starter: 1, pro: 2, enterprise: 3 };
      const isStale = sd && (planHierarchy[sd.plan] ?? 0) >= (planHierarchy[this.user.plan] ?? 0);
      if (isStale) {
        // Clear stale flag from localStorage too
        const stored = JSON.parse(localStorage.getItem('userData') || '{}');
        if (stored.user) { delete stored.user.scheduledDowngrade; localStorage.setItem('userData', JSON.stringify(stored)); }
        this.scheduledDowngrade.set(null);
      } else {
        this.scheduledDowngrade.set(sd || null);
      }

      // Mark current plan in the plans array
      this.plans = this.plans.map(plan => ({
        ...plan,
        currentPlan: plan.type === this.user.plan
      }));
    }
  }

  toggleBillingCycle() {
    const newCycle = this.billingCycle() === 'month' ? 'year' : 'month';
    this.billingCycle.set(newCycle);
    // Keep plan.price as the monthly catalog amount. Yearly and the launch
    // percent are applied once in cycleListPrice / discountedAmount.
    this.plans = this.plans.map(plan => ({
      ...plan,
      billingCycle: newCycle,
    }));
  }

  /** Catalog monthly price. The billing toggle must not overwrite this. */
  listAmount(plan: Plan): string {
    return formatPlanAmount(cycleListPrice(plan.price, this.billingCycle()));
  }

  saleAmount(plan: Plan): string {
    const list = cycleListPrice(plan.price, this.billingCycle());
    return formatPlanAmount(discountedAmount(list, this.launchOffer().percent));
  }

  yearlyEquiv(plan: Plan): string {
    const percent = this.launchOffer().active ? this.launchOffer().percent : null;
    return formatPlanAmount(yearlyPerMonth(plan.price, percent));
  }

  listLabel(type: string): string {
    return planPriceLabel(this.catalogMonthly(type), this.billingCycle(), null);
  }

  saleLabel(type: string): string {
    return planPriceLabel(this.catalogMonthly(type), this.billingCycle(), this.launchOffer().percent);
  }

  private catalogMonthly(type: string): number {
    return this.plans.find((plan) => plan.type === type)?.price ?? 0;
  }

  private loadLaunchOffer() {
    // Path must match node-server-api: GET {apiUrl}/billing/launch-offer
    this.http.get(launchOfferUrl(environment.apiUrl)).pipe(timeout(4000)).subscribe({
      next: (body) => this.launchOffer.set(applyLaunchOfferResponse(this.launchOffer(), body)),
      error: () => {},
    });
  }

  getPlanPrice(plan: Plan): string {
    if (plan.price === 0) return 'Free';
    if (this.showInr) {
      const period = this.billingCycle() === 'year' ? 'year' : 'mo';
      return this.inrPriceLabel(plan) + ' INR/' + period;
    }
    const cycle = this.billingCycle();
    const list = cycleListPrice(plan.price, cycle);
    const amount = this.launchOffer().active ? discountedAmount(list, this.launchOffer().percent) : list;
    const period = cycle === 'year' ? 'year' : 'mo';
    return `$${formatPlanAmount(amount)} USD/${period}`;
  }

  canUpgrade(plan: Plan): boolean {
    const planHierarchy = { free: 0, starter: 1, pro: 2, enterprise: 3 };
    return planHierarchy[plan.type] > planHierarchy[this.currentPlan()];
  }

  canDowngrade(plan: Plan): boolean {
    const planHierarchy = { free: 0, starter: 1, pro: 2, enterprise: 3 };
    return planHierarchy[plan.type] < planHierarchy[this.currentPlan()];
  }

  selectPlan(plan: Plan) {
    if (plan.type === this.currentPlan()) {
      this.messageService.add({
        severity: 'info',
        summary: 'Current Plan',
        detail: 'This is your current plan'
      });
      return;
    }

    // Upgrades → show confirmation popup first
    if (this.canUpgrade(plan)) {
      this.selectedPlan = plan;
      this.showConfirmDialog.set(true);
      return;
    }

    if (this.scheduledDowngrade()) {
      this.messageService.add({
        severity: 'info',
        summary: 'Cancellation Scheduled',
        detail: 'You already have a cancellation scheduled. Contact support to make further changes.'
      });
      return;
    }

    this.selectedPlan = plan;
    this.showConfirmDialog.set(true);
  }

  dmOnX() {
    try {
      if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
        (window as any).PulzivoAnalytics('event', 'upgrade_dm_x_clicked', {
          from_plan: this.currentPlan(),
          to_plan: this.upgradeIntentPlan?.type ?? 'unknown'
        });
      }
    } catch (_) {}
    window.open('https://x.com/i/chat', '_blank', 'noopener');
  }

  confirmPlanChange() {
    if (!this.selectedPlan) return;
    this.loading.set(true);

    // Upgrade → fire analytics then redirect to Stripe Checkout
    if (this.canUpgrade(this.selectedPlan)) {
      try {
        if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
          (window as any).PulzivoAnalytics('event', 'upgrade_intent', {
            from_plan: this.currentPlan(),
            to_plan: this.selectedPlan.type,
            billing_cycle: this.billingCycle()
          });
        }
      } catch (_) {}

      this.http.post<{ url: string }>(`${environment.apiUrl}/billing/create-checkout-session`, {
        plan: this.selectedPlan.type,
        cycle: this.billingCycle(),
        userId: this.user._id,
        email: this.user.email,
        currency: this.checkoutCurrency(),
        // Leave promo off. The API auto-applies the launch discount, and
        // Checkout hides the promotion-code box when a discount is already
        // attached. Omitting a code keeps allow_promotion_codes.
      }).subscribe({
        next: ({ url }) => {
          window.location.href = url;
        },
        error: (error) => {
          this.loading.set(false);
          // 402 means past_due — backend sends a portalUrl to fix payment first
          if (error.status === 402 && error.error?.portalUrl) {
            this.showConfirmDialog.set(false);
            this.messageService.add({
              severity: 'warn',
              summary: 'Payment Issue',
              detail: 'Your payment is past due. Redirecting to fix your card...',
              life: 3000
            });
            setTimeout(() => { window.location.href = error.error.portalUrl; }, 3000);
            return;
          }
          this.messageService.add({
            severity: 'error',
            summary: 'Checkout Error',
            detail: error.error?.message || 'Unable to start checkout. Please try again.'
          });
        }
      });
      return;
    }

    this.http.post<any>(`${environment.apiUrl}/billing/change-subscription`, {
      userId: this.user._id,
      plan: this.selectedPlan.type,
      cycle: this.billingCycle(),
    }).subscribe({
      next: (response) => {
        this.loading.set(false);
        this.showConfirmDialog.set(false);

        const storedData = JSON.parse(localStorage.getItem('userData') || '{}');

        if (response.scheduledDowngrade) {
          // Cancel at period end — user stays on current plan until then
          this.scheduledDowngrade.set(response.scheduledDowngrade);
          if (storedData.user) storedData.user.scheduledDowngrade = response.scheduledDowngrade;
          localStorage.setItem('userData', JSON.stringify(storedData));

          const cancelDate = new Date(response.scheduledDowngrade.cancelAt)
            .toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
          this.messageService.add({
            severity: 'info',
            summary: 'Cancellation Scheduled',
            detail: `Your plan will cancel on ${cancelDate}. You keep full access until then.`,
          });
        } else {
          // Immediate change (paid→paid downgrade or no-sub free)
          this.authService.updateUserData({ plan: response.plan, billingCycle: response.billingCycle });
          this.currentPlan.set(response.plan);
          this.plans = this.plans.map(p => ({ ...p, currentPlan: p.type === response.plan }));
          if (storedData.user) {
            storedData.user.plan = response.plan;
            delete storedData.user.scheduledDowngrade;
          }
          localStorage.setItem('userData', JSON.stringify(storedData));

          const planName = response.plan.charAt(0).toUpperCase() + response.plan.slice(1);
          this.messageService.add({
            severity: 'success',
            summary: 'Plan Updated',
            detail: `You've been moved to the ${planName} plan.`,
          });
        }

        this.selectedPlan = null;
      },
      error: (error) => {
        this.loading.set(false);
        this.messageService.add({
          severity: 'error',
          summary: 'Downgrade Failed',
          detail: error.error?.error || 'Failed to process downgrade. Please try again.',
        });
      },
    });
  }

  cancelPlanChange() {
    this.showConfirmDialog.set(false);
    this.selectedPlan = null;
  }

  getButtonLabel(plan: Plan): string {
    if (plan.currentPlan) return 'Current Plan';
    if (this.canUpgrade(plan)) return this.loading() ? 'Redirecting...' : 'Upgrade Now';
    if (this.scheduledDowngrade()?.plan === plan.type) return 'Cancellation Scheduled';
    if (this.canDowngrade(plan)) return 'Downgrade';
    return 'Current Plan';
  }

  getButtonSeverity(plan: Plan): 'secondary' | 'success' | 'warn' | 'danger' | 'info' | 'contrast' | undefined {
    if (plan.currentPlan) return 'secondary';
    if (this.canUpgrade(plan)) return 'success';
    return 'secondary';
  }

  isPlanDisabled(plan: Plan): boolean {
    if (plan.currentPlan) return true;
    if (this.canUpgrade(plan)) return this.loading();
    if (this.scheduledDowngrade()) return true;
    return false;
  }

  // ── Comparison table ──────────────────────────────────────────────────────
  showComparisonTable = signal(false);

  comparisonCategories = [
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
        { feature: 'User identity tracking',   free: false, starter: false, pro: true,  enterprise: true  },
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
