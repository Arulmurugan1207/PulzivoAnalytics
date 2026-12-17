import { Component, OnInit, OnDestroy, AfterViewInit, ViewChild, HostListener, signal } from '@angular/core';
import { RouterModule, Router, NavigationEnd } from '@angular/router';
import { CommonModule } from '@angular/common';
import { filter } from 'rxjs/operators';
import { Subscription } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { Subject } from 'rxjs';
import { AvatarModule } from 'primeng/avatar';
import { Menu, MenuModule } from 'primeng/menu';
import type { MenuItem } from 'primeng/api';

import { safeReturnUrl } from '../../auth/session.logic';
import { displayPersonName } from '../../auth/signup-payload';
import { trackConversion } from '../../analytics/conversion';
import { SignIn } from '../../components/modals/sign-in/sign-in';
import { SignUp } from '../../components/modals/sign-up/sign-up';
import { Success } from '../../components/modals/success/success';
import { ForgotPassword } from '../../components/modals/forgot-password/forgot-password';
import { AuthService } from '../../services/auth.service';

interface NavItem {
  label: string;
  path: string;
}

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [RouterModule, CommonModule, AvatarModule, MenuModule, SignIn, SignUp, Success, ForgotPassword],
  templateUrl: './header.html',
  styleUrls: ['./header.scss'],
})
export class Header implements OnInit, AfterViewInit, OnDestroy {
  // Auth modals live in a @defer block (keeps forms/dialog code out of the
  // initial marketing bundle). They load on idle, or immediately when requested.
  signInModal!: SignIn;
  signUpModal!: SignUp;
  @ViewChild('successModal') successModal!: Success;
  @ViewChild('forgotPasswordModal') forgotPasswordModal!: ForgotPassword;
  @ViewChild('signUpModal') set signUpRef(v: SignUp) { this.signUpModal = v; }
  @ViewChild('signInModal') set signInRef(v: SignIn) {
    this.signInModal = v;
    if (v && this.pendingModalAction) {
      const fn = this.pendingModalAction;
      this.pendingModalAction = null;
      setTimeout(fn);
    }
  }
  modalsRequested = signal(false);
  private pendingModalAction: (() => void) | null = null;
  private viewReady = false;

  /** Run fn once the deferred auth modals are loaded (loads them now if needed). */
  private withModals(fn: () => void) {
    if (this.signInModal) { fn(); return; }
    this.pendingModalAction = fn;
    this.modalsRequested.set(true);
  }
  @ViewChild('userMenu') userMenu!: Menu;

  mobileMenuOpen = signal(false);
  isLoggedIn = false;
  userName = '';
  userInitials = '';
  currentPath = '/';
  private routerSub!: Subscription;
  private destroy$ = new Subject<void>();
  private signUpCompleted = false;

  readonly navItems: NavItem[] = [
    { label: 'Home', path: '/' },
    { label: 'Why Pulzivo', path: '/why-pulzivo' },
    { label: 'Pricing', path: '/pricing' },
    { label: 'Docs', path: '/docs' },
    { label: 'UTM builder', path: '/tools/utm-builder' },
    { label: 'Blog', path: '/blog' },
    { label: 'Contact', path: '/contact' },
  ];

  userMenuItems: MenuItem[] = [
    { label: 'Dashboard', icon: 'pi pi-th-large', routerLink: '/dashboard' },
    { label: 'Account', icon: 'pi pi-user', routerLink: '/dashboard/settings' },
    { separator: true },
    { label: 'Logout', icon: 'pi pi-sign-out', command: () => this.logout() },
  ];

  constructor(private authService: AuthService, private router: Router) {}

