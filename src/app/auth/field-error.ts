/**
 * Field errors stay hidden until the visitor edits or leaves the field,
 * or until they try to submit. Dialog focus on open must not count.
 */

export interface FieldErrorState {
  invalid: boolean;
  touched: boolean;
  dirty: boolean;
}

export function showFieldError(
  field: FieldErrorState | null | undefined,
  submitted: boolean,
): boolean {
  if (!field?.invalid) return false;
  return submitted || field.touched || field.dirty;
}

export type AuthFieldName = 'name' | 'email' | 'password';

/** First invalid signup field, used as a non-PII signup_error reason. */
export function signupValidationReason(fields: {
  nameInvalid: boolean;
  emailInvalid: boolean;
  passwordInvalid: boolean;
}): AuthFieldName {
  if (fields.nameInvalid) return 'name';
  if (fields.emailInvalid) return 'email';
  return 'password';
}

export function loginValidationReason(fields: {
  emailInvalid: boolean;
  passwordInvalid: boolean;
}): 'email' | 'password' {
  return fields.emailInvalid ? 'email' : 'password';
}

/** Server / network reason codes. Never include response text or PII. */
export function authErrorReason(status: unknown): string {
  const code = typeof status === 'number' ? status : Number(status);
  if (!Number.isFinite(code) || code === 0) return 'network';
  if (code === 400 || code === 401 || code === 409 || code === 429 || code === 500) {
    return String(code);
  }
  if (code >= 500) return '500';
  if (code >= 400) return String(code);
  return 'network';
}
