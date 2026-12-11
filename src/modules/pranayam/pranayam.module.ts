import { Module, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import { PranayamAdminController, PranayamPublicController, PranayamUserController } from './pranayam.controller.js';
import { pranayamTypes } from './pranayam.schema.js';
import { logSchema, typeSchema, typeUpdateSchema } from './pranayam.schemas.js';
import { PranayamService } from './pranayam.service.js';

const TypesAdmin = createAdminCrudController({
  path: 'pranayam/types',
  module: 'pranayam',
  entityType: 'pranayam_type',
  table: pranayamTypes,
  create: typeSchema,
  update: typeUpdateSchema,
  workflow: true,
  localizedFields: ['name', 'summary', 'instructions', 'benefits', 'safetyNotes', 'contraindications'],
  labelField: 'name',
  searchColumns: () => [pranayamTypes.slug, pranayamTypes.name],
  orderColumn: () => pranayamTypes.sortOrder,
});

const syncLog = logSchema.extend({ id: z.uuid(), clientUpdatedAt: z.coerce.date() });

@Module({
  controllers: [PranayamPublicController, PranayamUserController, PranayamAdminController, TypesAdmin],
  providers: [PranayamService],
  exports: [PranayamService],
})
export class PranayamModule implements OnModuleInit {
  constructor(
    private readonly pranayam: PranayamService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.sync.register({
      name: 'pranayam_sessions',
      pull: (userId, since) => this.pranayam.pull(userId, since),
      push: async (userId, records) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        for (const record of records) {
          const parsed = syncLog.safeParse(record);
          if (!parsed.success) {
            result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
            continue;
          }
          try {
            const res = await this.pranayam.log(userId, parsed.data);
            if (res.applied) result.applied++;
            else result.stale.push(parsed.data.id);
          } catch (error) {
            result.rejected.push({ id: parsed.data.id, reason: (error as Error).message });
          }
        }
        return result;
      },
      remove: async (userId, id) => (await this.pranayam.deleteLog(userId, id), true),
    });
    this.privacy.register({ name: 'pranayam', export: (userId) => this.pranayam.exportData(userId) });
  }
}
