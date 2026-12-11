import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, ilike, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from '../../db/database.js';
import { sources } from '../../db/core.schema.js';
import { parseCsv } from '../../common/content/csv.js';
import { PermissionsService } from '../rbac/permissions.service.js';
import type { AuthUser } from '../users/user.types.js';
import { scriptureChapters, scriptureCommentaries, scriptureTexts, scriptureVerses } from './scripture.schema.js';
import { verseImportRow } from './scripture.schemas.js';
import { ScriptureService, sortKeyOf } from './scripture.service.js';

/**
 * Bulk verse import (CSV with dotted headers, or JSON rows). Validates every row first;
 * writes nothing unless all rows are valid. Upserts by text/chapter/verse, creates missing
 * chapters, and adds a commentary per row when given (resolving its source by name).
 */
@Injectable()
export class ScriptureImportService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly permissions: PermissionsService,
    private readonly scripture: ScriptureService,
  ) {}

  async run(
    input: { textId: string; format: 'json' | 'csv'; data: string | Record<string, unknown>[]; dryRun: boolean; publish: boolean; license: string; sourceId?: string | null },
    actor: AuthUser,
  ) {
    const [text] = await this.db.select().from(scriptureTexts).where(eq(scriptureTexts.id, input.textId));
    if (!text) throw new BadRequestException('Unknown text');
    let raw: Record<string, unknown>[];
    try {
      raw = Array.isArray(input.data) ? input.data : input.format === 'csv' ? parseCsv(input.data) : (JSON.parse(input.data) as Record<string, unknown>[]);
    } catch (error) {
      throw new BadRequestException(`Could not read the ${input.format.toUpperCase()}: ${(error as Error).message}`);
    }
    if (!Array.isArray(raw) || raw.length > 5000) throw new BadRequestException('Give 1–5000 rows');
    if (input.publish && !(await this.permissions.can(actor.role, 'scripture', 'publish'))) {
      throw new BadRequestException('Publishing on import needs publish permission');
    }

    const errors: { row: number; field?: string; message: string }[] = [];
    const rows: z.infer<typeof verseImportRow>[] = [];
    const seen = new Set<string>();
    const sourceNames = new Map<string, string | null>();
    for (const [i, r] of raw.entries()) {
      const rowNo = input.format === 'csv' ? i + 2 : i + 1;
      const parsed = verseImportRow.safeParse(r);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) errors.push({ row: rowNo, field: issue.path.join('.'), message: issue.message });
        continue;
      }
      const key = `${parsed.data.chapter}.${parsed.data.verse}`;
      if (seen.has(key)) {
        errors.push({ row: rowNo, message: `Verse ${key} appears twice` });
        continue;
      }
      seen.add(key);
      const src = parsed.data.commentary?.source;
      if (src && !sourceNames.has(src)) {
        const [found] = await this.db.select({ id: sources.id }).from(sources).where(ilike(sources.name, src));
        sourceNames.set(src, found?.id ?? null);
      }
      if (parsed.data.commentary) {
        const sourceId = src ? sourceNames.get(src) : input.sourceId;
        if (!sourceId) {
          errors.push({ row: rowNo, field: 'commentary.source', message: src ? `Unknown source "${src}"` : 'A commentary needs a source' });
          continue;
        }
      }
      rows.push(parsed.data);
    }
    const report = { total: raw.length, valid: rows.length, errors };
    if (input.dryRun || errors.length) return { ...report, created: 0, updated: 0, commentaries: 0 };

    const status = input.publish ? 'published' : 'draft';
    let created = 0;
    let updated = 0;
    let commentaries = 0;
    await this.db.transaction(async (tx) => {
      const chapterIds = new Map<number, string>();
      for (const r of rows) {
        let chapterId = chapterIds.get(r.chapter);
        if (!chapterId) {
          const [ch] = await tx
            .insert(scriptureChapters)
            .values({ textId: text.id, number: r.chapter, title: r.chapter_title?.bn ? (r.chapter_title as { bn: string }) : { bn: `অধ্যায় ${r.chapter}`, en: `Chapter ${r.chapter}` } })
            .onConflictDoUpdate({
              target: [scriptureChapters.textId, scriptureChapters.number],
              set: r.chapter_title?.bn ? { title: r.chapter_title as { bn: string } } : { number: r.chapter },
            })
            .returning({ id: scriptureChapters.id });
          chapterId = ch.id;
          chapterIds.set(r.chapter, chapterId);
        }
        const values = {
          textId: text.id,
          chapterId,
          chapter: r.chapter,
          number: r.verse,
          sortKey: sortKeyOf(r.chapter, r.verse),
          devanagari: r.devanagari,
          transliteration: r.transliteration ?? null,
          wordMeanings: r.word_meanings ?? [],
          translation: r.translation,
          audioKey: r.audio_key ?? null,
          license: input.license,
          sourceId: input.sourceId ?? null,
          status: status as 'draft' | 'published',
          publishedAt: input.publish ? new Date() : null,
          createdBy: actor.id,
          updatedBy: actor.id,
        };
        const [v] = await tx
          .insert(scriptureVerses)
          .values(values)
          .onConflictDoUpdate({
            target: [scriptureVerses.textId, scriptureVerses.chapter, scriptureVerses.number],
            set: {
              devanagari: values.devanagari,
              transliteration: values.transliteration,
              wordMeanings: values.wordMeanings,
              translation: values.translation,
              audioKey: values.audioKey,
              license: values.license,
              sourceId: values.sourceId,
              updatedBy: actor.id,
              version: sql`${scriptureVerses.version} + 1`,
              ...(input.publish ? { status: 'published' as const, publishedAt: new Date() } : {}),
            },
          })
          .returning({ id: scriptureVerses.id, inserted: sql<boolean>`(xmax = 0)` });
        if (v.inserted) created++;
        else updated++;
        if (r.commentary) {
          const sourceId = (r.commentary.source ? sourceNames.get(r.commentary.source) : input.sourceId) as string;
          await tx.delete(scriptureCommentaries).where(and(eq(scriptureCommentaries.verseId, v.id), eq(scriptureCommentaries.author, r.commentary.author)));
          await tx.insert(scriptureCommentaries).values({
            verseId: v.id,
            author: r.commentary.author,
            tradition: r.commentary.tradition ?? text.tradition,
            body: r.commentary.body,
            sourceId,
            license: input.license,
            status,
            publishedAt: input.publish ? new Date() : null,
            createdBy: actor.id,
            updatedBy: actor.id,
          });
          commentaries++;
        }
      }
    });
    await this.scripture.invalidate();
    return { ...report, created, updated, commentaries };
  }
}
