import { Component, EventEmitter, NgZone, Output, ViewChild, inject } from '@angular/core';
import { ReactiveFormsModule, FormBuilder, FormGroup, AbstractControl, ValidationErrors } from '@angular/forms';
import { NgClass } from '@angular/common';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { PasswordModule } from 'primeng/password';
import { AuthService } from '../../../services/auth.service';
import { environment } from '../../../../environments/environment';
import {
  buildSignupRequest,
  isSignupEmail,
  isTurnstileSiteKeyConfigured,
  passwordError,
  readApiError,
  signupBlockReason,
  signupReady,
  splitPersonName,
} from '../../../auth/signup-payload';
import {
  authErrorReason,
  showFieldError,
  signupValidationReason,
} from '../../../auth/field-error';
import { trackConversion } from '../../../analytics/conversion';
import { normalizePlan, readIntentPlan, rememberIntentPlan } from '../../../analytics/intent-plan';
import { TurnstileWidget } from './turnstile-widget';

function passwordRules(control: AbstractControl): ValidationErrors | null {
  const value = String(control.value ?? '');
  const message = passwordError(value);
  if (!message) return null;
  if (!value) return { required: true };
  if (value.length < 8) return { minlength: { requiredLength: 8, actualLength: value.length } };
  return { maxlength: { requiredLength: 200, actualLength: value.length } };
}

function trimmedName(control: AbstractControl): ValidationErrors | null {
  const value = String(control.value ?? '').trim();
  if (!value) return { required: true };
  if (value.length > 100) return { maxlength: { requiredLength: 100, actualLength: value.length } };
  return null;
}

function emailRules(control: AbstractControl): ValidationErrors | null {
  const value = String(control.value ?? '').trim();
  if (!value) return { required: true };
  if (!isSignupEmail(value)) return { email: true };
  return null;
}

type SignupField = 'name' | 'email' | 'password';

@Component({
  selector: 'app-sign-up',
  imports: [
    ReactiveFormsModule,
    NgClass,
    DialogModule,
    ButtonModule,
    InputTextModule,
    PasswordModule,
    TurnstileWidget
  ],
  templateUrl: './sign-up.html',
  styleUrl: './sign-up.scss',
})
export class SignUp {
  @Output() close = new EventEmitter<void>();
  @Output() switchToSignIn = new EventEmitter<void>();
  @Output() signUpSuccess = new EventEmitter<any>();

  private authService = inject(AuthService);
  private fb = inject(FormBuilder);
  private zone = inject(NgZone);

  @ViewChild(TurnstileWidget) private turnstileWidget?: TurnstileWidget;

  readonly turnstileSiteKey = environment.turnstileSiteKey;
  readonly turnstileEnabled = isTurnstileSiteKeyConfigured(environment.turnstileSiteKey);

  visible = false;
  /** Plan from the /signup?plan= query. Null means the free plan note. */
  intentPlan: 'free' | 'starter' | 'pro' | 'enterprise' | null = null;
  loading = false;
  errorMessage = '';
  turnstileToken = '';
  turnstileError = '';
  submitted = false;
  private fieldEdited: Record<SignupField, boolean> = { name: false, email: false, password: false };
  private fieldBlurred: Record<SignupField, boolean> = { name: false, email: false, password: false };
  private formInteractSent = false;
  private ignorePasswordChange = false;
  /** Dialog focus can land on password, then move to name. That blur is not a user action. */
  private userActed = false;

  form: FormGroup = this.fb.group({
    name:     ['', trimmedName],
    email:    ['', emailRules],
    password: ['', passwordRules],
  });

  constructor() {
    this.form.get('password')?.valueChanges.subscribe((value) => {
      if (!this.visible || this.ignorePasswordChange) return;
      // PrimeNG can rewrite the empty control when the dialog opens.
      if (!this.fieldEdited.password && String(value ?? '') === '') return;
      this.onFieldEdit('password');
    });
  }

  get f() { return this.form.controls; }

  showError(name: SignupField): boolean {
    const control = this.form.controls[name];
    return showFieldError({
      invalid: control.invalid,
      touched: this.fieldBlurred[name],
      dirty: this.fieldEdited[name],
    }, this.submitted);
  }

