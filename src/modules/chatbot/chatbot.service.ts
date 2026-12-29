import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { I18nService } from '@nestjs/i18n';
import { and, asc, cosineDistance, desc, eq, gte, ilike, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../db/database.js';
import type { Tradition } from '../../db/columns.js';
import { currentBrand } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import { REDIS, RedisCache } from '../../common/redis/redis.module.js';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import type { Locale } from '../../common/localized.js';
import { abuseCheck, systemPrompt, type Blocklisted } from './chatbot.logic.js';
import { ANSWERER, EMBEDDINGS, type Answerer, type EmbeddingProvider } from './chatbot.providers.js';
import { chatBlocklist, chatChunks, chatConversations, chatDocuments, chatMessages, type ChatCitation, type ChatStatus } from './chatbot.schema.js';

export interface Passage {
  chunkId: string;
  documentId: string;
  title: string;
  url: string | null;
  page: number | null;
  tradition: string;
  license: string;
  text: string;
  score: number;
}

/** Events sent to the client over SSE (and collected for the JSON response). */
export type ChatEvent =
  | { event: 'meta'; data: { conversationId: string; messageId: string; sources: Omit<ChatCitation, 'n' | 'citedText'>[] } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'citation'; data: ChatCitation }
  /** The streamed text is replaced (e.g. by the not-found message when nothing was cited). */
  | { event: 'replace'; data: { text: string } }
  | { event: 'done'; data: { status: ChatStatus; messageId: string; conversationId: string; citations: ChatCitation[] } };

export interface AskInput {
  question: string;
  conversationId?: string;
  traditions?: Tradition[];
  locale: Locale;
}

@Injectable()
export class ChatbotService {
  private readonly logger = new Logger(ChatbotService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(EMBEDDINGS) private readonly embeddings: EmbeddingProvider,
    @Inject(ANSWERER) private readonly answerer: Answerer,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly cache: RedisCache,
    private readonly config: ConfigService<Env, true>,
    private readonly i18n: I18nService,
  ) {}

  /** Per-user hourly question limit. Throws 429 before any work is done. */
  async checkRate(userId: string) {
    const limit = this.config.get('CHAT_MAX_QUESTIONS_PER_HOUR', { infer: true });
    const key = `chat:rl:${userId}:${Math.floor(Date.now() / 3_600_000)}`;
    const n = await this.redis.incr(key);
    if (n === 1) await this.redis.expire(key, 3600);
    if (n > limit) throw new HttpException({ message: 'Question limit reached; try again later', errorCode: 'chat_rate_limited', details: { limit } }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private blocklist(): Promise<Blocklisted[]> {
    return this.cache.wrap('pub:chatbot:blocklist', 60, () =>
      this.db.select({ pattern: chatBlocklist.pattern, kind: chatBlocklist.kind, reason: chatBlocklist.reason }).from(chatBlocklist).where(eq(chatBlocklist.enabled, true)),
    );
  }

  /** Nearest passages above the similarity threshold, optionally limited to traditions. */
  async retrieve(question: string, traditions?: Tradition[]): Promise<Passage[]> {
    const [q] = await this.embeddings.embed([question], 'query');
    const distance = cosineDistance(chatChunks.embedding, q);
    const minScore = this.config.get('RAG_MIN_SIMILARITY', { infer: true });
    const rows = await this.db
      .select({
        chunkId: chatChunks.id,
        documentId: chatChunks.documentId,
        title: chatDocuments.title,
        url: chatDocuments.url,
        page: chatChunks.page,
        tradition: chatChunks.tradition,
        license: chatDocuments.license,
        text: chatChunks.text,
        score: sql<number>`1 - (${distance})`.mapWith(Number),
      })
      .from(chatChunks)
      .innerJoin(chatDocuments, eq(chatDocuments.id, chatChunks.documentId))
      .where(and(eq(chatDocuments.status, 'indexed'), traditions?.length ? inArray(chatChunks.tradition, traditions) : undefined))
      .orderBy(distance)
      .limit(this.config.get('RAG_TOP_K', { infer: true }));
    return rows.filter((r) => r.score >= minScore);
  }

  private async conversation(userId: string, id: string | undefined, question: string) {
    if (id) {
      const [c] = await this.db.select().from(chatConversations).where(and(eq(chatConversations.id, id), eq(chatConversations.userId, userId)));
      if (!c) throw new NotFoundException('Conversation not found');
      return c;
    }
    const [c] = await this.db.insert(chatConversations).values({ userId, title: question.slice(0, 80) }).returning();
    return c;
  }

  private async history(conversationId: string) {
    const rows = await this.db
      .select({ question: chatMessages.question, answer: chatMessages.answer })
      .from(chatMessages)
      .where(and(eq(chatMessages.conversationId, conversationId), eq(chatMessages.status, 'answered')))
      .orderBy(desc(chatMessages.createdAt))
      .limit(3);
    return rows.reverse();
  }

  /**
   * Answer a question: abuse filter → retrieval (threshold) → Claude with citations →
   * "not found" when nothing is cited. Emits events as they happen and logs the exchange.
   */
  async ask(userId: string, input: AskInput, emit: (e: ChatEvent) => void, signal?: AbortSignal) {
    const started = Date.now();
    const question = input.question.trim();
    const conversation = await this.conversation(userId, input.conversationId, question);
    const messageId = randomUUID();
    const t = (key: string) => this.i18n.translate(key, { locale: input.locale });
    const record: typeof chatMessages.$inferInsert = {
      id: messageId,
      conversationId: conversation.id,
      userId,
      question,
      status: 'answered',
      locale: input.locale,
      traditions: input.traditions ?? [],
    };
    const finish = async (status: ChatStatus, answer: string, citations: ChatCitation[] = []) => {
      Object.assign(record, { status, answer, citations, latencyMs: Date.now() - started });
      await this.db.insert(chatMessages).values(record);
      await this.db.update(chatConversations).set({ updatedAt: new Date() }).where(eq(chatConversations.id, conversation.id));
      emit({ event: 'done', data: { status, messageId, conversationId: conversation.id, citations } });
      return { conversationId: conversation.id, messageId, status, answer, citations };
    };
    const short = async (status: ChatStatus, text: string, sources: Passage[] = []) => {
      emit({ event: 'meta', data: { conversationId: conversation.id, messageId, sources: sources.map(toSource) } });
      emit({ event: 'replace', data: { text } });
      return finish(status, text);
    };

    const blocked = abuseCheck(question, await this.blocklist());
    if (blocked) {
      record.blockedReason = blocked;
      return short('blocked', t('chatbot.blocked'));
    }

    const passages = await this.retrieve(question, input.traditions);
    record.topScore = passages[0]?.score ?? null;
    // Nothing relevant in the approved sources: answer without calling the model.
    if (!passages.length) return short('not_found', t('chatbot.notFound'));

    emit({ event: 'meta', data: { conversationId: conversation.id, messageId, sources: passages.map(toSource) } });
    let answer = '';
    const cited = new Map<number, ChatCitation>();
    try {
      const stream = this.answerer.answer(
        {
          system: systemPrompt(input.locale, t('chatbot.notFound'), currentBrand(this.config).app),
          history: await this.history(conversation.id),
          passages: passages.map((p) => ({ source: p.url ?? `upasona:document/${p.documentId}${p.page ? `#page=${p.page}` : ''}`, title: p.title, text: p.text })),
          question,
        },
        signal,
      );
      for await (const ev of stream) {
        if (ev.type === 'text') {
          answer += ev.text;
          emit({ event: 'delta', data: { text: ev.text } });
        } else if (ev.type === 'citation') {
          const p = passages[ev.index];
          if (!p) continue;
          let c = cited.get(ev.index);
          if (!c) {
            c = { ...toSource(p), n: cited.size + 1, citedText: ev.citedText.slice(0, 600) };
            cited.set(ev.index, c);
          }
          emit({ event: 'citation', data: c });
        } else {
          Object.assign(record, { model: ev.model, inputTokens: ev.inputTokens, outputTokens: ev.outputTokens });
          if (ev.stopReason === 'refusal') {
            // Discard any partial text from a declined answer.
            emit({ event: 'replace', data: { text: t('chatbot.blocked') } });
            return finish('refused', t('chatbot.blocked'));
          }
        }
      }
    } catch (error) {
      this.logger.error(`Chat answer failed: ${(error as Error).message}`);
      emit({ event: 'replace', data: { text: t('chatbot.error') } });
      return finish('error', t('chatbot.error'));
    }
    // Never show an uncited answer: it may not come from the approved sources.
    if (!cited.size) {
      emit({ event: 'replace', data: { text: t('chatbot.notFound') } });
      return finish('not_found', t('chatbot.notFound'));
    }
    return finish('answered', answer, [...cited.values()]);
  }

  // ---------- user history ----------

  conversations(userId: string) {
    return this.db
      .select({ id: chatConversations.id, title: chatConversations.title, updatedAt: chatConversations.updatedAt })
      .from(chatConversations)
      .where(eq(chatConversations.userId, userId))
      .orderBy(desc(chatConversations.updatedAt))
      .limit(100);
  }

  async conversationWithMessages(userId: string, id: string) {
    const [c] = await this.db.select().from(chatConversations).where(and(eq(chatConversations.id, id), eq(chatConversations.userId, userId)));
    if (!c) throw new NotFoundException('Conversation not found');
    const messages = await this.db
      .select({ id: chatMessages.id, question: chatMessages.question, answer: chatMessages.answer, status: chatMessages.status, citations: chatMessages.citations, feedback: chatMessages.feedback, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(eq(chatMessages.conversationId, id))
      .orderBy(asc(chatMessages.createdAt));
    return { ...c, messages };
  }

  async deleteConversation(userId: string, id: string) {
    const rows = await this.db.delete(chatConversations).where(and(eq(chatConversations.id, id), eq(chatConversations.userId, userId))).returning({ id: chatConversations.id });
    if (!rows.length) throw new NotFoundException('Conversation not found');
  }

  async feedback(userId: string, messageId: string, rating: 1 | -1, note?: string) {
    const rows = await this.db
      .update(chatMessages)
      .set({ feedback: rating, feedbackNote: note ?? null })
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId)))
      .returning({ id: chatMessages.id });
    if (!rows.length) throw new NotFoundException('Message not found');
    return { ok: true };
  }

  /** A user reports an answer; it lands in the admin review queue. */
  async flag(userId: string, messageId: string, reason: string) {
    const rows = await this.db
      .update(chatMessages)
      .set({ flagged: true, flagReason: reason, reviewStatus: 'open' })
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId)))
      .returning({ id: chatMessages.id });
    if (!rows.length) throw new NotFoundException('Message not found');
    return { ok: true };
  }

  async exportData(userId: string) {
    const conversations = await this.db.select().from(chatConversations).where(eq(chatConversations.userId, userId));
    const messages = await this.db
      .select({ conversationId: chatMessages.conversationId, question: chatMessages.question, answer: chatMessages.answer, status: chatMessages.status, citations: chatMessages.citations, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(eq(chatMessages.userId, userId));
    return { conversations, messages };
  }

  // ---------- admin ----------

  async log(q: { status?: ChatStatus; flagged?: boolean; feedback?: 1 | -1; review?: 'open' | 'ok' | 'wrong'; q?: string; limit: number; cursor?: string }) {
    const cursor = decodeCursor(q.cursor);
    const conds: (SQL | undefined)[] = [
      q.status ? eq(chatMessages.status, q.status) : undefined,
      q.flagged !== undefined ? eq(chatMessages.flagged, q.flagged) : undefined,
      q.feedback ? eq(chatMessages.feedback, q.feedback) : undefined,
      q.review ? eq(chatMessages.reviewStatus, q.review) : undefined,
      q.q ? or(ilike(chatMessages.question, `%${q.q.replace(/[%_]/g, '\\$&')}%`), ilike(chatMessages.answer, `%${q.q.replace(/[%_]/g, '\\$&')}%`)) : undefined,
      cursor ? sql`(${chatMessages.createdAt}, ${chatMessages.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
    ];
    const rows = await this.db
      .select()
      .from(chatMessages)
      .where(and(...conds))
      .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
      .limit(q.limit + 1);
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > q.limit && last ? encodeCursor([last.createdAt, last.id]) : null };
  }

  async review(id: string, patch: { reviewStatus?: 'open' | 'ok' | 'wrong'; reviewNote?: string | null; flagged?: boolean }, actorId: string) {
    const [row] = await this.db.update(chatMessages).set({ ...patch, reviewedBy: actorId }).where(eq(chatMessages.id, id)).returning();
    if (!row) throw new NotFoundException('Message not found');
    return row;
  }

  async stats(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const [byStatus, totals, docs] = await Promise.all([
      this.db
        .select({ status: chatMessages.status, count: sql<number>`count(*)`.mapWith(Number) })
        .from(chatMessages)
        .where(gte(chatMessages.createdAt, since))
        .groupBy(chatMessages.status),
      this.db
        .select({
          questions: sql<number>`count(*)`.mapWith(Number),
          users: sql<number>`count(distinct ${chatMessages.userId})`.mapWith(Number),
          helpful: sql<number>`count(*) filter (where ${chatMessages.feedback} = 1)`.mapWith(Number),
          unhelpful: sql<number>`count(*) filter (where ${chatMessages.feedback} = -1)`.mapWith(Number),
          flaggedOpen: sql<number>`count(*) filter (where ${chatMessages.flagged} and ${chatMessages.reviewStatus} = 'open')`.mapWith(Number),
          avgLatencyMs: sql<number>`coalesce(avg(${chatMessages.latencyMs}), 0)`.mapWith(Number),
        })
        .from(chatMessages)
        .where(gte(chatMessages.createdAt, since)),
      this.db
        .select({ status: chatDocuments.status, count: sql<number>`count(*)`.mapWith(Number), chunks: sql<number>`coalesce(sum(${chatDocuments.chunkCount}), 0)`.mapWith(Number) })
        .from(chatDocuments)
        .groupBy(chatDocuments.status),
    ]);
    return { days, ...totals[0], byStatus, documents: docs, embeddings: this.embeddings.name };
  }

  documents(q: { status?: string; siteId?: string; kind?: string; limit: number; offset: number }) {
    return this.db
      .select()
      .from(chatDocuments)
      .where(
        and(
          q.status ? eq(chatDocuments.status, q.status as never) : undefined,
          q.siteId ? eq(chatDocuments.siteId, q.siteId) : undefined,
          q.kind ? eq(chatDocuments.kind, q.kind as never) : undefined,
        ),
      )
      .orderBy(desc(chatDocuments.updatedAt))
      .limit(q.limit)
      .offset(q.offset);
  }

  async addPdf(input: { title: string; mediaKey: string; tradition: Tradition; sourceId?: string | null; license: string; attribution?: string | null }) {
    const [doc] = await this.db.insert(chatDocuments).values({ kind: 'pdf', ...input }).returning();
    return doc;
  }

  async removeDocument(id: string) {
    const rows = await this.db.delete(chatDocuments).where(eq(chatDocuments.id, id)).returning({ id: chatDocuments.id });
    if (!rows.length) throw new NotFoundException('Document not found');
  }

  invalidateBlocklist() {
    return this.cache.del('pub:chatbot:blocklist');
  }

  chunksOf(documentId: string) {
    return this.db
      .select({ id: chatChunks.id, ordinal: chatChunks.ordinal, page: chatChunks.page, text: chatChunks.text })
      .from(chatChunks)
      .where(and(eq(chatChunks.documentId, documentId), isNotNull(chatChunks.id)))
      .orderBy(asc(chatChunks.ordinal));
  }
}

function toSource(p: Passage): Omit<ChatCitation, 'n' | 'citedText'> {
  return { documentId: p.documentId, title: p.title, url: p.url, page: p.page, tradition: p.tradition, license: p.license };
}
