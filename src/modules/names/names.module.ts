import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, resolveLocale } from '../../common/localized.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { suggestFromName } from './names.logic.js';
import { babyNames, NAME_GENDERS, NAME_ORIGINS } from './names.schema.js';
import { NamesService } from './names.service.js';

const nameSchema = z.object({
  latin: z.string().trim().min(1).max(80),
  bengali: z.string().trim().max(80).nullable().optional(),
  devanagari: z.string().trim().max(80).nullable().optional(),
  gender: z.enum(NAME_GENDERS),
  meaning: localizedText,
  origin: z.enum(NAME_ORIGINS).default('sanskrit'),
  // Left empty, they are filled from the name's first syllable.
  nakshatras: z.array(z.number().int().min(1).max(27)).max(27).optional(),
  rashis: z.array(z.number().int().min(1).max(12)).max(12).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  popularity: z.number().int().min(0).default(0),
  ...contentMeta,
});

const NamesAdmin = createAdminCrudController({
  path: 'names',
  module: 'names',
  entityType: 'baby_name',
  table: babyNames,
  create: nameSchema,
  update: nameSchema.partial(),
  workflow: true,
  localizedFields: ['meaning'],
  labelField: 'latin',
  searchColumns: () => [babyNames.latin, babyNames.bengali, babyNames.devanagari],
  beforeWrite: (data) => {
    if (typeof data.latin !== 'string') return data;
    const suggested = suggestFromName(data.latin);
    const empty = (v: unknown) => v === undefined || (Array.isArray(v) && v.length === 0);
    return {
      ...data,
      nakshatras: empty(data.nakshatras) ? suggested.nakshatras : data.nakshatras,
      rashis: empty(data.rashis) ? suggested.rashis : data.rashis,
    };
  },
});

const script = z.enum(['latin', 'bn', 'deva']).default('latin');
const listQuery = z.object({
  letter: z.string().trim().min(1).max(4).optional(),
  script,
  gender: z.enum(NAME_GENDERS).optional(),
  nakshatra: z.coerce.number().int().min(1).max(27).optional(),
  rashi: z.coerce.number().int().min(1).max(12).optional(),
  origin: z.enum(NAME_ORIGINS).optional(),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().optional(),
});

@ApiTags('names')
@Public()
@Controller('names')
export class NamesPublicController {
  constructor(private readonly names: NamesService) {}

  @Get()
  list(@Query({ schema: listQuery }) q: z.infer<typeof listQuery>) {
    return this.names.list(q);
  }

  @Get('meta')
  meta() {
    return this.names.meta();
  }

  @Get('letters')
  letters(@Query({ schema: z.object({ script }) }) q: { script: 'latin' | 'bn' | 'deva' }) {
    return this.names.letters(q.script);
  }

  @Get('shared/:token')
  shared(@Param('token', { schema: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/) }) token: string) {
    return this.names.shared(token);
  }

  @Get(':id')
  get(@Param('id', { schema: uuidParam }) id: string) {
    return this.names.get(id);
  }

  @Get(':id/share')
  share(@Param('id', { schema: uuidParam }) id: string, @Query({ schema: z.object({ locale: z.string().max(10).optional() }) }) q: { locale?: string }) {
    return this.names.share(id, resolveLocale(q.locale));
  }
}

@ApiTags('names')
@ApiBearerAuth()
@Can.Anyone()
@Controller('me/names')
export class NamesUserController {
  constructor(private readonly names: NamesService) {}

  @Get('favorites')
  favorites(@CurrentUser() user: AuthUser) {
    return this.names.favorites(user.id);
  }

  @Put('favorites/:id')
  async favorite(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.names.favorite(user.id, id);
    return { favorite: true };
  }

  @Delete('favorites/:id')
  @HttpCode(204)
  async unfavorite(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.names.unfavorite(user.id, id);
  }

  /** Share a shortlist link (default: all favorites). */
  @Post('shares')
  share(@CurrentUser() user: AuthUser, @Body({ schema: z.object({ title: z.string().trim().max(100).optional(), nameIds: z.array(z.uuid()).max(200).optional() }) }) b: { title?: string; nameIds?: string[] }) {
    return this.names.createShare(user.id, b);
  }
}

const syncFavorite = z.object({ id: z.uuid(), clientUpdatedAt: z.coerce.date() });

@Module({ controllers: [NamesPublicController, NamesUserController, NamesAdmin], providers: [NamesService] })
export class NamesModule implements OnModuleInit {
  constructor(
    private readonly names: NamesService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.sync.register({
      name: 'name_favorites',
      pull: (u, s) => this.names.pullFavorites(u, s),
      push: async (u, records) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        for (const record of records) {
          const parsed = syncFavorite.safeParse(record);
          if (!parsed.success) {
            result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
            continue;
          }
          try {
            if ((await this.names.favorite(u, parsed.data.id, parsed.data.clientUpdatedAt)).applied) result.applied++;
            else result.stale.push(parsed.data.id);
          } catch (error) {
            result.rejected.push({ id: parsed.data.id, reason: (error as Error).message });
          }
        }
        return result;
      },
      remove: (u, id) => this.names.unfavorite(u, id),
    });
    this.privacy.register({ name: 'names', export: (userId) => this.names.exportData(userId) });
  }
}
