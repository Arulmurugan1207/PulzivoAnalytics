/**
 * Auth responses carry the session token and the account email.
 * Callers persist the session; they must not print the payload.
 */

export function authResponseHasToken(response: unknown): boolean {
  if (!response || typeof response !== 'object') return false;
  const user = (response as { user?: { token?: unknown } }).user;
  return typeof user?.token === 'string' && user.token.length > 0;
}

/** Intentionally silent. Kept so tests can spy on console around the auth path. */
export function noteAuthResponse(_kind: 'signup' | 'signin', response: unknown): void {
  void _kind;
  void response;
}
