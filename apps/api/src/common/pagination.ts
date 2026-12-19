import { AppError } from './errors.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const CURSOR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CursorPaginationInput {
  cursor?: string | null;
  limit?: string | number | null;
}

export interface CursorPaginationResult<T> {
  items: T[];
  nextCursor: string | null;
}

export function parseCursorPagination(input: CursorPaginationInput): {
  cursor: string | null;
  limit: number;
} {
  const cursor = input.cursor ?? null;
  if (cursor !== null && !CURSOR_RE.test(cursor)) {
    throw new AppError('VALIDATION_FAILED', {
      message: 'Invalid cursor',
      details: { field: 'cursor' },
    });
  }

  let limit = DEFAULT_LIMIT;
  if (input.limit !== undefined && input.limit !== null && input.limit !== '') {
    const n = typeof input.limit === 'number' ? input.limit : Number(String(input.limit));
    if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
      throw new AppError('VALIDATION_FAILED', {
        message: 'Invalid limit',
        details: { field: 'limit', min: 1, max: MAX_LIMIT },
      });
    }
    limit = n;
  }

  return { cursor, limit };
}

export function applyCursorPagination<T>(
  items: T[],
  limit: number,
  cursor: string | null,
  getId: (item: T) => string,
): CursorPaginationResult<T> {
  let filtered = items;
  if (cursor !== null) {
    filtered = filtered.filter((item) => getId(item) > cursor);
  }
  // Fetch limit + 1 to detect whether there is a next page.
  const hasMore = filtered.length > limit;
  const pageItems = hasMore ? filtered.slice(0, limit) : filtered;
  const nextCursor = hasMore ? getId(pageItems[pageItems.length - 1]) : null;
  return { items: pageItems, nextCursor };
}
