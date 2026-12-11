import { Global, Injectable, Module } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { RedisCache } from '../redis/redis.module.js';
import { moderate, type ModerationResult, type Term } from './moderation.js';
import { moderationTerms } from './moderation.schema.js';

export const MODERATION_CACHE_KEY = 'pub:forum:moderation-terms';

@Injectable()
export class ModerationService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
  ) {}

  terms(): Promise<Term[]> {
    return this.cache.wrap(MODERATION_CACHE_KEY, 60, () =>
      this.db
        .select({ pattern: moderationTerms.pattern, kind: moderationTerms.kind, category: moderationTerms.category, action: moderationTerms.action })
        .from(moderationTerms)
        .where(eq(moderationTerms.enabled, true)),
    );
  }

  async check(...texts: (string | null | undefined)[]): Promise<ModerationResult> {
    return moderate(texts.filter(Boolean).join('\n'), await this.terms());
  }
}

// Global: forum posts, pandit reviews and other user-written text go through the same filter.
@Global()
@Module({ providers: [ModerationService], exports: [ModerationService] })
export class ModerationModule {}
