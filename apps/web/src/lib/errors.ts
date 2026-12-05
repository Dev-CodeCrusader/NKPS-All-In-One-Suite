type ErrorLike = { code?: string; message?: string; status?: number };

/** Turn any error into one short, plain sentence a school office user can act on. */
export function friendlyError(error: unknown): string {
  if (error instanceof Error && /failed to fetch|networkerror|load failed/i.test(error.message)) {
    return 'Can’t reach the server. Check your internet connection and try again.';
  }
  const e = (error ?? {}) as ErrorLike;
  const message = typeof e.message === 'string' ? e.message : '';
  if (e.code === '42501' || /row-level security|permission denied/i.test(message)) {
    return 'You’re not allowed to do that.';
  }
  if (e.code === '23505') return 'That already exists.';
  if (e.code === '23503') return 'That is still being used somewhere else.';
  if (e.code === '23514') return 'One of the values is not allowed.';
  // Our own database messages (P0001, 22023, 54000) are already written for people.
  if (['P0001', '22023', '54000'].includes(e.code ?? '') && message) return message;
  if (error instanceof Error && (error as { userFacing?: boolean }).userFacing) return error.message;
  return 'Something went wrong. Please try again.';
}

/** An error whose message is already safe and plain to show as-is. */
export class UserFacingError extends Error {
  userFacing = true;
}

/** An update that matched no rows. Row Level Security hides rows you may not change, so this means "not allowed". */
export class NotAllowedError extends Error {
  code = '42501';
  constructor() {
    super('No rows were changed.');
  }
}
