import type { ContentStatus } from '../../db/columns.js';
import type { AdminAction } from '../../db/core.schema.js';

/** Allowed status changes and the permission each needs. Reject = review → draft. */
export const TRANSITIONS: Record<ContentStatus, Partial<Record<ContentStatus, AdminAction>>> = {
  draft: { review: 'write' },
  review: { approved: 'review', draft: 'review' },
  approved: { published: 'publish', draft: 'write' },
  published: { archived: 'publish', draft: 'publish' },
  archived: { draft: 'write' },
};

export function requiredAction(from: ContentStatus, to: ContentStatus): AdminAction | null {
  return TRANSITIONS[from]?.[to] ?? null;
}
