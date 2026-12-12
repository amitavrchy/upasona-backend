import { randomUUID } from 'node:crypto';
import { Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, arrayContains, asc, desc, eq, gt, ilike, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { extractText, getDocumentProxy } from 'unpdf';
import type { Database } from '../../db/database.js';
import { sources } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { newerThanStored } from '../sync/lww.js';
import { MediaService } from '../media/media.service.js';
import { libraryBookmarks, libraryBookPages, libraryBooks, libraryCategories, libraryPositions } from './library.schema.js';
import { SyncService } from '../sync/sync.service.js';
import { ref } from '../../db/ref.js';

const bookSummary = {
  id: libraryBooks.id,
  slug: libraryBooks.slug,
  title: libraryBooks.title,
  author: libraryBooks.author,
  description: libraryBooks.description,
  categoryId: libraryBooks.categoryId,
  tags: libraryBooks.tags,
  language: libraryBooks.language,
  coverKey: libraryBooks.coverKey,
  pageCount: libraryBooks.pageCount,
  fileSize: libraryBooks.fileSize,
  license: libraryBooks.license,
  attribution: libraryBooks.attribution,
  sourceName: sources.name,
  sourceUrl: sources.url,
  publishedAt: libraryBooks.publishedAt,
};

/** Snippet of text around the first match. */
export function snippet(text: string, q: string, radius = 80) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text.slice(0, radius * 2);
  return `${i > radius ? '…' : ''}${text.slice(Math.max(0, i - radius), i + q.length + radius)}${i + q.length + radius < text.length ? '…' : ''}`;
}

@Injectable()
export class LibraryService implements OnModuleInit {
  private readonly logger = new Logger(LibraryService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly scheduler: SchedulerService,
    private readonly sync: SyncService,
  ) {}

  onModuleInit() {
    this.scheduler.register({ name: 'library.index-pending', every: 120_000, handler: () => this.indexPending() });
  }

  categories() {
    return this.cache.wrap(publicCacheKey('library', 'categories'), 300, () =>
      this.db
        .select({
          id: libraryCategories.id,
          slug: libraryCategories.slug,
          name: libraryCategories.name,
          description: libraryCategories.description,
          books: sql<number>`(select count(*) from library_books b where b.category_id = ${ref(libraryCategories.id)} and b.status = 'published')`.mapWith(Number),
        })
        .from(libraryCategories)
        .orderBy(asc(libraryCategories.sortOrder), asc(libraryCategories.slug)),
    );
  }