  ngOnInit() {
    this.currentPath = this.normalizePath(this.router.url);
    this.routerSub = this.router.events
      .pipe(filter(e => e instanceof NavigationEnd))
      .subscribe((e: any) => {
        this.currentPath = this.normalizePath(e.urlAfterRedirects);
        this.mobileMenuOpen.set(false); // close menu on navigation
        if (this.signUpModal?.visible) this.signUpModal.syncIntent();
      });
    if (this.authService.isAuthenticated()) {
      const userData = this.authService.getUserData();
      if (userData) this.setLoggedInUser(`${userData.firstname} ${userData.lastname}`);
    }
    this.authService.openSignUp$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      if (!this.viewReady) return; // before view init: handled in ngAfterViewInit
      this.authService.pendingAuthModal = null;
      if (this.authService.isAuthenticated()) { this.goToDashboard(); return; }
      this.openSignUp();
    });
    this.authService.openSignIn$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      if (!this.viewReady) return;
      this.authService.pendingAuthModal = null;
      if (this.authService.isAuthenticated()) { this.goToDashboard(); return; }
      this.openSignIn();
    });
  }

  ngAfterViewInit() {
    this.viewReady = true;
    const pending = this.authService.pendingAuthModal;
    if (!pending) return;
    this.authService.pendingAuthModal = null;
    setTimeout(() => (pending === 'signup' ? this.openSignUp() : this.openSignIn()));
  }

  /** Already signed in (or just signed in): go to returnUrl or /dashboard. */
  goToDashboard() {
    const returnUrl = this.router.parseUrl(this.router.url).queryParams['returnUrl'];
    this.router.navigateByUrl(safeReturnUrl(returnUrl));
  }

  private normalizePath(url: string): string {
    return url.split('?')[0].split('#')[0];
  }

  isActive(path: string): boolean {
    if (path === '/') return this.currentPath === '/';
    return this.currentPath === path || this.currentPath.startsWith(path + '/');
  }

  toggleMobileMenu() {
    this.mobileMenuOpen.update(v => !v);
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (!target.closest('app-header')) {
      this.mobileMenuOpen.set(false);
    }
  }

  openSignIn() {
    if (this.authService.isAuthenticated()) { this.goToDashboard(); return; }
    const path = this.router.url.split('?')[0].split('#')[0];
    if (path === '/login' || path === '/signin') return;
    this.router.navigate(['/login']);
  }

  /** Header CTA. /signup is what opens the modal, so the route is actually visited. */
  startSignUp() {
    if (this.isLoggedIn || this.authService.isAuthenticated()) {
      this.goToDashboard();
      return;
    }
    trackConversion('cta_click', { location: 'nav' });
    const path = this.router.url.split('?')[0].split('#')[0];
    if (path === '/signup' || path === '/register') {
      this.openSignUp();
      return;
    }
    this.router.navigate(['/signup']);
  }

  openSignUp() {
    if (this.isLoggedIn) return;
    this.signUpCompleted = false;
    this.withModals(() => this.signUpModal.show());
  }
  onSignUpClosed() { if (!this.signUpCompleted) this.authService.notifySignUpDismissed(); }

  onSwitchToSignUp() { this.signInModal.hide(); this.signUpModal.show(); }
  onSwitchToSignIn() { this.signUpModal.hide(); this.router.navigate(['/login']); }
  onSwitchToForgotPassword(email: string = '') { this.signInModal.hide(); this.forgotPasswordModal.show(email); }
  onBackToSignIn() { this.forgotPasswordModal.hide(); this.signInModal.show(); }

  onSignInSuccess(user: any) {
    this.signInModal.hide();
    this.setLoggedInUser(`${user.firstname} ${user.lastname}`);
    // As soon as the user signs in, take them to the dashboard (or returnUrl).
    this.goToDashboard();
  }

  onSignUpSuccess(user: any) {
    this.signUpCompleted = true;
    localStorage.setItem('pulz_has_account', '1'); // never show exit-intent modal again
    localStorage.setItem('pulz_new_user', '1');    // show welcome banner on dashboard
    this.signUpModal.hide();
    const name = displayPersonName(user?.firstname, user?.lastname) || 'New User';
    this.setLoggedInUser(name);
    // Land on the install step instead of a success dialog.
    this.router.navigate(['/dashboard/overview']);
  }

  setLoggedInUser(name: string) {
    this.isLoggedIn = true;
    this.userName = name;
    this.userInitials = name.split(' ').map((n: string) => n[0]).join('').toUpperCase();
  }

  /**
   * Check if owner mode is active (tracking suppressed)
   */
  isOwnerModeActive(): boolean {
    try {
      return localStorage.getItem('pulz_is_owner') === 'true';
    } catch {
      return false;
    }
  }

  logout() {
    this.authService.signout();
    this.isLoggedIn = false;
    this.userName = '';
    this.userInitials = '';
  }

  toggleUserMenu(event: Event) {
    if (this.userMenu) this.userMenu.toggle(event);
  }

  ngOnDestroy() {
    this.routerSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
