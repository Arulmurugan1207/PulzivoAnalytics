/** Copy for a failed Events page read. Kept free of extensionless imports so node --test can load it. */

function readErrorStatus(err: unknown): number {
  if (err && typeof err === 'object' && 'status' in err) {
    const status = Number((err as { status?: unknown }).status);
    return Number.isFinite(status) ? status : 0;
  }
  return 0;
}

export function eventsLoadError(err: unknown): { message: string; signInAgain: boolean } {
  const status = readErrorStatus(err);
  if (status === 401 || status === 403) {
    return { message: 'Couldn’t load events. Please sign in again.', signInAgain: true };
  }
  if (status === 0) {
    return { message: 'Couldn’t load events. The analytics API did not respond.', signInAgain: false };
  }
  if (status) {
    return { message: `Couldn’t load events. The metrics API returned ${status}.`, signInAgain: false };
  }
  return { message: 'Couldn’t load events.', signInAgain: false };
}

export function eventsHistoryEmptyMessage(loadError: string | null | undefined): string {
  return loadError || 'No events match your filters';
}
