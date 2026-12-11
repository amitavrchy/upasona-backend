import { ConflictException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { contentHash } from '../../common/moderation/moderation.js';
import { ModerationService } from '../../common/moderation/moderation.module.js';
import { REDIS, RedisCache } from '../../common/redis/redis.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { AuthUser } from '../users/user.types.js';
import { forumAnswers, forumBans, forumCategories, forumPosts, forumReports, forumVotes, type ForumStatus, type ForumTarget, type ReportReason } from './forum.schema.js';

/** Hidden automatically once this many different users report it. */
const AUTO_HIDE_REPORTS = 3;
const LIMITS = { post: 5, answer: 20 } as const;

const isStaff = (u: AuthUser) => u.role !== 'user';
const author = { id: users.id, name: users.name, avatarKey: users.avatarKey };

@Injectable()
export class ForumService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly cache: RedisCache,
    private readonly moderation: ModerationService,
    private readonly notifications: NotificationsService,
  ) {}

  categories() {
    return this.cache.wrap('pub:forum:categories', 300, async () => {
      const rows = await this.db
        .select({
          id: forumCategories.id,
          slug: forumCategories.slug,
          name: forumCategories.name,
          description: forumCategories.description,
          locked: forumCategories.locked,
          posts: sql<number>`(select count(*) from forum_posts p where p.category_id = "forum_categories"."id" and p.status = 'visible')`.mapWith(Number),
        })
        .from(forumCategories)
        .orderBy(asc(forumCategories.sortOrder), asc(forumCategories.slug));
      return rows;
    });
  }

  // ---------- reading ----------

  async posts(q: { category?: string; q?: string; tag?: string; sort: 'active' | 'new' | 'top' | 'unanswered'; limit: number; offset: number }) {
    const term = q.q ? `%${q.q.replace(/[%_]/g, '\\$&')}%` : null;
    let categoryId: string | undefined;
    if (q.category) {
      const [c] = await this.db.select({ id: forumCategories.id }).from(forumCategories).where(or(eq(forumCategories.slug, q.category), sql`${forumCategories.id}::text = ${q.category}`));
      if (!c) throw new NotFoundException('Category not found');
      categoryId = c.id;
    }
    const conds: (SQL | undefined)[] = [
      eq(forumPosts.status, 'visible'),
      categoryId ? eq(forumPosts.categoryId, categoryId) : undefined,
      term ? or(sql`${forumPosts.title} ilike ${term}`, sql`${forumPosts.body} ilike ${term}`) : undefined,
      q.tag ? sql`${q.tag.toLowerCase()} = any(${forumPosts.tags})` : undefined,
      q.sort === 'unanswered' ? eq(forumPosts.answerCount, 0) : undefined,
    ];
    const orderBy = {
      active: [desc(forumPosts.pinned), desc(forumPosts.lastActivityAt)],
      new: [desc(forumPosts.pinned), desc(forumPosts.createdAt)],
      top: [desc(forumPosts.score), desc(forumPosts.createdAt)],
      unanswered: [desc(forumPosts.createdAt)],
    }[q.sort];
    return this.db
      .select({
        id: forumPosts.id,
        categoryId: forumPosts.categoryId,
        title: forumPosts.title,
        excerpt: sql<string>`left(${forumPosts.body}, 240)`,
        tags: forumPosts.tags,
        answerCount: forumPosts.answerCount,
        score: forumPosts.score,
        accepted: sql<boolean>`${forumPosts.acceptedAnswerId} is not null`,
        pinned: forumPosts.pinned,
        locked: sql<boolean>`${forumPosts.lockedAt} is not null`,
        createdAt: forumPosts.createdAt,
        lastActivityAt: forumPosts.lastActivityAt,
        author,
      })
      .from(forumPosts)
      .innerJoin(users, eq(users.id, forumPosts.userId))
      .where(and(...conds))
      .orderBy(...orderBy)
      .limit(q.limit)
      .offset(q.offset);
  }

  /** A thread: visible content, plus the reader's own pending items (marked as such). */
  async post(id: string, viewer: AuthUser | null) {
    const [row] = await this.db.select({ p: forumPosts, author }).from(forumPosts).innerJoin(users, eq(users.id, forumPosts.userId)).where(eq(forumPosts.id, id));
    const canSee = (status: ForumStatus, ownerId: string) => status === 'visible' || (viewer && (ownerId === viewer.id || isStaff(viewer)) && status !== 'removed');
    if (!row || !canSee(row.p.status, row.p.userId)) throw new NotFoundException('Post not found');
    const answers = await this.db
      .select({ a: forumAnswers, author })
      .from(forumAnswers)
      .innerJoin(users, eq(users.id, forumAnswers.userId))
      .where(eq(forumAnswers.postId, id))
      .orderBy(sql`${forumAnswers.id} = ${row.p.acceptedAnswerId ?? sql`null`} desc nulls last`, desc(forumAnswers.score), asc(forumAnswers.createdAt));
    const visibleAnswers = answers.filter((a) => canSee(a.a.status, a.a.userId));
    let votes = new Map<string, number>();
    if (viewer) {
      const ids = [id, ...visibleAnswers.map((a) => a.a.id)];
      const rows = await this.db.select({ targetId: forumVotes.targetId, value: forumVotes.value }).from(forumVotes).where(and(eq(forumVotes.userId, viewer.id), inArray(forumVotes.targetId, ids)));
      votes = new Map(rows.map((v) => [v.targetId, v.value]));
    }
    const strip = <T extends { moderationReasons: string[]; contentHash: string; reportCount: number }>(x: T) => {
      const { moderationReasons: _m, contentHash: _h, reportCount: _r, ...rest } = x;
      return rest;
    };
    return {
      ...strip(row.p),
      author: row.author,
      myVote: votes.get(id) ?? 0,
      answers: visibleAnswers.map((a) => ({ ...strip(a.a), author: a.author, accepted: a.a.id === row.p.acceptedAnswerId, myVote: votes.get(a.a.id) ?? 0 })),
    };
  }

  // ---------- writing ----------

  private async guard(user: AuthUser, kind: 'post' | 'answer') {
    const [ban] = await this.db.select().from(forumBans).where(and(eq(forumBans.userId, user.id), or(isNull(forumBans.until), gt(forumBans.until, sql`now()`))));
    if (ban) throw new ForbiddenException({ message: 'You cannot post in the forum right now', errorCode: 'forum_banned', details: { until: ban.until } });
    if (isStaff(user)) return;
    const key = `forum:rl:${kind}:${user.id}:${Math.floor(Date.now() / 3_600_000)}`;
    const n = await this.redis.incr(key);
    if (n === 1) await this.redis.expire(key, 3600);
    if (n > LIMITS[kind]) throw new HttpException({ message: 'Too many posts; try again later', errorCode: 'forum_rate_limited' }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /** Filter verdict → status; refused text never reaches the database. */
  private async verdict(user: AuthUser, text: string) {
    const v = await this.moderation.check(text);
    if (v.action === 'block') throw new UnprocessableEntityException({ message: 'This text breaks the community guidelines', errorCode: 'moderation_blocked', details: v.reasons });
    return { status: (v.action === 'review' && !isStaff(user) ? 'pending' : 'visible') as ForumStatus, reasons: v.reasons };
  }

  async createPost(user: AuthUser, b: { categoryId: string; title: string; body: string; tags: string[]; locale: string }) {
    const [cat] = await this.db.select().from(forumCategories).where(or(eq(forumCategories.slug, b.categoryId), sql`${forumCategories.id}::text = ${b.categoryId}`));
    if (!cat) throw new NotFoundException('Category not found');
    if (cat.locked && !isStaff(user)) throw new ForbiddenException('Only staff can post in this category');
    await this.guard(user, 'post');
    const hash = contentHash(`${b.title}\n${b.body}`);
    const [dup] = await this.db.select({ id: forumPosts.id }).from(forumPosts).where(and(eq(forumPosts.userId, user.id), eq(forumPosts.contentHash, hash), gt(forumPosts.createdAt, sql`now() - interval '1 day'`)));
    if (dup) throw new ConflictException({ message: 'You already posted this', errorCode: 'forum_duplicate', details: { id: dup.id } });
    const v = await this.verdict(user, `${b.title}\n${b.body}`);
    const [row] = await this.db
      .insert(forumPosts)
      .values({ categoryId: cat.id, userId: user.id, title: b.title, body: b.body, tags: [...new Set(b.tags.map((t) => t.toLowerCase()))], locale: b.locale, status: v.status, moderationReasons: v.reasons, contentHash: hash })
      .returning();
    await this.cache.del('pub:forum:categories');
    return { ...row, moderation: v.status === 'pending' ? 'held_for_review' : 'published' };
  }

  private async ownPost(user: AuthUser, id: string) {
    const [p] = await this.db.select().from(forumPosts).where(eq(forumPosts.id, id));
    if (!p || p.status === 'removed' || (p.userId !== user.id && !isStaff(user))) throw new NotFoundException('Post not found');
    return p;
  }

  async editPost(user: AuthUser, id: string, b: { title?: string; body?: string; tags?: string[] }) {
    const p = await this.ownPost(user, id);
    if (p.lockedAt && !isStaff(user)) throw new ConflictException('This thread is locked');
    const title = b.title ?? p.title;
    const body = b.body ?? p.body;
    const v = await this.verdict(user, `${title}\n${body}`);
    // A hidden post stays hidden after an edit; otherwise the new verdict applies.
    const status: ForumStatus = p.status === 'hidden' ? 'hidden' : v.status;
    const [row] = await this.db
      .update(forumPosts)
      .set({ title, body, tags: b.tags ? [...new Set(b.tags.map((t) => t.toLowerCase()))] : p.tags, status, moderationReasons: v.reasons, contentHash: contentHash(`${title}\n${body}`), editedAt: new Date() })
      .where(eq(forumPosts.id, id))
      .returning();
    return row;
  }

  async deletePost(user: AuthUser, id: string) {
    await this.ownPost(user, id);
    await this.db.delete(forumPosts).where(eq(forumPosts.id, id));
    await this.cache.del('pub:forum:categories');
  }

  private async refreshPost(postId: string) {
    await this.db.execute(sql`
      update forum_posts set
        answer_count = (select count(*)::int from forum_answers a where a.post_id = ${postId} and a.status = 'visible'),
        last_activity_at = greatest(created_at, coalesce((select max(a.created_at) from forum_answers a where a.post_id = ${postId} and a.status = 'visible'), created_at))
      where id = ${postId}`);
  }

  async answer(user: AuthUser, postId: string, body: string) {
    const [p] = await this.db.select().from(forumPosts).where(eq(forumPosts.id, postId));
    if (!p || p.status !== 'visible') throw new NotFoundException('Post not found');
    if (p.lockedAt && !isStaff(user)) throw new ConflictException('This thread is locked');
    await this.guard(user, 'answer');
    const hash = contentHash(body);
    const [dup] = await this.db.select({ id: forumAnswers.id }).from(forumAnswers).where(and(eq(forumAnswers.postId, postId), eq(forumAnswers.userId, user.id), eq(forumAnswers.contentHash, hash)));
    if (dup) throw new ConflictException({ message: 'You already posted this answer', errorCode: 'forum_duplicate' });
    const v = await this.verdict(user, body);
    const [row] = await this.db.insert(forumAnswers).values({ postId, userId: user.id, body, status: v.status, moderationReasons: v.reasons, contentHash: hash }).returning();
    await this.refreshPost(postId);
    if (v.status === 'visible' && p.userId !== user.id) {
      await this.notifications.notifyUser(p.userId, { category: 'community', titleKey: 'community.forum_answer_title', bodyKey: 'community.forum_answer_body', args: { title: p.title.slice(0, 80) }, data: { type: 'forum_post', postId } });
    }
    return { ...row, moderation: v.status === 'pending' ? 'held_for_review' : 'published' };
  }

  private async ownAnswer(user: AuthUser, id: string) {
    const [a] = await this.db.select().from(forumAnswers).where(eq(forumAnswers.id, id));
    if (!a || a.status === 'removed' || (a.userId !== user.id && !isStaff(user))) throw new NotFoundException('Answer not found');
    return a;
  }

  async editAnswer(user: AuthUser, id: string, body: string) {
    const a = await this.ownAnswer(user, id);
    const v = await this.verdict(user, body);
    const [row] = await this.db
      .update(forumAnswers)
      .set({ body, status: a.status === 'hidden' ? 'hidden' : v.status, moderationReasons: v.reasons, contentHash: contentHash(body), editedAt: new Date() })
      .where(eq(forumAnswers.id, id))
      .returning();
    await this.refreshPost(a.postId);
    return row;
  }

  async deleteAnswer(user: AuthUser, id: string) {
    const a = await this.ownAnswer(user, id);
    await this.db.delete(forumAnswers).where(eq(forumAnswers.id, id));
    await this.db.update(forumPosts).set({ acceptedAnswerId: null }).where(and(eq(forumPosts.id, a.postId), eq(forumPosts.acceptedAnswerId, id)));
    await this.refreshPost(a.postId);
  }

  /** The asker marks the answer that helped (or clears it with null). */
  async accept(user: AuthUser, postId: string, answerId: string | null) {
    const [p] = await this.db.select().from(forumPosts).where(eq(forumPosts.id, postId));
    if (!p || p.userId !== user.id) throw new NotFoundException('Post not found');
    if (answerId) {
      const [a] = await this.db.select().from(forumAnswers).where(and(eq(forumAnswers.id, answerId), eq(forumAnswers.postId, postId), eq(forumAnswers.status, 'visible')));
      if (!a) throw new NotFoundException('Answer not found');
      if (a.userId !== user.id) {
        await this.notifications.notifyUser(a.userId, { category: 'community', titleKey: 'community.forum_accepted_title', bodyKey: 'community.forum_accepted_body', args: { title: p.title.slice(0, 80) }, data: { type: 'forum_post', postId } });
      }
    }
    const [row] = await this.db.update(forumPosts).set({ acceptedAnswerId: answerId }).where(eq(forumPosts.id, postId)).returning();
    return row;
  }

  async vote(user: AuthUser, type: ForumTarget, id: string, value: -1 | 0 | 1) {
    const table = type === 'post' ? forumPosts : forumAnswers;
    const [target] = await this.db.select({ userId: table.userId, status: table.status }).from(table).where(eq(table.id, id));
    if (!target || target.status !== 'visible') throw new NotFoundException('Not found');
    if (target.userId === user.id) throw new ConflictException('You cannot vote on your own post');
    if (value === 0) await this.db.delete(forumVotes).where(and(eq(forumVotes.userId, user.id), eq(forumVotes.targetType, type), eq(forumVotes.targetId, id)));
    else
      await this.db
        .insert(forumVotes)
        .values({ userId: user.id, targetType: type, targetId: id, value })
        .onConflictDoUpdate({ target: [forumVotes.userId, forumVotes.targetType, forumVotes.targetId], set: { value } });
    const [{ score }] = await this.db
      .select({ score: sql<number>`coalesce(sum(${forumVotes.value}), 0)::int` })
      .from(forumVotes)
      .where(and(eq(forumVotes.targetType, type), eq(forumVotes.targetId, id)));
    await this.db.update(table).set({ score }).where(eq(table.id, id));
    return { score, myVote: value };
  }

  /** One report per user and item; enough reports hide it until a moderator decides. */
  async report(user: AuthUser, type: ForumTarget, id: string, reason: ReportReason, note?: string) {
    const table = type === 'post' ? forumPosts : forumAnswers;
    const [target] = await this.db.select({ status: table.status }).from(table).where(eq(table.id, id));
    if (!target || target.status === 'removed') throw new NotFoundException('Not found');
    const [row] = await this.db.insert(forumReports).values({ reporterId: user.id, targetType: type, targetId: id, reason, note: note ?? null }).onConflictDoNothing().returning();
    if (!row) throw new ConflictException('You already reported this');
    const [{ n }] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(forumReports)
      .where(and(eq(forumReports.targetType, type), eq(forumReports.targetId, id), eq(forumReports.status, 'open')));
    await this.db
      .update(table)
      .set({ reportCount: n, ...(n >= AUTO_HIDE_REPORTS && target.status === 'visible' ? { status: 'pending' as const, moderationReasons: sql`array_append(${table.moderationReasons}, 'reports')` } : {}) })
      .where(eq(table.id, id));
    if (type === 'answer' && n >= AUTO_HIDE_REPORTS) {
      const [a] = await this.db.select({ postId: forumAnswers.postId }).from(forumAnswers).where(eq(forumAnswers.id, id));
      if (a) await this.refreshPost(a.postId);
    }
    return { reported: true };
  }

  // ---------- moderators ----------

  /** Pending posts/answers and items with open reports, oldest first. */
  async queue(limit: number) {
    const posts = await this.db
      .select({ type: sql<ForumTarget>`'post'`, id: forumPosts.id, postId: forumPosts.id, title: forumPosts.title, body: forumPosts.body, status: forumPosts.status, reasons: forumPosts.moderationReasons, reportCount: forumPosts.reportCount, createdAt: forumPosts.createdAt, author })
      .from(forumPosts)
      .innerJoin(users, eq(users.id, forumPosts.userId))
      .where(or(eq(forumPosts.status, 'pending'), and(eq(forumPosts.status, 'visible'), gt(forumPosts.reportCount, 0))))
      .orderBy(asc(forumPosts.createdAt))
      .limit(limit);
    const answers = await this.db
      .select({ type: sql<ForumTarget>`'answer'`, id: forumAnswers.id, postId: forumAnswers.postId, title: sql<string>`null`, body: forumAnswers.body, status: forumAnswers.status, reasons: forumAnswers.moderationReasons, reportCount: forumAnswers.reportCount, createdAt: forumAnswers.createdAt, author })
      .from(forumAnswers)
      .innerJoin(users, eq(users.id, forumAnswers.userId))
      .where(or(eq(forumAnswers.status, 'pending'), and(eq(forumAnswers.status, 'visible'), gt(forumAnswers.reportCount, 0))))
      .orderBy(asc(forumAnswers.createdAt))
      .limit(limit);
    const items = [...posts, ...answers].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).slice(0, limit);
    const ids = items.map((i) => i.id);
    const open = ids.length
      ? await this.db.select({ targetId: forumReports.targetId, reason: forumReports.reason, note: forumReports.note, createdAt: forumReports.createdAt }).from(forumReports).where(and(inArray(forumReports.targetId, ids), eq(forumReports.status, 'open')))
      : [];
    return items.map((i) => ({ ...i, reports: open.filter((r) => r.targetId === i.id) }));
  }

  /** approve → visible (reports dismissed); hide → kept but not shown; remove → gone for good, author told. */
  async moderate(actor: AuthUser, type: ForumTarget, id: string, action: 'approve' | 'hide' | 'remove', reason?: string) {
    const table = type === 'post' ? forumPosts : forumAnswers;
    const status: ForumStatus = action === 'approve' ? 'visible' : action === 'hide' ? 'hidden' : 'removed';
    const [row] = await this.db.update(table).set({ status, reportCount: 0 }).where(eq(table.id, id)).returning({ id: table.id, userId: table.userId });
    if (!row) throw new NotFoundException('Not found');
    await this.db
      .update(forumReports)
      .set({ status: action === 'approve' ? 'dismissed' : 'actioned', resolvedBy: actor.id, resolvedAt: new Date() })
      .where(and(eq(forumReports.targetType, type), eq(forumReports.targetId, id), eq(forumReports.status, 'open')));
    if (type === 'answer') {
      const [a] = await this.db.select({ postId: forumAnswers.postId }).from(forumAnswers).where(eq(forumAnswers.id, id));
      if (a) await this.refreshPost(a.postId);
    }
    if (action !== 'approve') {
      await this.notifications.notifyUser(row.userId, { category: 'community', titleKey: 'community.forum_removed_title', bodyKey: 'community.forum_removed_body', args: { reason: reason ?? '' }, data: { type: 'forum_moderation', targetType: type, id } });
    }
    await this.cache.del('pub:forum:categories');
    return { id, status };
  }

  async setFlags(id: string, b: { pinned?: boolean; locked?: boolean }) {
    const [row] = await this.db
      .update(forumPosts)
      .set({ ...(b.pinned !== undefined ? { pinned: b.pinned } : {}), ...(b.locked !== undefined ? { lockedAt: b.locked ? new Date() : null } : {}) })
      .where(eq(forumPosts.id, id))
      .returning();
    if (!row) throw new NotFoundException('Post not found');
    return row;
  }

  async ban(actor: AuthUser, userId: string, b: { until: Date | null; reason: string }) {
    const [row] = await this.db
      .insert(forumBans)
      .values({ userId, until: b.until, reason: b.reason, createdBy: actor.id })
      .onConflictDoUpdate({ target: forumBans.userId, set: { until: b.until, reason: b.reason, createdBy: actor.id, createdAt: new Date() } })
      .returning();
    return row;
  }

  async unban(userId: string) {
    await this.db.delete(forumBans).where(eq(forumBans.userId, userId));
  }

  bans() {
    return this.db.select({ ban: forumBans, name: users.name, email: users.email }).from(forumBans).innerJoin(users, eq(users.id, forumBans.userId)).orderBy(desc(forumBans.createdAt));
  }

  reports(status: 'open' | 'actioned' | 'dismissed' | undefined, limit: number) {
    return this.db.select().from(forumReports).where(status ? eq(forumReports.status, status) : undefined).orderBy(desc(forumReports.createdAt)).limit(limit);
  }

  async exportData(userId: string) {
    return {
      posts: await this.db.select({ id: forumPosts.id, title: forumPosts.title, body: forumPosts.body, status: forumPosts.status, createdAt: forumPosts.createdAt }).from(forumPosts).where(eq(forumPosts.userId, userId)),
      answers: await this.db.select({ id: forumAnswers.id, postId: forumAnswers.postId, body: forumAnswers.body, status: forumAnswers.status, createdAt: forumAnswers.createdAt }).from(forumAnswers).where(eq(forumAnswers.userId, userId)),
      reports: await this.db.select().from(forumReports).where(eq(forumReports.reporterId, userId)),
    };
  }
}