  async books(q: { categoryId?: string; tag?: string; language?: string; q?: string; limit: number; cursor?: string }) {
    const cursor = decodeCursor(q.cursor);
    const term = q.q ? `%${q.q.replace(/[%_]/g, '\\$&')}%` : null;
    const rows = await this.db
      .select(bookSummary)
      .from(libraryBooks)
      .leftJoin(sources, eq(sources.id, libraryBooks.sourceId))
      .where(
        and(
          eq(libraryBooks.status, 'published'),
          q.categoryId ? eq(libraryBooks.categoryId, q.categoryId) : undefined,
          q.tag ? arrayContains(libraryBooks.tags, [q.tag]) : undefined,
          q.language ? eq(libraryBooks.language, q.language) : undefined,
          term ? or(ilike(sql`${libraryBooks.title}::text`, term), ilike(libraryBooks.author, term)) : undefined,
          cursor ? sql`(${libraryBooks.publishedAt}, ${libraryBooks.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
        ),
      )
      .orderBy(desc(libraryBooks.publishedAt), desc(libraryBooks.id))
      .limit(q.limit + 1);
    const items = await this.media.withUrls(rows.slice(0, q.limit));
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > q.limit && last ? encodeCursor([last.publishedAt as Date, last.id]) : null };
  }

  /** Detail with a signed PDF URL (inline for the reader, and a download URL for offline). */
  async book(idOrSlug: string) {
    const [row] = await this.db
      .select({ ...bookSummary, pdfKey: libraryBooks.pdfKey })
      .from(libraryBooks)
      .leftJoin(sources, eq(sources.id, libraryBooks.sourceId))
      .where(and(eq(libraryBooks.status, 'published'), or(sql`${libraryBooks.id}::text = ${idOrSlug}`, eq(libraryBooks.slug, idOrSlug))));
    if (!row) throw new NotFoundException();
    const { pdfKey, ...rest } = row;
    const [withCover] = await this.media.withUrls([rest]);
    return {
      ...withCover,
      pdfUrl: await this.media.url(pdfKey),
      downloadUrl: await this.media.url(pdfKey, { download: `${row.slug}.pdf` }),
    };
  }

  /**
   * Re-sign download URLs for books saved offline. `version` and `updatedAt` tell the app whether
   * its copy is outdated; ids missing from the result were unpublished and should be removed.
   */
  async offlineManifest(bookIds: string[]) {
    if (!bookIds.length) return [];
    const rows = await this.db
      .select({ id: libraryBooks.id, slug: libraryBooks.slug, title: libraryBooks.title, fileSize: libraryBooks.fileSize, pageCount: libraryBooks.pageCount, version: libraryBooks.version, updatedAt: libraryBooks.updatedAt, pdfKey: libraryBooks.pdfKey, coverKey: libraryBooks.coverKey })
      .from(libraryBooks)
      .where(and(eq(libraryBooks.status, 'published'), inArray(libraryBooks.id, bookIds)));
    return Promise.all(
      rows.map(async ({ pdfKey, coverKey, ...r }) => ({
        ...r,
        coverUrl: await this.media.url(coverKey),
        downloadUrl: await this.media.url(pdfKey, { download: `${r.slug}.pdf` }),
      })),
    );
  }

  /** Search inside a book's text: matching pages with snippets. */
  async search(bookId: string, q: string, limit = 50) {
    const term = `%${q.replace(/[%_]/g, '\\$&')}%`;
    const rows = await this.db
      .select({ page: libraryBookPages.page, text: libraryBookPages.text })
      .from(libraryBookPages)
      .innerJoin(libraryBooks, eq(libraryBooks.id, libraryBookPages.bookId))
      .where(and(eq(libraryBookPages.bookId, bookId), eq(libraryBooks.status, 'published'), ilike(libraryBookPages.text, term)))
      .orderBy(asc(libraryBookPages.page))
      .limit(limit);
    return { query: q, results: rows.map((r) => ({ page: r.page, snippet: snippet(r.text, q) })) };
  }

  // ---------- text extraction ----------

  /** Extract text for books never indexed or changed since. */
  async indexPending() {
    const pending = await this.db
      .select({ id: libraryBooks.id })
      .from(libraryBooks)
      .where(and(sql`${libraryBooks.status} <> 'archived'`, or(isNull(libraryBooks.textIndexedAt), lt(libraryBooks.textIndexedAt, libraryBooks.updatedAt))))
      .limit(5);
    for (const b of pending) await this.index(b.id).catch((e: Error) => this.logger.warn(`Indexing ${b.id} failed: ${e.message}`));
    return pending.length;
  }

  async index(bookId: string) {
    const [book] = await this.db.select({ pdfKey: libraryBooks.pdfKey }).from(libraryBooks).where(eq(libraryBooks.id, bookId));
    if (!book) throw new NotFoundException();
    const buffer = await this.media.getBuffer(book.pdfKey);
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    await this.db.transaction(async (tx) => {
      await tx.delete(libraryBookPages).where(eq(libraryBookPages.bookId, bookId));
      const pages = text.map((t, i) => ({ bookId, page: i + 1, text: t.replace(/\s+/g, ' ').trim() })).filter((p) => p.text);
      for (let i = 0; i < pages.length; i += 200) await tx.insert(libraryBookPages).values(pages.slice(i, i + 200));
      // Not $onUpdate: setting updatedAt equal keeps the book from looking changed again.
      await tx.execute(sql`update library_books set page_count = ${totalPages}, file_size = ${buffer.length}, text_indexed_at = now(), updated_at = now() where id = ${bookId}`);
    });
    await this.cache.delPrefix('pub:library:');
    return { pages: totalPages };
  }

  // ---------- reading state ----------

  async position(userId: string, bookId: string) {
    const [p] = await this.db.select().from(libraryPositions).where(and(eq(libraryPositions.userId, userId), eq(libraryPositions.bookId, bookId)));
    return p ?? null;
  }

  async savePosition(userId: string, bookId: string, page: number, zoom: number, clientUpdatedAt = new Date()) {
    const values = { userId, bookId, page, zoom, clientUpdatedAt };
    const [row] = await this.db
      .insert(libraryPositions)
      .values(values)
      .onConflictDoUpdate({ target: [libraryPositions.userId, libraryPositions.bookId], set: { page, zoom, clientUpdatedAt }, where: newerThanStored(libraryPositions.clientUpdatedAt) })
      .returning();
    return { row: row ?? (await this.position(userId, bookId)), applied: !!row };
  }

  /** Books the user has opened, most recent first ("continue reading"). */
  async recent(userId: string) {
    const rows = await this.db
      .select({ ...bookSummary, page: libraryPositions.page, readAt: libraryPositions.updatedAt })
      .from(libraryPositions)
      .innerJoin(libraryBooks, eq(libraryBooks.id, libraryPositions.bookId))
      .leftJoin(sources, eq(sources.id, libraryBooks.sourceId))
      .where(and(eq(libraryPositions.userId, userId), eq(libraryBooks.status, 'published')))
      .orderBy(desc(libraryPositions.updatedAt))
      .limit(20);
    return this.media.withUrls(rows);
  }

  bookmarks(userId: string, bookId?: string) {
    return this.db
      .select()
      .from(libraryBookmarks)
      .where(and(eq(libraryBookmarks.userId, userId), bookId ? eq(libraryBookmarks.bookId, bookId) : undefined))
      .orderBy(asc(libraryBookmarks.bookId), asc(libraryBookmarks.page));
  }

  async saveBookmark(userId: string, r: { id?: string; bookId: string; page: number; label?: string | null; clientUpdatedAt?: Date }) {
    const values = { id: r.id ?? randomUUID(), userId, bookId: r.bookId, page: r.page, label: r.label ?? null, clientUpdatedAt: r.clientUpdatedAt ?? new Date() };
    const [row] = await this.db
      .insert(libraryBookmarks)
      .values(values)
      .onConflictDoUpdate({
        target: libraryBookmarks.id,
        set: { page: values.page, label: values.label, clientUpdatedAt: values.clientUpdatedAt },
        where: and(newerThanStored(libraryBookmarks.clientUpdatedAt), eq(libraryBookmarks.userId, userId)),
      })
      .returning();
    return { row, applied: !!row };
  }

  async deleteBookmark(userId: string, id: string) {
    const rows = await this.db.delete(libraryBookmarks).where(and(eq(libraryBookmarks.id, id), eq(libraryBookmarks.userId, userId))).returning({ id: libraryBookmarks.id });
    if (!rows.length) throw new NotFoundException();
    await this.sync.tombstone(userId, 'library_bookmarks', id);
  }

  pullPositions(userId: string, since: Date | null) {
    return this.db
      .select()
      .from(libraryPositions)
      .where(and(eq(libraryPositions.userId, userId), since ? gt(libraryPositions.updatedAt, since) : undefined))
      .then((rows) => rows.map((r) => ({ id: r.bookId, ...r })));
  }

  pullBookmarks(userId: string, since: Date | null) {
    return this.db.select().from(libraryBookmarks).where(and(eq(libraryBookmarks.userId, userId), since ? gt(libraryBookmarks.updatedAt, since) : undefined));
  }

  async exportData(userId: string) {
    const [positions, bookmarks] = await Promise.all([
      this.db.select().from(libraryPositions).where(eq(libraryPositions.userId, userId)),
      this.db.select().from(libraryBookmarks).where(eq(libraryBookmarks.userId, userId)),
    ]);
    return { positions, bookmarks };
  }
}
