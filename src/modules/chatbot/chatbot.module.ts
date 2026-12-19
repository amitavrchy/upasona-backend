import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query, Res, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { ReqLocale } from '../../common/http/locale.decorator.js';
import type { Locale } from '../../common/localized.js';
import { QUEUES } from '../../common/queue/queue.module.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { tradition, type Tradition } from '../../db/columns.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { ChatIngestProcessor, ChatIngestService } from './chatbot.ingest.js';
import { ANSWERER, EMBEDDINGS, answerer, embeddingProvider } from './chatbot.providers.js';
import { CHAT_DOC_KINDS, CHAT_DOC_STATUS, CHAT_STATUS, chatBlocklist, chatSites } from './chatbot.schema.js';
import { ChatbotService, type ChatEvent } from './chatbot.service.js';
import { PremiumFeature } from '../premium/premium.decorator.js';

const traditions = z.array(z.enum(tradition.enumValues)).max(10).optional();
const askSchema = z.object({
  question: z.string().trim().min(2).max(1000),
  conversationId: z.uuid().optional(),
  traditions,
  /** false → one JSON response instead of an SSE stream. */
  stream: z.boolean().default(true),
});
type AskBody = z.infer<typeof askSchema>;

// ---------- admin: sites and blocklist (factory CRUD with audit) ----------

const httpUrl = z.url({ protocol: /^https?$/ }).max(500);
const siteBase = z.object({
  name: z.string().trim().min(2).max(120),
  baseUrl: httpUrl,
  allowedPaths: z.array(z.string().regex(/^\/[^\s]*$/, 'Paths start with /').max(200)).max(50).default([]),
  tradition: z.enum(tradition.enumValues).default('general'),
  enabled: z.boolean().default(true),
  maxPages: z.number().int().min(1).max(5000).default(200),
  recrawlDays: z.number().int().min(1).max(365).default(7),
  ...contentMeta,
});
const siteGuard = rejectOutOfScope(['name', 'baseUrl', 'allowedPaths']);

const SitesAdmin = createAdminCrudController({
  path: 'chatbot/sites',
  module: 'chatbot',
  entityType: 'chat_site',
  table: chatSites,
  create: siteBase.superRefine(siteGuard),
  update: siteBase.partial().superRefine(siteGuard),
  labelField: 'name',
  searchColumns: () => [chatSites.name, chatSites.baseUrl],
  orderColumn: () => chatSites.name,
});

const blockBase = z
  .object({
    pattern: z.string().trim().min(2).max(300),
    kind: z.enum(['keyword', 'regex']).default('keyword'),
    reason: z.string().trim().max(300).nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .superRefine((b, ctx) => {
    if (b.kind !== 'regex' || !b.pattern) return;
    try {
      new RegExp(b.pattern, 'iu');
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid regular expression', path: ['pattern'] });
    }
  });

// Writes drop `pub:chatbot:*`, which includes the cached blocklist.
const BlocklistAdmin = createAdminCrudController({
  path: 'chatbot/blocklist',
  module: 'chatbot',
  entityType: 'chat_blocklist',
  table: chatBlocklist,
  create: blockBase,
  update: z.object({
    pattern: z.string().trim().min(2).max(300).optional(),
    kind: z.enum(['keyword', 'regex']).optional(),
    reason: z.string().trim().max(300).nullable().optional(),
    enabled: z.boolean().optional(),
  }),
  labelField: 'pattern',
  searchColumns: () => [chatBlocklist.pattern],
  orderColumn: () => chatBlocklist.pattern,
});

// ---------- user ----------

@ApiTags('chatbot')
@ApiBearerAuth()
@Can.Anyone()
@PremiumFeature('chatbot')
@Controller('chat')
export class ChatController {
  constructor(private readonly chat: ChatbotService) {}

  /**
   * Ask a question. Streams Server-Sent Events: `meta` (sources), `delta` (text),
   * `citation`, `replace` (text swapped, e.g. for "not found"), `done`; or JSON with stream=false.
   * Answers come only from approved sources and always carry citations.
   */
  @Post('ask')
  @ApiProduces('text/event-stream', 'application/json')
  async ask(@CurrentUser() user: AuthUser, @Body({ schema: askSchema }) b: AskBody, @ReqLocale() locale: Locale, @Res() res: Response) {
    await this.chat.checkRate(user.id);
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const input = { question: b.question, conversationId: b.conversationId, traditions: b.traditions as Tradition[] | undefined, locale };
    if (!b.stream) {
      const events: ChatEvent[] = [];
      const result = await this.chat.ask(user.id, input, (e) => events.push(e), abort.signal);
      res.status(200).json({ ...result, sources: events.find((e) => e.event === 'meta')?.data.sources ?? [] });
      return;
    }
    let open = false;
    const send = (e: ChatEvent) => {
      if (!open) {
        res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        open = true;
      }
      if (!res.writableEnded) res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
    };
    try {
      await this.chat.ask(user.id, input, send, abort.signal);
    } catch (error) {
      // Before the stream opens, the normal error filter answers (404 conversation etc.).
      if (!open) throw error;
      res.write(`event: error\ndata: ${JSON.stringify({ message: 'Something went wrong' })}\n\n`);
    }
    res.end();
  }

  @Get('conversations')
  conversations(@CurrentUser() user: AuthUser) {
    return this.chat.conversations(user.id);
  }

  @Get('conversations/:id')
  conversation(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.chat.conversationWithMessages(user.id, id);
  }

  @Delete('conversations/:id')
  @HttpCode(204)
  async deleteConversation(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.chat.deleteConversation(user.id, id);
  }

  /** Thumbs up (1) or down (-1), with an optional note. */
  @Post('messages/:id/feedback')
  @HttpCode(200)
  feedback(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ rating: z.union([z.literal(1), z.literal(-1)]), note: z.string().trim().max(1000).optional() }) }) b: { rating: 1 | -1; note?: string }) {
    return this.chat.feedback(user.id, id, b.rating, b.note);
  }

  /** Report an answer as wrong or inappropriate (goes to the admin review queue). */
  @Post('messages/:id/flag')
  @HttpCode(200)
  flag(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ reason: z.string().trim().min(2).max(500) }) }) b: { reason: string }) {
    return this.chat.flag(user.id, id, b.reason);
  }
}

