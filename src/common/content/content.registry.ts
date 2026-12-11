import { Injectable } from '@nestjs/common';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { AdminModule } from '../../db/core.schema.js';

export interface ContentTypeRegistration {
  entityType: string;
  module: AdminModule;
  /** Admin route under /admin (e.g. 'pranayam/types'), for links from cross-module views. */
  path?: string;
  table: PgTable;
  /** Has the draft→review→approved→published workflow columns. */
  workflow: boolean;
  /** LocalizedText columns, for the translation-management view. */
  localizedFields: string[];
  /** Human label column for lists (e.g. 'title'). */
  labelField?: string;
}

/** Every admin-managed table registers here: the publisher job, translations view and analytics read it. */
@Injectable()
export class ContentRegistry {
  private readonly types = new Map<string, ContentTypeRegistration>();

  register(reg: ContentTypeRegistration) {
    this.types.set(reg.entityType, reg);
  }

  get(entityType: string) {
    return this.types.get(entityType);
  }

  all() {
    return [...this.types.values()];
  }

  byTable(table: PgTable) {
    return this.all().find((r) => r.table === table);
  }
}

/** Public read caches use this prefix so any admin change to the module clears them. */
export const publicCacheKey = (module: AdminModule, ...parts: (string | number | undefined | null)[]) =>
  `pub:${module}:${parts.map((p) => p ?? '').join(':')}`;
