import { Module, type OnModuleInit } from '@nestjs/common';
import { and, eq, gte, lte } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { isoDate } from '../../common/time/dates.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import { UpasonaAdminService } from './upasona.admin.service.js';
import { UpasonaAdminController, UpasonaPublicController, UpasonaUserController } from './upasona.controller.js';
import { UpasonaReminders } from './upasona.reminders.js';
import { NUDGE_KINDS, upasonaAlarmTones, upasonaBenefitCards, upasonaNudgeTemplates, upasonaSchedules, upasonaSessions } from './upasona.schema.js';
import { alarmToneSchema, benefitCardSchema, logSchema, nudgeTemplateSchema, scheduleSchema, sessionSchema, userSettingsSchema } from './upasona.schemas.js';
import { UpasonaService } from './upasona.service.js';

const SessionsAdmin = createAdminCrudController({
  path: 'upasona/sessions',
  module: 'upasona',
  entityType: 'upasona_session',
  table: upasonaSessions,
  create: sessionSchema,
  update: sessionSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'lyrics', 'transliteration', 'meaning'],
  labelField: 'title',
  searchColumns: () => [upasonaSessions.slug, upasonaSessions.title],
});

const scheduleFilters = z.object({ regionId: z.uuid().optional(), from: isoDate.optional(), to: isoDate.optional() });
const SchedulesAdmin = createAdminCrudController({
  path: 'upasona/schedules',
  module: 'upasona',
  entityType: 'upasona_schedule',
  table: upasonaSchedules,
  create: scheduleSchema,
  update: scheduleSchema.partial(),
  filters: scheduleFilters,
  where: (f) =>
    and(
      f.regionId ? eq(upasonaSchedules.regionId, f.regionId) : undefined,
      f.from ? gte(upasonaSchedules.date, f.from) : undefined,
      f.to ? lte(upasonaSchedules.date, f.to) : undefined,
    ),
  orderColumn: () => upasonaSchedules.date,
});

const AlarmTonesAdmin = createAdminCrudController({
  path: 'upasona/alarm-tones',
  module: 'upasona',
  entityType: 'upasona_alarm_tone',
  table: upasonaAlarmTones,
  create: alarmToneSchema,
  update: alarmToneSchema.partial(),
  workflow: true,
  localizedFields: ['name'],
  labelField: 'name',
  searchColumns: () => [upasonaAlarmTones.name],
  orderColumn: () => upasonaAlarmTones.sortOrder,
});

const BenefitCardsAdmin = createAdminCrudController({
  path: 'upasona/benefit-cards',
  module: 'upasona',
  entityType: 'upasona_benefit_card',
  table: upasonaBenefitCards,
  create: benefitCardSchema,
  update: benefitCardSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'quote', 'body'],
  labelField: 'title',
  searchColumns: () => [upasonaBenefitCards.title, upasonaBenefitCards.quote, upasonaBenefitCards.reference],
});

const NudgesAdmin = createAdminCrudController({
  path: 'upasona/nudge-templates',
  module: 'upasona',
  entityType: 'upasona_nudge_template',
  table: upasonaNudgeTemplates,
  create: nudgeTemplateSchema,
  update: nudgeTemplateSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'body'],
  labelField: 'title',
  searchColumns: () => [upasonaNudgeTemplates.title, upasonaNudgeTemplates.body],
  filters: z.object({ kind: z.enum(NUDGE_KINDS).optional() }),
  where: (f) => (f.kind ? eq(upasonaNudgeTemplates.kind, f.kind) : undefined),
});

const syncLog = logSchema.extend({ id: z.uuid(), clientUpdatedAt: z.coerce.date() });
const syncSettings = userSettingsSchema.extend({ clientUpdatedAt: z.coerce.date() });

@Module({
  controllers: [UpasonaPublicController, UpasonaUserController, UpasonaAdminController, SessionsAdmin, SchedulesAdmin, AlarmTonesAdmin, BenefitCardsAdmin, NudgesAdmin],
  providers: [UpasonaService, UpasonaAdminService, UpasonaReminders],
  exports: [UpasonaService, UpasonaAdminService],
})
export class UpasonaModule implements OnModuleInit {
  constructor(
    private readonly upasona: UpasonaService,
    private readonly reminders: UpasonaReminders,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.sync.register({
      name: 'upasona_logs',
      pull: (userId, since) => this.upasona.pullLogs(userId, since),
      push: async (userId, records) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        const region = await this.upasona.regionFor(userId);
        for (const record of records) {
          const parsed = syncLog.safeParse(record);
          if (!parsed.success) {
            result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
            continue;
          }
          try {
            const res = await this.upasona.log(userId, parsed.data, region);
            if (res.applied) result.applied++;
            else result.stale.push(parsed.data.id);
          } catch (error) {
            result.rejected.push({ id: parsed.data.id, reason: (error as Error).message });
          }
        }
        if (result.applied) await this.reminders.planUser(userId);
        return result;
      },
      remove: async (userId, id) => {
        await this.upasona.deleteLog(userId, id);
        await this.reminders.planUser(userId);
        return true;
      },
    });

    this.sync.register({
      name: 'upasona_settings',
      pull: (userId, since) => this.upasona.pullSettings(userId, since),
      push: async (userId, records) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        const record = records[records.length - 1];
        if (!record) return result;
        const parsed = syncSettings.safeParse(record);
        if (!parsed.success) return { ...result, rejected: [{ id: userId, reason: parsed.error.issues[0]?.message ?? 'invalid' }] };
        try {
          const res = await this.upasona.updateSettings(userId, parsed.data);
          if (res.applied) {
            result.applied = 1;
            await this.reminders.planUser(userId);
          } else result.stale.push(userId);
        } catch (error) {
          result.rejected.push({ id: userId, reason: (error as Error).message });
        }
        return result;
      },
    });

    this.privacy.register({ name: 'upasona', export: (userId) => this.upasona.exportData(userId) });
  }
}