// ---------- admin ----------

const logQuery = z.object({
  status: z.enum(CHAT_STATUS).optional(),
  flagged: z.stringbool().optional(),
  feedback: z.coerce.number().pipe(z.union([z.literal(1), z.literal(-1)])).optional(),
  review: z.enum(['open', 'ok', 'wrong']).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(500).optional(),
});
const docsQuery = z.object({
  status: z.enum(CHAT_DOC_STATUS).optional(),
  kind: z.enum(CHAT_DOC_KINDS).optional(),
  siteId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const pdfSchema = z.object({
  title: z.string().trim().min(2).max(300),
  mediaKey: z.string().min(1).max(300),
  tradition: z.enum(tradition.enumValues).default('general'),
  ...contentMeta,
});

@ApiTags('admin:chatbot')
@ApiBearerAuth()
@Controller('admin/chatbot')
export class ChatAdminController {
  constructor(
    private readonly chat: ChatbotService,
    private readonly ingest: ChatIngestService,
  ) {}

  /** Queue a crawl of one site now (robots.txt is checked on every run). */
  @Post('sites/:id/crawl')
  @AdminAccess('chatbot', 'write')
  @HttpCode(202)
  async crawl(@Param('id', { schema: uuidParam }) id: string) {
    const job = await this.ingest.enqueueCrawl(id);
    return { queued: true, jobId: job.id };
  }

  @Get('documents')
  @AdminAccess('chatbot', 'read')
  documents(@Query({ schema: docsQuery }) q: z.infer<typeof docsQuery>) {
    return this.chat.documents(q);
  }

  @Get('documents/:id/chunks')
  @AdminAccess('chatbot', 'read')
  chunks(@Param('id', { schema: uuidParam }) id: string) {
    return this.chat.chunksOf(id);
  }

  /** Register an uploaded PDF (media key from the presigned upload) and queue indexing. */
  @Post('documents/pdf')
  @AdminAccess('chatbot', 'write')
  async addPdf(@Body({ schema: pdfSchema.superRefine(rejectOutOfScope(['title'])) }) b: z.infer<typeof pdfSchema>) {
    const doc = await this.chat.addPdf(b);
    await this.ingest.enqueueDocument(doc.id);
    return doc;
  }

  @Post('documents/:id/reindex')
  @AdminAccess('chatbot', 'write')
  @HttpCode(202)
  async reindex(@Param('id', { schema: uuidParam }) id: string) {
    const job = await this.ingest.enqueueDocument(id);
    return { queued: true, jobId: job.id };
  }

  @Delete('documents/:id')
  @AdminAccess('chatbot', 'write')
  @HttpCode(204)
  async removeDocument(@Param('id', { schema: uuidParam }) id: string) {
    await this.chat.removeDocument(id);
  }

  /** Bring published library books into the index now (also runs every 30 minutes). */
  @Post('library/sync')
  @AdminAccess('chatbot', 'write')
  @HttpCode(200)
  async syncLibrary() {
    return { indexed: await this.ingest.syncLibrary() };
  }

  /** What retrieval would hand the model for a question (scores included), without calling it. */
  @Post('preview')
  @AdminAccess('chatbot', 'read')
  @HttpCode(200)
  preview(@Body({ schema: z.object({ question: z.string().trim().min(2).max(1000), traditions }) }) b: { question: string; traditions?: Tradition[] }) {
    return this.chat.retrieve(b.question, b.traditions);
  }

  /** The answer log: filter by status, flags, feedback and review state. */
  @Get('messages')
  @AdminAccess('chatbot', 'read')
  messages(@Query({ schema: logQuery }) q: z.infer<typeof logQuery>) {
    return this.chat.log(q);
  }

  @Patch('messages/:id')
  @AdminAccess('chatbot', 'write')
  review(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ reviewStatus: z.enum(['open', 'ok', 'wrong']).optional(), reviewNote: z.string().trim().max(2000).nullable().optional(), flagged: z.boolean().optional() }) })
    b: { reviewStatus?: 'open' | 'ok' | 'wrong'; reviewNote?: string | null; flagged?: boolean },
    @CurrentUser() user: AuthUser,
  ) {
    return this.chat.review(id, b, user.id);
  }

  @Get('stats')
  @AdminAccess('chatbot', 'read')
  stats(@Query({ schema: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }) }) q: { days: number }) {
    return this.chat.stats(q.days);
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: QUEUES.ingestion })],
  controllers: [ChatController, ChatAdminController, SitesAdmin, BlocklistAdmin],
  providers: [
    { provide: EMBEDDINGS, inject: [ConfigService], useFactory: embeddingProvider },
    { provide: ANSWERER, inject: [ConfigService], useFactory: answerer },
    ChatbotService,
    ChatIngestService,
    ChatIngestProcessor,
  ],
  exports: [ChatIngestService],
})
export class ChatbotModule implements OnModuleInit {
  constructor(
    private readonly chat: ChatbotService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'chatbot', export: (userId) => this.chat.exportData(userId) });
  }
}
