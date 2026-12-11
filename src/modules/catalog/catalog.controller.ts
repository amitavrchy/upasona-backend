import { Controller, Get } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { ApiTags } from '@nestjs/swagger';
import { asc, eq } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { regions, sources } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';

@ApiTags('catalog')
@Public()
@Controller()
export class CatalogController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
  ) {}

  /** Regions for schedule/panjika selection. */
  @Get('regions')
  regions() {
    return this.cache.wrap(publicCacheKey('regions', 'list'), 300, () =>
      this.db.select().from(regions).where(eq(regions.active, true)).orderBy(asc(regions.code)),
    );
  }

  /** Content sources, so clients can show source labels and licenses. */
  @Get('sources')
  sources() {
    return this.cache.wrap(publicCacheKey('sources', 'list'), 300, () =>
      this.db
        .select({
          id: sources.id,
          name: sources.name,
          url: sources.url,
          tradition: sources.tradition,
          license: sources.license,
          attribution: sources.attribution,
        })
        .from(sources)
        .orderBy(asc(sources.name)),
    );
  }
}
