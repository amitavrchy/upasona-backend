import { Injectable } from '@nestjs/common';

export interface SyncPushResult {
  applied: number;
  /** Records the server kept its own (newer) version of, last-write-wins. */
  stale: string[];
  rejected: { id?: string; reason: string }[];
}

/**
 * One kind of per-user data the apps keep offline (upasona completions, bookmarks,
 * tracker entries, reading positions…). Records carry a client id and clientUpdatedAt.
 */
export interface SyncDomain {
  name: string;
  /** Rows changed after `since` (server time). */
  pull(userId: string, since: Date | null): Promise<Record<string, unknown>[]>;
  /** Apply client changes with last-write-wins on clientUpdatedAt. Must be idempotent. */
  push(userId: string, records: Record<string, unknown>[]): Promise<SyncPushResult>;
}

@Injectable()
export class SyncRegistry {
  private readonly domains = new Map<string, SyncDomain>();
  register(domain: SyncDomain) {
    this.domains.set(domain.name, domain);
  }
  get(name: string) {
    return this.domains.get(name);
  }
  names() {
    return [...this.domains.keys()];
  }
}
