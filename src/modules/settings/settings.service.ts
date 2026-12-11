import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { Database } from '../../db/database.js';
import { appSettings } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { SETTINGS, type SettingKey, type SettingValue } from './settings.registry.js';

const CACHE_KEY = 'settings:all';

@Injectable()
export class SettingsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
  ) {}

  private async stored(): Promise<Record<string, unknown>> {
    return this.cache.wrap(CACHE_KEY, 60, async () => {
      const rows = await this.db.select().from(appSettings);
      return Object.fromEntries(rows.map((r) => [r.key, r.value]));
    });
  }

  async get<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
    const stored = await this.stored();
    return (key in stored ? stored[key] : SETTINGS[key].default) as SettingValue<K>;
  }

  async all(onlyPublic = false) {
    const stored = await this.stored();
    return Object.fromEntries(
      Object.entries(SETTINGS)
        .filter(([, def]) => !onlyPublic || def.public)
        .map(([key, def]) => [key, key in stored ? stored[key] : def.default]),
    );
  }

  async set(key: string, value: unknown, actorId: string) {
    const def = SETTINGS[key as SettingKey];
    if (!def) throw new BadRequestException(`Unknown setting ${key}`);
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.message).join('; '));
    await this.db
      .insert(appSettings)
      .values({ key, value: parsed.data as object, updatedBy: actorId })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: parsed.data as object, updatedBy: actorId, updatedAt: new Date() } });
    await this.cache.del(CACHE_KEY);
    return { key, value: parsed.data };
  }
}
