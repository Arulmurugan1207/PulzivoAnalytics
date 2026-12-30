import { environment } from '../../environments/environment';

/** Non-sensitive diagnostics. Production builds stay quiet. */
export function devLog(...args: unknown[]): void {
  if (environment.production) return;
  console.log(...args);
}
