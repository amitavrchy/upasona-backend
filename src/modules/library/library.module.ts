import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { libraryBooks, libraryCategories } from './library.schema.js';
import { LibraryService } from './library.service.js';

const categoryBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,60}$/),
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  sortOrder: z.number().int().default(0),
});
const categorySchema = categoryBase.superRefine(rejectOutOfScope(['name', 'slug', 'description']));

const bookBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  title: localizedText,
  author: z.string().max(200).nullable().optional(),
  description: optionalLocalizedText.nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  language: z.enum(['bn', 'en', 'hi', 'sa']).default('bn'),
  pdfKey: z.string().min(1).max(300),
  coverKey: z.string().max(300).nullable().optional(),
  ...contentMeta,
  // Every PDF must carry a real license.
  license: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((l) => l.toLowerCase() !== 'unspecified', 'A license is required for every PDF'),
});
const bookSchema = bookBase.superRefine(rejectOutOfScope(['title', 'slug', 'description']));

const CategoriesAdmin = createAdminCrudController({
  path: 'library/categories',
  module: 'library',
  entityType: 'library_category',
  table: libraryCategories,
  create: categorySchema,
  update: categoryBase.partial().superRefine(rejectOutOfScope(['name', 'slug', 'description'])),
  localizedFields: ['name', 'description'],
  labelField: 'name',
  orderColumn: () => libraryCategories.sortOrder,
});

const BooksAdmin = createAdminCrudController({
  path: 'library/books',
  module: 'library',
  entityType: 'library_book',
  table: libraryBooks,
  create: bookSchema,
  update: bookBase.partial().superRefine(rejectOutOfScope(['title', 'slug', 'description'])),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [libraryBooks.slug, libraryBooks.title, libraryBooks.author],
  filters: z.object({ categoryId: z.uuid().optional() }),
  where: (f) => (f.categoryId ? eq(libraryBooks.categoryId, f.categoryId) : undefined),
});

const listQuery = z.object({
  categoryId: z.uuid().optional(),
  tag: z.string().max(40).optional(),
  language: z.enum(['bn', 'en', 'hi', 'sa']).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
});
const positionSchema = z.object({ page: z.number().int().min(1), zoom: z.number().min(0.25).max(8).default(1), clientUpdatedAt: z.coerce.date().optional() });
const bookmarkSchema = z.object({ id: z.uuid().optional(), page: z.number().int().min(1), label: z.string().max(200).nullable().optional(), clientUpdatedAt: z.coerce.date().optional() });

@ApiTags('library')
@Public()
@Controller('library')
export class LibraryPublicController {
  constructor(private readonly library: LibraryService) {}

  @Get('categories')
  categories() {
    return this.library.categories();
  }

  @Get('books')
  books(@Query({ schema: listQuery }) q: z.infer<typeof listQuery>) {
    return this.library.books(q);
  }

  /** Signed download URLs and versions for books kept offline (max 200). */
  @Post('offline-manifest')
  @HttpCode(200)
  manifest(@Body({ schema: z.object({ bookIds: z.array(z.uuid()).max(200) }) }) b: { bookIds: string[] }) {
    return this.library.offlineManifest(b.bookIds);
  }

  /** Book detail with signed PDF URLs (reader and offline download). */
  @Get('books/:id')
  book(@Param('id', { schema: z.string().min(1).max(80) }) id: string) {
    return this.library.book(id);
  }

  @Get('books/:id/search')
  search(@Param('id', { schema: uuidParam }) id: string, @Query({ schema: z.object({ q: z.string().trim().min(2).max(100) }) }) q: { q: string }) {
    return this.library.search(id, q.q);
  }
}

@ApiTags('library')
@ApiBearerAuth()
@Can.Anyone()
@Controller('library')
export class LibraryUserController {
  constructor(private readonly library: LibraryService) {}

  @Get('recent')
  recent(@CurrentUser() user: AuthUser) {
    return this.library.recent(user.id);
  }

  @Get('books/:id/position')
  position(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.library.position(user.id, id);
  }

  @Put('books/:id/position')
  async savePosition(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: positionSchema }) b: z.infer<typeof positionSchema>) {
    return (await this.library.savePosition(user.id, id, b.page, b.zoom, b.clientUpdatedAt)).row;
  }

  @Get('bookmarks')
  bookmarks(@CurrentUser() user: AuthUser, @Query({ schema: z.object({ bookId: z.uuid().optional() }) }) q: { bookId?: string }) {
    return this.library.bookmarks(user.id, q.bookId);
  }

  @Post('books/:id/bookmarks')
  async addBookmark(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: bookmarkSchema }) b: z.infer<typeof bookmarkSchema>) {
    return (await this.library.saveBookmark(user.id, { ...b, bookId: id })).row;
  }

  @Delete('bookmarks/:id')
  @HttpCode(204)
  deleteBookmark(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.library.deleteBookmark(user.id, id);
  }
}

@ApiTags('admin:library')
@ApiBearerAuth()
@Controller('admin/library')
export class LibraryAdminController {
  constructor(private readonly library: LibraryService) {}

  /** Re-extract a book's text (search index) now. */
  @Post('books/:id/reindex')
  @AdminAccess('library', 'write')
  @HttpCode(200)
  reindex(@Param('id', { schema: uuidParam }) id: string) {
    return this.library.index(id);
  }
}

const syncPosition = z.object({ bookId: z.uuid(), page: z.number().int().min(1), zoom: z.number().min(0.25).max(8).default(1), clientUpdatedAt: z.coerce.date() });
const syncBookmark = bookmarkSchema.extend({ id: z.uuid(), bookId: z.uuid(), clientUpdatedAt: z.coerce.date() });

@Module({
  controllers: [LibraryPublicController, LibraryUserController, LibraryAdminController, CategoriesAdmin, BooksAdmin],
  providers: [LibraryService],
  exports: [LibraryService],
})
export class LibraryModule implements OnModuleInit {
  constructor(
    private readonly library: LibraryService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    const run = async <T>(records: Record<string, unknown>[], schema: z.ZodType<T>, apply: (r: T) => Promise<{ applied: boolean }>, idOf: (r: T) => string) => {
      const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
      for (const record of records) {
        const parsed = schema.safeParse(record);
        if (!parsed.success) {
          result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
          continue;
        }
        try {
          if ((await apply(parsed.data)).applied) result.applied++;
          else result.stale.push(idOf(parsed.data));
        } catch (error) {
          result.rejected.push({ id: idOf(parsed.data), reason: (error as Error).message });
        }
      }
      return result;
    };
    this.sync.register({
      name: 'library_positions',
      pull: (u, s) => this.library.pullPositions(u, s),
      push: (u, records) => run(records, syncPosition, (r) => this.library.savePosition(u, r.bookId, r.page, r.zoom, r.clientUpdatedAt), (r) => r.bookId),
    });
    this.sync.register({
      name: 'library_bookmarks',
      pull: (u, s) => this.library.pullBookmarks(u, s),
      push: (u, records) => run(records, syncBookmark, (r) => this.library.saveBookmark(u, r), (r) => r.id),
      remove: async (u, id) => (await this.library.deleteBookmark(u, id), true),
    });
    this.privacy.register({ name: 'library', export: (userId) => this.library.exportData(userId) });
  }
}
