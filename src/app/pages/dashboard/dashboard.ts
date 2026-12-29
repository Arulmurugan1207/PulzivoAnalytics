import { Component, OnInit, OnDestroy, HostListener, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, ActivatedRoute, RouterOutlet, RouterLink, RouterLinkActive, NavigationEnd } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { MenuItem } from 'primeng/api';
import { MenuModule } from 'primeng/menu';
import { ButtonModule } from 'primeng/button';
import { AvatarModule } from 'primeng/avatar';
import { RippleModule } from 'primeng/ripple';
import { SelectModule } from 'primeng/select';
import { BehaviorSubject, Subscription } from 'rxjs';
import { filter } from 'rxjs/operators';
import { AuthService } from '../../services/auth.service';
import { DemoService } from '../../services/demo.service';
import { ApiKeysService, ApiKey } from '../../services/api-keys.service';
import { DateRange } from '../../services/analytics-data.service';
import { trackConversion } from '../../analytics/conversion';
import { InstallStatusService } from '../../growth/install-status.service';
import { UsageService } from '../../growth/usage.service';
import { UpgradePromptComponent } from '../../growth/upgrade-prompt';
import { FOUNDER_OFFER, formatPeriodEnd, isFreePlan, proBenefitLines, usageLevel, PRO_PLAN_BENEFITS } from '../../growth/usage.logic';
import { lastNCalendarDays } from '../../utils/date-range';

// App owner email
const APP_OWNER_EMAIL = 'arul007rajmathy@gmail.com';

