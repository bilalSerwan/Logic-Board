import type { z } from 'zod';

/**
 * UNAVAILABLE: something needed is not there right now (e.g. no browser tab to draw an export).
 * UNAUTHORIZED / FORBIDDEN / RATE_LIMITED: the account server (not signed in, not allowed, too many tries).
 */
export type ErrorCode =
  'NOT_FOUND' | 'INVALID' | 'CONFLICT' | 'IO' | 'UNAVAILABLE' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'RATE_LIMITED';

/** An error whose message is written so a person or an AI agent can fix the input. */
export class LogicBoardError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LogicBoardError';
  }
}

export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') out += `[${key}]`;
    else out += out ? `.${String(key)}` : String(key);
  }
  return out;
}

/** "board.json › cards[2].method: Invalid option: expected one of …" — one line per issue. */
export function formatZodError(label: string, error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = formatPath(issue.path);
      return `${label}${where ? ` › ${where}` : ''}: ${issue.message}`;
    })
    .join('\n');
}
