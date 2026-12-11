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

const FORWARD: ContentStatus[] = ['draft', 'review', 'approved', 'published'];

/**
 * Steps from one status to another for bulk moves: forward along draft → review → approved →
 * published one step at a time (each step still needs its own permission), else the direct move.
 */
export function transitionPath(from: ContentStatus, to: ContentStatus): ContentStatus[] {
  if (from === to) return [];
  const a = FORWARD.indexOf(from);
  const b = FORWARD.indexOf(to);
  if (a >= 0 && b > a) return FORWARD.slice(a + 1, b + 1);
  return [to];
}