type UserRole = 'owner' | 'admin' | 'developer' | 'analyst' | 'viewer';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MenuModule,
    ButtonModule,
    AvatarModule,
    RippleModule,
    SelectModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    UpgradePromptComponent
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class Dashboard implements OnInit, OnDestroy {
  user: any = null;
  userRole: UserRole = 'viewer';
  showWelcomeBanner = false;
  userPlan: 'free' | 'pro' | 'enterprise' = 'free';
  sidebarCollapsed = false;
  currentRoute = '';
  userDropdownOpen = false;

  /** Shared across all dashboard pages; last selection is restored from localStorage. */
  availableApiKeys: ApiKey[] = [];
  selectedApiKey = '';
  readonly FREE_MONTHLY_EVENT_LIMIT = 10000;
  usageWarning: { used: number; limit: number; pct: number } | null = null;
  usageWarningDismissed = false;
  usageSoftDismissed = false;
  showUpgrade = false;
  upgradeBenefits: string[] = PRO_PLAN_BENEFITS;
  readonly usageLevel = usageLevel;
  readonly formatPeriodEnd = formatPeriodEnd;
  readonly founderOffer = FOUNDER_OFFER;
  readonly isFreePlan = isFreePlan;
  private subscriptions = new Subscription();
  private proListener = false;

  readonly lockedNavItems = [
    { label: 'API Keys',  icon: 'pi-key' },
    { label: 'Reports',  icon: 'pi-chart-bar' },
    { label: 'Users',    icon: 'pi-users' },
    { label: 'Plans',    icon: 'pi-credit-card' },
    { label: 'Settings', icon: 'pi-cog' },
  ];

  private dateRangeSubject = new BehaviorSubject<DateRange | null>(null);
  dateRange$ = this.dateRangeSubject.asObservable();

  sidebarItems: MenuItem[] = [];

  constructor(
    private router: Router,
    private route: ActivatedRoute,
    private authService: AuthService,
    public demoService: DemoService,
    private apiKeysService: ApiKeysService,
    private host: ElementRef<HTMLElement>,
    public installStatus: InstallStatusService,
    public usageService: UsageService,
  ) {}

  ngOnInit() {
    if (this.demoService.viewingDemo()) {
      this.user = { firstname: 'Demo', lastname: 'User' };
      this.userRole = 'admin';
      this.userPlan = 'pro';
      this.availableApiKeys = [{ apiKey: 'DEMO-KEY', name: 'demo-site.com', isActive: true } as ApiKey];
      this.selectedApiKey = 'DEMO-KEY';
      this.apiKeysService.setDemoApiKeys(this.availableApiKeys, this.selectedApiKey);
      this.buildSidebarItems();
      return;
    }

    if (!this.authService.isAuthenticated()) {
      this.router.navigate(['/']);
      return;
    }

    this.host.nativeElement.addEventListener('click', this.onProFeatureClick, true);
    this.proListener = true;
    this.usageService.load();

    this.user = this.authService.getUserData();
    
    // Determine user role
    if (this.user?.email === APP_OWNER_EMAIL) {
      this.userRole = 'owner';
    } else if (this.user?.role) {
      this.userRole = this.user.role;
    } else {
      this.userRole = 'viewer';
    }

    // Determine plan (owner always gets enterprise)
    if (this.user?.email === APP_OWNER_EMAIL || this.userRole === 'owner') {
      this.userPlan = 'enterprise';
    } else {
      this.userPlan = (this.user?.plan as any) || 'free';
    }

    // Show one-time welcome banner for new signups
    if (localStorage.getItem('pulz_new_user') === '1') {
      this.showWelcomeBanner = true;
      localStorage.removeItem('pulz_new_user');
    }

    // Track current route
    this.subscriptions.add(
      this.router.events.pipe(
        filter(event => event instanceof NavigationEnd)
      ).subscribe(() => {
        this.currentRoute = this.router.url;
      })
    );

    // Refresh plan when billing updates it (e.g. after Stripe upgrade)
    this.subscriptions.add(
      this.authService.userUpdated$.subscribe(updatedUser => {
        this.user = updatedUser;
        this.userPlan = (updatedUser?.plan as any) || 'free';
      })
    );

    // Shared API key state (restores last selected key from localStorage)
    this.subscriptions.add(
      this.apiKeysService.availableApiKeys$.subscribe(keys => {
        this.availableApiKeys = keys;
      })
    );
    this.subscriptions.add(
      this.apiKeysService.selectedApiKey$.subscribe(key => {
        this.selectedApiKey = key || '';
        this.installStatus.watch(this.selectedApiKey);
        this.checkUsageWarning();
      })
    );
    this.subscriptions.add(
      this.apiKeysService.loadAvailableApiKeys().subscribe()
    );

    // Default date range: last 7 local calendar days, including today
    const [startDate, endDate] = lastNCalendarDays(7);
    this.dateRangeSubject.next({ startDate, endDate });

    this.buildSidebarItems();
  }

  ngOnDestroy(): void {
    if (this.proListener) {
      this.host.nativeElement.removeEventListener('click', this.onProFeatureClick, true);
    }
    this.subscriptions.unsubscribe();
    // Leaving /demo must put the signed-in site back before the next page reads it.
    this.apiKeysService.endDemoSession();
  }

  onApiKeyChange(apiKey: string | null): void {
    this.apiKeysService.setSelectedApiKey(apiKey || null);
  }

  private buildSidebarItems() {
    const analyticsItems: MenuItem[] = [
      { label: 'Overview', icon: 'pi pi-home', command: () => this.navigateToTab('overview') },
    ];

    // API Keys - All roles can access
    analyticsItems.push({ label: 'API Keys', icon: 'pi pi-key', command: () => this.navigateToTab('api-keys') });

    // Users Management - Only owner, admin
    if (this.canAccessUsers()) {
      analyticsItems.push({ label: 'Users', icon: 'pi pi-users', command: () => this.navigateToTab('users') });
    }

    // Reports - All except viewer
    if (this.canAccessReports()) {
      analyticsItems.push({ label: 'Reports', icon: 'pi pi-chart-bar', command: () => this.navigateToTab('reports') });
    }

    // Events - All except viewer
    if (this.canAccessReports()) {
      analyticsItems.push({ label: 'Events', icon: 'pi pi-bolt', command: () => this.navigateToTab('events') });
    }

    // Funnels - All except viewer
    if (this.canAccessReports()) {
      analyticsItems.push({ label: 'Funnels', icon: 'pi pi-filter', command: () => this.navigateToTab('funnels') });
    }

    const accountItems: MenuItem[] = [];

    // Plans - Owner and admin only
    if (this.canAccessPlans()) {
      accountItems.push({ label: 'Plans', icon: 'pi pi-credit-card', command: () => this.navigateToTab('plans') });
    }

    // Billing - Owner, admin, and analyst
    if (this.canAccessBilling()) {
      accountItems.push({ label: 'Billing', icon: 'pi pi-receipt', command: () => this.navigateToTab('billing') });
    }

    // Settings - All roles
    accountItems.push({ label: 'Settings', icon: 'pi pi-cog', command: () => this.navigateToTab('settings') });

    this.sidebarItems = [
      {
        label: 'Analytics',
        items: analyticsItems
      },
      {
        label: 'Account',
        items: accountItems
      },
      // {
      //   label: 'Support',
      //   items: [
      //     { label: 'Help', icon: 'pi pi-question-circle', command: () => this.navigateToTab('help') },
      //   ]
      // }
    ];
  }

  canAccessUsers(): boolean {
    return this.userRole === 'owner' || this.userRole === 'admin';
  }

  canAccessReports(): boolean {
    return this.userRole !== 'viewer' || this.isPlanAtLeast('pro');
  }

  canAccessFunnels(): boolean {
    return this.isPlanAtLeast('enterprise');
  }

  toggleUserDropdown(event: Event): void {
    event.stopPropagation();
    this.userDropdownOpen = !this.userDropdownOpen;
  }

  @HostListener('document:click')
  closeUserDropdown(): void {
    this.userDropdownOpen = false;
  }

  signOut(): void {
    this.authService.signout();
  }

  canAccessPlans(): boolean {
    return this.userRole === 'owner' || this.userRole === 'admin';
  }

  canAccessBilling(): boolean {
    return true; // All users can access billing to view plan and upgrade
  }

  isPlanAtLeast(plan: 'free' | 'starter' | 'pro' | 'enterprise'): boolean {
    const order: Record<string, number> = { free: 0, starter: 1, pro: 2, enterprise: 3 };
    return (order[this.userPlan] ?? 0) >= (order[plan] ?? 0);
  }

  navigateToTab(tab: string) {
    this.router.navigate(['/dashboard', tab]);
  }

  goHome() {
    this.router.navigate(['/']);
  }

  get userInitials(): string {
    if (!this.user) return '';
    return `${this.user.firstname?.[0] || ''}${this.user.lastname?.[0] || ''}`.toUpperCase();
  }

  get userName(): string {
    if (!this.user) return '';
    return `${this.user.firstname} ${this.user.lastname}`;
  }

  get selectedSiteContext(): string {
    if (!this.selectedApiKey) return '';
    const match = this.availableApiKeys.find(key => key.apiKey === this.selectedApiKey);
    const name = match?.name?.trim() || 'Unnamed site';
    const key = this.selectedApiKey;
    const hint = key.length <= 12 ? key : `${key.slice(0, 4)}…${key.slice(-4)}`;
    return `${name} · ${hint}`;
  }

  getTabTitle(): string {
    const urlSegments = this.router.url.split('/');
    const currentTab = urlSegments[urlSegments.length - 1];
    
    switch (currentTab) {
      case 'overview': return 'Overview';
      case 'api-keys': return 'API Keys';
      case 'users': return 'Users Management';
      case 'reports': return 'Reports';
      case 'events': return 'Events & Interactions';
      case 'funnels': return 'Funnel Analysis';
      case 'plans': return 'Plans & Billing';
      case 'billing': return 'Billing & Usage';
      case 'settings': return 'Account Settings';
      default: return 'Dashboard';
    }
  }

  getTodayInfo(): string {
    return new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  }

  logout() {
    this.authService.signout();
    this.router.navigate(['/']);
  }

  signUpFromDemo(location = 'demo_banner') {
    // The marketing header (and its signup modal) is not mounted on /demo.
    // /signup mounts it and the guest guard opens the form.
    trackConversion('cta_click', { location });
    this.router.navigate(['/signup']);
  }

  dismissWelcomeBanner() {
    this.showWelcomeBanner = false;
  }

  /** Show an upgrade banner when a free site reaches >= 80% of its monthly event limit. */
  checkUsageWarning(): void {
    this.usageWarning = null;
    const key = this.selectedApiKey;
    if (!key || key === 'DEMO-KEY' || this.userPlan !== 'free') return;
    this.apiKeysService.getApiKeyUsage(key).subscribe({
      next: (u) => {
        if (key !== this.selectedApiKey) return;
        const limit = u?.limits?.monthly || this.FREE_MONTHLY_EVENT_LIMIT;
        const used = u?.usage?.monthly || 0;
        const pct = Math.round((used / limit) * 100);
        this.usageWarning = pct >= 80 ? { used, limit, pct } : null;
      },
      error: () => { this.usageWarning = null; }
    });
  }

  goToUpgrade(): void {
    this.router.navigate(['/dashboard/plans'], { queryParams: { plan: 'pro' } });
  }

  openUpgrade(): void {
    this.upgradeBenefits = proBenefitLines(this.usageService.snapshot()?.proFeatures || []);
    this.showUpgrade = true;
  }

  /**
   * Free and Starter clicks on a Pro lock open the upgrade modal instead of
   * jumping straight into checkout. Ignored when /analytics/usage is missing.
   */
  private onProFeatureClick = (event: Event): void => {
    if (this.isPlanAtLeast('pro') || this.usageService.state() !== 'ready') return;
    const target = event.target as Element | null;
    if (!target?.closest) return;
    const direct = target.closest('a.upgrade-btn.btn-pro, [data-pro-feature]');
    const overlay = target.closest('.locked-overlay');
    if (!direct && !overlay?.querySelector('.badge-pro, .btn-pro')) return;
    event.preventDefault();
    event.stopPropagation();
    this.upgradeBenefits = proBenefitLines(this.usageService.snapshot()?.proFeatures || []);
    this.showUpgrade = true;
  };
}
