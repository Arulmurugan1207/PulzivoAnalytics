/** Shared copy for a failed dashboard analytics read. */

export function dashboardReadError(
  summary: string,
  status: number,
): { message: string; signInAgain: boolean } {
  if (status === 401 || status === 403) {
    return {
      message: `${summary} Please sign in again.`,
      signInAgain: true,
    };
  }
  if (status === 0) {
    return {
      message: `${summary} The analytics API did not respond.`,
      signInAgain: false,
    };
  }
  if (status) {
    return {
      message: `${summary} The metrics API returned ${status}.`,
      signInAgain: false,
    };
  }
  return { message: summary, signInAgain: false };
}

export function readErrorStatus(err: unknown): number {
  if (err && typeof err === 'object' && 'status' in err) {
    const status = Number((err as { status?: unknown }).status);
    return Number.isFinite(status) ? status : 0;
  }
  return 0;
}
