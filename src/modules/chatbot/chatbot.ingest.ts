import { Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import robotsParser from 'robots-parser';
import { extractText, getDocumentProxy } from 'unpdf';
import type { Database } from '../../db/database.js';
import type { Env } from '../../config/env.js';
import { tenantJobId, withTenant } from '../../common/tenancy/tenant-context.js';
import { TenantJobs } from '../../common/tenancy/tenant-directory.js';
import { QUEUES } from '../../common/queue/queue.module.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { MediaService } from '../media/media.service.js';
import { libraryBookPages, libraryBooks } from '../library/library.schema.js';
import { chunkText, extractHtml, sha256 } from './chatbot.logic.js';
import { EMBEDDINGS, type EmbeddingProvider } from './chatbot.providers.js';
import { chatChunks, chatDocuments, chatSites } from './chatbot.schema.js';

type Doc = typeof chatDocuments.$inferSelect;
type Site = typeof chatSites.$inferSelect;
type Piece = { text: string; page: number | null };

const MAX_PAGE_BYTES = 2_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether a URL is inside the site's base and allowed path prefixes. */
export function inScope(site: Pick<Site, 'baseUrl' | 'allowedPaths'>, url: string): boolean {
  const base = new URL(site.baseUrl);
  const u = new URL(url);
  if (u.origin !== base.origin) return false;
  const prefixes = site.allowedPaths.length ? site.allowedPaths : [base.pathname || '/'];
  return prefixes.some((p) => u.pathname.startsWith(p));
}

@Injectable()
export class ChatIngestService implements OnModuleInit {
  private readonly logger = new Logger(ChatIngestService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(EMBEDDINGS) private readonly embeddings: EmbeddingProvider,
    @InjectQueue(QUEUES.ingestion) private readonly queue: Queue,
    private readonly media: MediaService,
    private readonly scheduler: SchedulerService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get userAgent() {
    return `UpasonaBot/1.0 (+${this.config.get('PUBLIC_WEB_URL', { infer: true }).replace(/\/$/, '')}/bot)`;
  }

  onModuleInit() {
    this.scheduler.register({ name: 'chatbot.recrawl-due', pattern: '41 * * * *', handler: () => this.enqueueDueSites() });
    this.scheduler.register({ name: 'chatbot.sync-library', every: 30 * 60_000, handler: () => this.syncLibrary() });
  }

  // ---------- queueing ----------

  enqueueCrawl(siteId: string) {
    return this.queue.add('crawl-site', withTenant({ siteId }), { jobId: tenantJobId(`crawl-${siteId}-${Date.now()}`), attempts: 2 });
  }

  enqueueDocument(documentId: string) {
    return this.queue.add('ingest-document', withTenant({ documentId }), { jobId: tenantJobId(`doc-${documentId}-${Date.now()}`) });
  }

  async enqueueDueSites() {
    const due = await this.db
      .select({ id: chatSites.id })
      .from(chatSites)
      .where(and(eq(chatSites.enabled, true), or(isNull(chatSites.lastCrawledAt), lt(chatSites.lastCrawledAt, sql`now() - make_interval(days => ${chatSites.recrawlDays})`))));
    for (const s of due) await this.enqueueCrawl(s.id);
    return due.length;
  }

  // ---------- indexing ----------

  /** Embed and store a document's chunks (replacing old ones); skipped when the content hash is unchanged. */
  async index(doc: Doc, pieces: Piece[], hash: string, force = false) {
    if (!force && doc.status === 'indexed' && doc.contentHash === hash) return { skipped: true, chunks: doc.chunkCount };
    const chunks = pieces.flatMap((p) => chunkText(p.text).map((text) => ({ text, page: p.page })));
    const vectors = chunks.length ? await this.embeddings.embed(chunks.map((c) => c.text), 'document') : [];
    await this.db.transaction(async (tx) => {
      await tx.delete(chatChunks).where(eq(chatChunks.documentId, doc.id));
      const rows = chunks.map((c, i) => ({ documentId: doc.id, ordinal: i, text: c.text, page: c.page, tradition: doc.tradition, embedding: vectors[i] }));
      for (let i = 0; i < rows.length; i += 100) await tx.insert(chatChunks).values(rows.slice(i, i + 100));
      await tx
        .update(chatDocuments)
        .set({ status: 'indexed', contentHash: hash, chunkCount: rows.length, error: null, fetchedAt: new Date() })
        .where(eq(chatDocuments.id, doc.id));
    });
    return { skipped: false, chunks: chunks.length };
  }

  private async fail(docId: string, error: unknown) {
    await this.db.update(chatDocuments).set({ status: 'failed', error: String((error as Error).message ?? error).slice(0, 500) }).where(eq(chatDocuments.id, docId));
  }

  /** An uploaded PDF (kind "pdf"): text per page, so answers can cite page numbers. */
  async ingestDocument(documentId: string) {
    const [doc] = await this.db.select().from(chatDocuments).where(eq(chatDocuments.id, documentId));
    if (!doc) throw new NotFoundException('Document not found');
    if (doc.kind === 'library' && doc.libraryBookId) return this.ingestLibraryBook(doc.libraryBookId, true);
    if (doc.kind !== 'pdf' || !doc.mediaKey) throw new NotFoundException('Only uploaded PDFs can be reindexed this way');
    try {
      const buffer = await this.media.getBuffer(doc.mediaKey);
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await extractText(pdf, { mergePages: false });
      const pieces = text.map((t, i) => ({ text: t, page: i + 1 })).filter((p) => p.text.trim());
      return await this.index(doc, pieces, sha256(text.join('\f')), true);
    } catch (error) {
      await this.fail(doc.id, error);
      throw error;
    }
  }

  /** A published library book (its extracted pages) as an approved source. */
  async ingestLibraryBook(bookId: string, force = false) {
    const [book] = await this.db.select().from(libraryBooks).where(eq(libraryBooks.id, bookId));
    if (!book) throw new NotFoundException('Book not found');
    const pages = await this.db.select().from(libraryBookPages).where(eq(libraryBookPages.bookId, bookId)).orderBy(asc(libraryBookPages.page));
    const title = book.title.en || book.title.bn;
    const values = { kind: 'library' as const, libraryBookId: book.id, title, tradition: 'general' as const, sourceId: book.sourceId, license: book.license, attribution: book.attribution };
    const [doc] = await this.db
      .insert(chatDocuments)
      .values(values)
      .onConflictDoUpdate({ target: chatDocuments.libraryBookId, set: { title, sourceId: book.sourceId, license: book.license, attribution: book.attribution } })
      .returning();
    return this.index(doc, pages.map((p) => ({ text: p.text, page: p.page })), sha256(pages.map((p) => p.text).join('\f')), force);
  }

  /** Keep library books in the index in step with what is published. */
  async syncLibrary() {
    const published = await this.db
      .select({ id: libraryBooks.id })
      .from(libraryBooks)
      .where(and(eq(libraryBooks.status, 'published'), gt(libraryBooks.pageCount, 0)));
    const ids = published.map((b) => b.id);
    // Unpublished or deleted books leave the index.
    await this.db.delete(chatDocuments).where(and(eq(chatDocuments.kind, 'library'), ids.length ? notInArray(chatDocuments.libraryBookId, ids) : isNotNull(chatDocuments.libraryBookId)));
    let indexed = 0;
    for (const id of ids) {
      try {
        if (!(await this.ingestLibraryBook(id)).skipped) indexed++;
      } catch (error) {
        this.logger.warn(`Library book ${id} not indexed: ${(error as Error).message}`);
      }
    }
    return indexed;
  }

  // ---------- crawling ----------

  private async get(url: string, accept: string) {
    const res = await fetch(url, { headers: { 'User-Agent': this.userAgent, Accept: accept }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    const length = Number(res.headers.get('content-length') ?? 0);
    if (length > MAX_PAGE_BYTES) throw new Error('Page too large');
    return res;
  }

  /** robots.txt per RFC 9309: missing (4xx) = allow all; unreachable (5xx / network) = crawl nothing. */
  private async robots(origin: string) {
    const url = `${origin}/robots.txt`;
    try {
      const res = await this.get(url, 'text/plain');
      if (res.status >= 500) return null;
      return robotsParser(url, res.ok ? await res.text() : '');
    } catch {
      return null;
    }
  }

  /** Crawl one approved site breadth-first within its paths, honouring robots.txt and Crawl-delay. */
  async crawlSite(siteId: string) {
    const [site] = await this.db.select().from(chatSites).where(eq(chatSites.id, siteId));
    if (!site) throw new NotFoundException('Site not found');
    if (!site.enabled) return { pages: 0, indexed: 0, status: 'disabled' };
    const origin = new URL(site.baseUrl).origin;
    const robots = await this.robots(origin);
    const finish = async (status: string) => {
      await this.db.update(chatSites).set({ lastCrawledAt: new Date(), lastStatus: status }).where(eq(chatSites.id, site.id));
    };
    if (!robots) {
      await finish('robots.txt unreachable; nothing crawled');
      return { pages: 0, indexed: 0, status: 'robots_unavailable' };
    }
    const allowed = (u: string) => robots.isAllowed(u, this.userAgent) !== false;
    const delay = Math.max(this.config.get('CRAWL_DELAY_MS', { infer: true }), (robots.getCrawlDelay(this.userAgent) ?? 0) * 1000);

    const start = site.allowedPaths.length ? site.allowedPaths.map((p) => new URL(p, origin).toString()) : [site.baseUrl];
    const queue = [...start];
    const seen = new Set<string>(queue);
    const visited = new Set<string>();
    let pages = 0;
    let indexed = 0;
    let blocked = 0;

    while (queue.length && pages < site.maxPages) {
      const url = queue.shift()!;
      if (!allowed(url)) {
        blocked++;
        continue;
      }
      if (pages > 0 && delay) await sleep(delay);
      pages++;
      try {
        const res = await this.get(url, 'text/html');
        const finalUrl = res.url || url;
        if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html') || !inScope(site, finalUrl)) continue;
        const html = await res.text();
        if (html.length > MAX_PAGE_BYTES) continue;
        const page = extractHtml(html, finalUrl);
        visited.add(finalUrl);
        for (const link of page.links) {
          if (!seen.has(link) && inScope(site, link)) {
            seen.add(link);
            queue.push(link);
          }
        }
        if (page.text.length < 200) continue; // navigation-only pages
        const [doc] = await this.db
          .insert(chatDocuments)
          .values({ kind: 'web', siteId: site.id, url: finalUrl, title: page.title, tradition: site.tradition, sourceId: site.sourceId, license: site.license, attribution: site.attribution })
          .onConflictDoUpdate({ target: chatDocuments.url, set: { title: page.title, tradition: site.tradition, sourceId: site.sourceId, license: site.license, attribution: site.attribution } })
          .returning();
        if (!(await this.index(doc, [{ text: page.text, page: null }], sha256(page.text))).skipped) indexed++;
      } catch (error) {
        this.logger.warn(`Crawl ${url}: ${(error as Error).message}`);
      }
    }

    // Pages robots.txt now disallows leave the index.
    const docs = await this.db.select({ id: chatDocuments.id, url: chatDocuments.url }).from(chatDocuments).where(eq(chatDocuments.siteId, site.id));
    const disallowed = docs.filter((d) => d.url && !allowed(d.url)).map((d) => d.id);
    if (disallowed.length) await this.db.delete(chatDocuments).where(inArray(chatDocuments.id, disallowed));

    const status = `ok: ${pages} fetched, ${indexed} (re)indexed, ${blocked} skipped by robots.txt, ${disallowed.length} removed`;
    await finish(status);
    return { pages, indexed, blocked, removed: disallowed.length, status: 'ok' };
  }
}

@Processor(QUEUES.ingestion, { concurrency: 2 })
export class ChatIngestProcessor extends WorkerHost {
  constructor(
    private readonly ingest: ChatIngestService,
    private readonly jobs: TenantJobs,
  ) {
    super();
  }

  process(job: Job<{ siteId?: string; documentId?: string }>) {
    return this.jobs.run<unknown>(job.data, (): Promise<unknown> => {
      if (job.name === 'crawl-site' && job.data.siteId) return this.ingest.crawlSite(job.data.siteId);
      if (job.name === 'ingest-document' && job.data.documentId) return this.ingest.ingestDocument(job.data.documentId);
      return Promise.resolve(null);
    });
  }
}