  show() {
    this.visible = true;
    this.submitted = false;
    this.fieldEdited = { name: false, email: false, password: false };
    this.fieldBlurred = { name: false, email: false, password: false };
    this.formInteractSent = false;
    this.userActed = false;
    this.ignorePasswordChange = true;
    this.form.reset({ name: '', email: '', password: '' });
    this.form.markAsPristine();
    this.form.markAsUntouched();
    this.ignorePasswordChange = false;
    this.errorMessage = '';
    this.turnstileToken = '';
    this.turnstileError = '';
    const fromUrl = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('plan') : null;
    const plan = rememberIntentPlan(fromUrl) || readIntentPlan();
    this.syncIntent();
    trackConversion('signup_started', plan ? { location: 'signup', plan } : { location: 'signup' });
    // /signup?plan= is often committed after this modal opens. Read the URL again.
    this.zone.runOutsideAngular(() => {
      setTimeout(() => this.zone.run(() => this.syncIntent()), 0);
      setTimeout(() => this.zone.run(() => this.syncIntent()), 50);
    });
  }

  /** Show the plan named in the address bar. A header Start free has no plan. */
  syncIntent(): void {
    const raw = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('plan') : null;
    this.intentPlan = normalizePlan(raw);
  }

  hide() {
    this.visible = false;
    this.close.emit();
  }

  onUserActed() {
    this.userActed = true;
  }

  onFieldEdit(name: SignupField) {
    this.userActed = true;
    this.fieldEdited[name] = true;
    this.noteFormInteract();
  }

  onFieldBlur(name: SignupField) {
    if (!this.userActed) return;
    this.fieldBlurred[name] = true;
  }

  private noteFormInteract() {
    if (this.formInteractSent) return;
    this.formInteractSent = true;
    trackConversion('signup_form_interact');
  }

  onSignUp() {
    if (this.loading) return;
    this.submitted = true;
    this.form.markAllAsTouched();
    const plan = readIntentPlan();
    trackConversion('signup_submit', plan ? { plan } : {});
    const fields = this.gateFields();
    if (!signupReady(fields)) {
      this.errorMessage = signupBlockReason(fields);
      trackConversion('signup_error', {
        reason: signupValidationReason({
          nameInvalid: this.form.controls['name'].invalid,
          emailInvalid: this.form.controls['email'].invalid,
          passwordInvalid: this.form.controls['password'].invalid,
        }),
      });
      return;
    }

    const { firstname, lastname } = splitPersonName(String(this.form.value.name ?? ''));
    const email = String(this.form.value.email ?? '');
    const password = String(this.form.value.password ?? '');
    const payload = buildSignupRequest({
      firstname,
      lastname,
      email,
      password,
      website: '',
      referrer: typeof document !== 'undefined' ? (document.referrer || location.href) : '',
      turnstileToken: this.turnstileToken,
    }, { turnstileEnabled: !!this.turnstileToken.trim() });

    this.loading = true;
    this.errorMessage = '';

    this.authService.signup(payload).subscribe({
      next: (response) => {
        setTimeout(() => this.zone.run(() => this.afterSignupResponse(response)));
      },
      error: (err) => {
        const message = readApiError(err, 'Sign up failed. Please try again.');
        trackConversion('signup_error', { reason: authErrorReason(err?.status) });
        setTimeout(() => this.zone.run(() => {
          this.loading = false;
          this.errorMessage = message;
          this.clearTurnstile();
        }));
      }
    });
  }

  private gateFields() {
    const names = splitPersonName(String(this.form.value.name ?? ''));
    return {
      firstname: names.firstname,
      lastname: names.lastname,
      email: String(this.form.value.email ?? ''),
      password: String(this.form.value.password ?? ''),
    };
  }

  private afterSignupResponse(response: { message?: string; user?: { token?: string; firstname?: string; lastname?: string } } | null) {
    if (!response?.user?.token) {
      this.loading = false;
      this.errorMessage = response?.message || 'Account could not be created. Please try again.';
      trackConversion('signup_error', { reason: '500' });
      this.clearTurnstile();
      return;
    }
    const plan = readIntentPlan();
    trackConversion('signup_complete', plan ? { method: 'email', plan } : { method: 'email' });
    this.loading = false;
    this.signUpSuccess.emit(response.user);
    this.hide();
  }

  private clearTurnstile() {
    this.turnstileToken = '';
    this.turnstileWidget?.reset();
  }

  onTurnstileToken(token: string) {
    this.turnstileToken = token;
    if (token) this.turnstileError = '';
  }

  onTurnstileError(message: string) {
    this.turnstileError = message;
    if (message) this.turnstileToken = '';
  }

  onSwitchToSignIn() {
    this.hide();
    this.switchToSignIn.emit();
  }
}
