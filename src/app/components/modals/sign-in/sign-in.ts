import { Component, EventEmitter, Output, OnInit } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { PasswordModule } from 'primeng/password';
import { CheckboxModule } from 'primeng/checkbox';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../../services/auth.service';
import { readApiError } from '../../../auth/signup-payload';
import { authErrorReason, loginValidationReason, showFieldError } from '../../../auth/field-error';
import { trackConversion } from '../../../analytics/conversion';

@Component({
  selector: 'app-sign-in',
  imports: [
    ReactiveFormsModule,
    DialogModule,
    ButtonModule,
    InputTextModule,
    PasswordModule,
    CheckboxModule,
    ToastModule,
    RouterModule,
  ],
  templateUrl: './sign-in.html',
  styleUrl: './sign-in.scss',
})
export class SignIn implements OnInit {
  @Output() close = new EventEmitter<void>();
  @Output() switchToSignUp = new EventEmitter<void>();
  @Output() switchToForgotPassword = new EventEmitter<string>();
  @Output() signInSuccess = new EventEmitter<any>();
  
  visible = false;
  loginForm!: FormGroup;
  loading = false;
  submitted = false;
  private formInteracted = false;
  private fieldEdited = { email: false, password: false };
  private fieldBlurred = { email: false, password: false };
  private ignorePasswordChange = false;
  private userActed = false;

  constructor(private fb: FormBuilder, private authService: AuthService, private messageService: MessageService) {}

  ngOnInit() {
    this.loginForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(6)]],
      rememberMe: [false]
    });
    this.loginForm.get('password')?.valueChanges.subscribe((value) => {
      if (!this.visible || this.ignorePasswordChange) return;
      if (!this.fieldEdited.password && String(value ?? '') === '') return;
      this.onFieldEdit('password');
    });
    this.loadSavedCredentials();
  }

  showError(name: 'email' | 'password'): boolean {
    const control = this.loginForm.get(name);
    return showFieldError({
      invalid: !!control?.invalid,
      touched: this.fieldBlurred[name],
      dirty: this.fieldEdited[name],
    }, this.submitted);
  }

  show() {
    this.visible = true;
    this.submitted = false;
    this.fieldEdited = { email: false, password: false };
    this.fieldBlurred = { email: false, password: false };
    this.userActed = false;
    this.ignorePasswordChange = true;
    if (!this.loginForm.get('rememberMe')?.value) {
      this.loginForm.patchValue({
        email: '',
        password: ''
      });
    }
    this.loginForm.markAsPristine();
    this.loginForm.markAsUntouched();
    this.ignorePasswordChange = false;
    if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
      (window as any).PulzivoAnalytics('event', 'signin_started', { source: 'modal' });
    }
  }

  hide() {
    if (this.visible && this.formInteracted && !this.loading) {
      if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
        (window as any).PulzivoAnalytics('event', 'signin_abandoned', {
          had_email: !!(this.loginForm.get('email')?.value)
        });
      }
    }
    this.visible = false;
    this.close.emit();
  }

  onUserActed() {
    this.userActed = true;
  }

  onFieldEdit(name: 'email' | 'password') {
    this.userActed = true;
    this.fieldEdited[name] = true;
    this.formInteracted = true;
  }

  onFieldBlur(name: 'email' | 'password') {
    if (!this.userActed) return;
    this.fieldBlurred[name] = true;
  }

  onSubmit() {
    if (this.loading) return;
    this.formInteracted = true;
    this.submitted = true;
    trackConversion('login_submit', { source: 'modal' });
    if (this.loginForm.valid) {
      this.loading = true;

      const { rememberMe, ...loginData } = this.loginForm.value;

      if (rememberMe) {
        this.saveCredentials(loginData.email);
      } else {
        this.clearSavedCredentials();
      }

      this.authService.signin(loginData).subscribe({
        next: (response) => {
          this.loading = false;
          if (response.status === 200) {
            if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
              (window as any).PulzivoAnalytics('event', 'user_sign_in', {
                method: 'email',
                remember_me: rememberMe,
                timestamp: new Date().toISOString()
              });
            }
            
            this.signInSuccess.emit(response.user);
            this.hide();
          } else {
            trackConversion('login_error', { reason: authErrorReason(response.status), source: 'modal' });
            this.messageService.add({
              severity: 'error',
              summary: 'Sign In Failed',
              detail: response.message || 'Sign in failed. Please try again.'
            });
          }
        },
        error: (error) => {
          this.loading = false;
          trackConversion('login_error', { reason: authErrorReason(error?.status), source: 'modal' });
          
          if (typeof (window as any).PulzivoAnalytics !== 'undefined') {
            (window as any).PulzivoAnalytics('event', 'user_sign_in_failed', {
              method: 'email',
              error_type: error.status === 401 ? 'invalid_credentials' : 'server_error',
              timestamp: new Date().toISOString()
            });
          }
          
          this.messageService.add({
            severity: 'error',
            summary: 'Sign In Error',
            detail: readApiError(error, 'Sign in failed. Please check your credentials and try again.')
          });
        }
      });
    } else {
      trackConversion('login_error', {
        reason: loginValidationReason({
          emailInvalid: !!this.loginForm.get('email')?.invalid,
          passwordInvalid: !!this.loginForm.get('password')?.invalid,
        }),
        source: 'modal',
      });
      this.messageService.add({
        severity: 'error',
        summary: 'Validation Error',
        detail: 'Please enter valid email and password.'
      });
      Object.keys(this.loginForm.controls).forEach(key => {
        this.loginForm.get(key)?.markAsTouched();
      });
    }
  }

  onSwitchToSignUp() {
    this.hide();
    this.switchToSignUp.emit();
  }

  onSwitchToForgotPassword() {
    const email = this.loginForm.get('email')?.value || '';
    this.hide();
    this.switchToForgotPassword.emit(email);
  }

  private loadSavedCredentials() {
    const savedEmail = localStorage.getItem('rememberedEmail');
    if (savedEmail) {
      this.loginForm.patchValue({
        email: savedEmail,
        rememberMe: true
      });
    }
  }

  private saveCredentials(email: string) {
    localStorage.setItem('rememberedEmail', email);
  }

  private clearSavedCredentials() {
    localStorage.removeItem('rememberedEmail');
  }
}
