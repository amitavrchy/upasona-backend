import { Module, type OnModuleInit } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { isoDate } from '../../common/time/dates.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import { ScriptureAdminController, ScripturePublicController, ScriptureUserController } from './scripture.controller.js';
import { ScriptureImportService } from './scripture.import.js';
import { ScriptureReminders } from './scripture.reminders.js';
import { readingPlans, scriptureChapters, scriptureCommentaries, scriptureTexts, scriptureVerses } from './scripture.schema.js';
import { chapterSchema, commentarySchema, planSchema, textSchema, verseSchema } from './scripture.schemas.js';
import { ScriptureService, sortKeyOf } from './scripture.service.js';

const TextsAdmin = createAdminCrudController({
  path: 'scripture/texts',
  module: 'scripture',
  entityType: 'scripture_text',
  table: scriptureTexts,
  create: textSchema,
  update: textSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [scriptureTexts.slug, scriptureTexts.title],
  orderColumn: () => scriptureTexts.sortOrder,
});

const ChaptersAdmin = createAdminCrudController({
  path: 'scripture/chapters',
  module: 'scripture',
  entityType: 'scripture_chapter',
  table: scriptureChapters,
  create: chapterSchema,
  update: chapterSchema.partial(),
  localizedFields: ['title', 'summary'],
  labelField: 'title',
  filters: z.object({ textId: z.uuid().optional() }),
  where: (f) => (f.textId ? eq(scriptureChapters.textId, f.textId) : undefined),
  orderColumn: () => scriptureChapters.number,
});

const withSortKey = (d: Record<string, unknown>) =>
  typeof d.chapter === 'number' && typeof d.number === 'number' ? { ...d, sortKey: sortKeyOf(d.chapter, d.number) } : d;

const VersesAdmin = createAdminCrudController({
  path: 'scripture/verses',
  module: 'scripture',
  entityType: 'scripture_verse',
  table: scriptureVerses,
  create: verseSchema,
  update: verseSchema.partial(),
  workflow: true,
  localizedFields: ['transliteration', 'translation'],
  labelField: 'devanagari',
  searchColumns: () => [scriptureVerses.devanagari, scriptureVerses.translation],
  filters: z.object({ textId: z.uuid().optional(), chapter: z.coerce.number().int().optional() }),
  where: (f) => and(f.textId ? eq(scriptureVerses.textId, f.textId) : undefined, f.chapter ? eq(scriptureVerses.chapter, f.chapter) : undefined),
  orderColumn: () => scriptureVerses.sortKey,
  beforeWrite: withSortKey,
});

const CommentariesAdmin = createAdminCrudController({
  path: 'scripture/commentaries',
  module: 'scripture',
  entityType: 'scripture_commentary',
  table: scriptureCommentaries,
  create: commentarySchema,
  update: commentarySchema.partial(),
  workflow: true,
  localizedFields: ['body'],
  labelField: 'author',
  searchColumns: () => [scriptureCommentaries.author, scriptureCommentaries.body],
  filters: z.object({ verseId: z.uuid().optional() }),
  where: (f) => (f.verseId ? eq(scriptureCommentaries.verseId, f.verseId) : undefined),
});

const PlansAdmin = createAdminCrudController({
  path: 'scripture/plans',
  module: 'scripture',
  entityType: 'reading_plan',
  table: readingPlans,
  create: planSchema,
  update: planSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [readingPlans.slug, readingPlans.title],
  filters: z.object({ textId: z.uuid().optional() }),
  where: (f) => (f.textId ? eq(readingPlans.textId, f.textId) : undefined),
});

const syncEnrollment = z.object({
  id: z.uuid(),
  planId: z.uuid(),
  startedOn: isoDate,
  status: z.enum(['active', 'paused', 'completed']),
  pausedOn: isoDate.nullable().optional(),
  offsetDays: z.number().int().min(0),
  completedDays: z.array(z.number().int().min(1)).max(1000),
  reminderTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).nullable().optional(),
  clientUpdatedAt: z.coerce.date(),
});
const syncBookmark = z.object({ id: z.uuid(), verseId: z.uuid(), clientUpdatedAt: z.coerce.date() });
const syncNote = z.object({ id: z.uuid(), verseId: z.uuid(), body: z.string().min(1).max(10_000), clientUpdatedAt: z.coerce.date() });
const syncRead = z.object({ verseId: z.uuid() });

@Module({
  controllers: [ScripturePublicController, ScriptureUserController, ScriptureAdminController, TextsAdmin, ChaptersAdmin, VersesAdmin, CommentariesAdmin, PlansAdmin],
  providers: [ScriptureService, ScriptureImportService, ScriptureReminders],
  exports: [ScriptureService],
})
export class ScriptureModule implements OnModuleInit {
  constructor(
    private readonly scripture: ScriptureService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    const push =
      <T>(schema: z.ZodType<T>, apply: (userId: string, r: T) => Promise<{ applied: boolean }>, idOf: (r: T) => string) =>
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
            else result.stale.push(idOf(parsed.data));
          } catch (error) {
            result.rejected.push({ id: idOf(parsed.data), reason: (error as Error).message });
          }
        }
        return result;
      };

    this.sync.register({
      name: 'scripture_enrollments',
      pull: (u, s) => this.scripture.pullEnrollments(u, s),
      push: push(syncEnrollment, (u, r) => this.scripture.pushEnrollment(u, r), (r) => r.id),
      remove: async (u, id) => (await this.scripture.unenroll(u, id), true),
    });
    this.sync.register({
      name: 'scripture_bookmarks',
      pull: (u, s) => this.scripture.pullBookmarks(u, s),
      push: push(syncBookmark, (u, r) => this.scripture.bookmark(u, r.verseId, r.id, r.clientUpdatedAt), (r) => r.id),
      remove: (u, id) => this.scripture.removeBookmarkById(u, id),
    });
    this.sync.register({
      name: 'scripture_notes',
      pull: (u, s) => this.scripture.pullNotes(u, s),
      push: push(syncNote, (u, r) => this.scripture.saveNote(u, r.verseId, r.body, r.clientUpdatedAt, r.id), (r) => r.id),
      remove: (u, id) => this.scripture.deleteNoteById(u, id),
    });
    this.sync.register({
      name: 'scripture_reads',
      pull: (u, s) => this.scripture.pullReads(u, s),
      push: push(syncRead, async (u, r) => ({ applied: (await this.scripture.markRead(u, [r.verseId])).marked > 0 }), (r) => r.verseId),
    });
    this.privacy.register({ name: 'scripture', export: (userId) => this.scripture.exportData(userId) });
  }
}
