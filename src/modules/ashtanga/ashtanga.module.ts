import { Module, type OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import { PranayamModule } from '../pranayam/pranayam.module.js';
import { AshtangaPublicController, AshtangaUserController } from './ashtanga.controller.js';
import { ASHTANGA_LIMBS, ashtangaItems, ashtangaLimbs, ashtangaPrompts } from './ashtanga.schema.js';
import { daySchema, isoDate, itemSchema, journalSchema, limbSchema, promptSchema } from './ashtanga.schemas.js';
import { AshtangaService } from './ashtanga.service.js';

const LimbsAdmin = createAdminCrudController({
  path: 'ashtanga/limbs',
  module: 'ashtanga',
  entityType: 'ashtanga_limb',
  table: ashtangaLimbs,
  create: limbSchema,
  update: limbSchema.partial(),
  workflow: true,
  localizedFields: ['name', 'summary', 'description'],
  labelField: 'name',
  orderColumn: () => ashtangaLimbs.sortOrder,
});

const ItemsAdmin = createAdminCrudController({
  path: 'ashtanga/items',
  module: 'ashtanga',
  entityType: 'ashtanga_item',
  table: ashtangaItems,
  create: itemSchema,
  update: itemSchema.partial(),
  workflow: true,
  localizedFields: ['name', 'description'],
  labelField: 'name',
  searchColumns: () => [ashtangaItems.key, ashtangaItems.name],
  filters: z.object({ limb: z.enum(['yama', 'niyama']).optional() }),
  where: (f) => (f.limb ? eq(ashtangaItems.limb, f.limb) : undefined),
  orderColumn: () => ashtangaItems.sortOrder,
});

const PromptsAdmin = createAdminCrudController({
  path: 'ashtanga/prompts',
  module: 'ashtanga',
  entityType: 'ashtanga_prompt',
  table: ashtangaPrompts,
  create: promptSchema,
  update: promptSchema.partial(),
  workflow: true,
  localizedFields: ['text'],
  labelField: 'text',
  searchColumns: () => [ashtangaPrompts.text],
  filters: z.object({ limb: z.enum(ASHTANGA_LIMBS).optional() }),
  where: (f) => (f.limb ? eq(ashtangaPrompts.limb, f.limb) : undefined),
});

const syncDay = daySchema.extend({ id: z.uuid(), date: isoDate, clientUpdatedAt: z.coerce.date() });
const syncEntry = journalSchema.extend({ id: z.uuid(), clientUpdatedAt: z.coerce.date() });

@Module({
  imports: [PranayamModule],
  controllers: [AshtangaPublicController, AshtangaUserController, LimbsAdmin, ItemsAdmin, PromptsAdmin],
  providers: [AshtangaService],
})
export class AshtangaModule implements OnModuleInit {
  constructor(
    private readonly ashtanga: AshtangaService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    const push =
      <T extends { id: string }>(schema: z.ZodType<T>, apply: (userId: string, r: T) => Promise<{ applied: boolean }>) =>
      async (userId: string, records: Record<string, unknown>[]) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        for (const record of records) {
          const parsed = schema.safeParse(record);
          if (!parsed.success) {
            result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
            continue;
          }
          try {
            if ((await apply(userId, parsed.data)).applied) result.applied++;
            else result.stale.push(parsed.data.id);
          } catch (error) {
            result.rejected.push({ id: parsed.data.id, reason: (error as Error).message });
          }
        }
        return result;
      };

    this.sync.register({
      name: 'ashtanga_days',
      pull: (userId, since) => this.ashtanga.pullDays(userId, since),
      push: push(syncDay, (userId, r) => this.ashtanga.saveDay(userId, r.date, r)),
    });
    this.sync.register({
      name: 'ashtanga_journal',
      pull: (userId, since) => this.ashtanga.pullJournal(userId, since),
      push: push(syncEntry, (userId, r) => this.ashtanga.saveEntry(userId, r)),
      remove: async (userId, id) => (await this.ashtanga.deleteEntry(userId, id), true),
    });
    this.privacy.register({ name: 'ashtanga', export: (userId) => this.ashtanga.exportData(userId) });
  }
}
