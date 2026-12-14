import { createHash } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { and, asc, desc, eq, gt, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { decodeCursor, encodeCursor } from '../../common/http/pagination.js';
import type { Database } from '../../db/database.js';
import {
  devices,
  notificationCampaigns,
  notificationLog,
  users,
  type CampaignSegment,
  type CampaignVariant,
} from '../../db/core.schema.js';
import { pickText, type Locale } from '../../common/localized.js';
import { tenantJobId, withTenant } from '../../common/tenancy/tenant-context.js';
import { QUEUES } from '../../common/queue/queue.module.js';
import { NotificationsService } from './notifications.service.js';
import { ref } from '../../db/ref.js';

/** Deterministic weighted variant for a user (the same user always sees the same arm). */
export function pickVariant(variants: CampaignVariant[], userId: string, campaignId: string): CampaignVariant {
  const total = variants.reduce((s, v) => s + Math.max(0, v.weight), 0) || 1;
  const bucket = parseInt(createHash('sha256').update(`${campaignId}:${userId}`).digest('hex').slice(0, 8), 16) % total;
  let acc = 0;
  for (const v of variants) {
    acc += Math.max(0, v.weight);
    if (bucket < acc) return v;
  }
  return variants[variants.length - 1];
}

@Injectable()
export class CampaignsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @InjectQueue(QUEUES.notifications) private readonly queue: Queue,
    private readonly notifications: NotificationsService,
  ) {}

  // Drizzle renders a JS array inside sql`` as a parenthesised list ($1, $2), so these use `in`, not `= any(...)`.
  segmentWhere(segment: CampaignSegment): SQL | undefined {
    const parts: (SQL | undefined)[] = [eq(users.disabled, false)];
    if (segment.regionIds?.length) parts.push(inArray(users.regionId, segment.regionIds));
    if (segment.locales?.length) parts.push(inArray(users.locale, segment.locales as Locale[]));
    if (segment.traditions?.length) parts.push(sql`${users.tradition}::text in ${segment.traditions}`);
    if (segment.roles?.length) parts.push(sql`${users.role}::text in ${segment.roles}`);
    if (segment.activeWithinDays) parts.push(gte(users.lastActiveAt, sql`now() - make_interval(days => ${segment.activeWithinDays})`));
    if (segment.inactiveForDays) parts.push(lt(users.lastActiveAt, sql`now() - make_interval(days => ${segment.inactiveForDays})`));
    if (segment.platforms?.length) {
      parts.push(sql`exists (select 1 from ${devices} d where d.user_id = ${ref(users.id)} and d.platform::text in ${segment.platforms})`);
    }
    return and(...parts);
  }

  async estimate(segment: CampaignSegment) {
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(users).where(this.segmentWhere(segment));
    return { users: count };
  }

  async schedule(id: string, at: Date | null) {
    const c = await this.get(id);
    if (!['draft', 'scheduled'].includes(c.status)) throw new BadRequestException(`Campaign is ${c.status}`);
    if (!c.variants.length) throw new BadRequestException('Campaign needs at least one variant');
    const runAt = at && at.getTime() > Date.now() ? at : new Date();
    await this.db.update(notificationCampaigns).set({ status: 'scheduled', scheduledAt: runAt }).where(eq(notificationCampaigns.id, id));
    await this.queue.add('campaign', withTenant({ campaignId: id }), { jobId: tenantJobId(`campaign-${id}-${runAt.getTime()}`), delay: Math.max(0, runAt.getTime() - Date.now()) });
    return this.get(id);
  }

  async cancel(id: string) {
    const rows = await this.db
      .update(notificationCampaigns)
      .set({ status: 'cancelled' })
      .where(and(eq(notificationCampaigns.id, id), inArray(notificationCampaigns.status, ['draft', 'scheduled'])))
      .returning();
    if (!rows.length) throw new BadRequestException('Only draft or scheduled campaigns can be cancelled');
    return rows[0];
  }

  async get(id: string) {
    const [row] = await this.db.select().from(notificationCampaigns).where(eq(notificationCampaigns.id, id));
    if (!row) throw new NotFoundException();
    return row;
  }

  /** Worker: fan the campaign out to its segment in batches, one variant per user. */
  async run(campaignId: string) {
    // Claim it: only a scheduled campaign moves to sending, so a retried job doesn't send twice.
    const [c] = await this.db
      .update(notificationCampaigns)
      .set({ status: 'sending' })
      .where(and(eq(notificationCampaigns.id, campaignId), eq(notificationCampaigns.status, 'scheduled')))
      .returning();
    if (!c) return { skipped: true };

    const stats: Record<string, { sent: number; failed: number; opened: number }> = {};
    for (const v of c.variants) stats[v.key] = { sent: 0, failed: 0, opened: 0 };
    let after: string | null = null;
    for (;;) {
      const batch: { id: string; locale: Locale }[] = await this.db
        .select({ id: users.id, locale: users.locale })
        .from(users)
        .where(and(this.segmentWhere(c.segment), after ? gt(users.id, after) : undefined))
        .orderBy(asc(users.id))
        .limit(500);
      if (!batch.length) break;
      for (const u of batch) {
        const v = pickVariant(c.variants, u.id, c.id);
        const status = await this.notifications.sendToUser(u.id, {
          category: c.category,
          title: pickText(v.title, u.locale),
          body: pickText(v.body, u.locale),
          data: v.deepLink ? { deepLink: v.deepLink } : undefined,
          campaignId: c.id,
          variant: v.key,
        });
        if (status === 'sent' || status === 'logged') stats[v.key].sent++;
        else if (status === 'failed') stats[v.key].failed++;
      }
      after = batch[batch.length - 1].id;
    }
    await this.db.update(notificationCampaigns).set({ status: 'sent', sentAt: new Date(), stats }).where(eq(notificationCampaigns.id, c.id));
    return { stats };
  }

  /** Live stats including opens, read from the delivery log. */
  /**
   * Delivery log: one row per notification attempt (push, inbox), newest first. Filter by campaign,
   * status, category or user. Shows the recipient's email/phone so staff can answer support requests.
   */
  async deliveries(q: { campaignId?: string; status?: 'sent' | 'failed' | 'skipped' | 'logged'; category?: string; userId?: string; limit: number; cursor?: string }) {
    const cursor = decodeCursor(q.cursor);
    const rows = await this.db
      .select({
        id: notificationLog.id,
        createdAt: notificationLog.createdAt,
        campaignId: notificationLog.campaignId,
        campaignName: notificationCampaigns.name,
        category: notificationLog.category,
        variant: notificationLog.variant,
        status: notificationLog.status,
        reason: notificationLog.reason,
        title: notificationLog.title,
        openedAt: notificationLog.openedAt,
        userId: notificationLog.userId,
        userEmail: users.email,
        userPhone: users.phone,
      })
      .from(notificationLog)
      .leftJoin(users, eq(users.id, notificationLog.userId))
      .leftJoin(notificationCampaigns, eq(notificationCampaigns.id, notificationLog.campaignId))
      .where(
        and(
          q.campaignId ? eq(notificationLog.campaignId, q.campaignId) : undefined,
          q.status ? eq(notificationLog.status, q.status) : undefined,
          q.category ? eq(notificationLog.category, q.category) : undefined,
          q.userId ? eq(notificationLog.userId, q.userId) : undefined,
          cursor
            ? or(lt(notificationLog.createdAt, new Date(String(cursor[0]))), and(eq(notificationLog.createdAt, new Date(String(cursor[0]))), lt(notificationLog.id, String(cursor[1]))))
            : undefined,
        ),
      )
      .orderBy(desc(notificationLog.createdAt), desc(notificationLog.id))
      .limit(q.limit + 1);
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > q.limit && last ? encodeCursor([last.createdAt, last.id]) : null };
  }

  async stats(id: string) {
    const rows = await this.db.execute<{ variant: string; status: string; n: number; opened: number }>(sql`
      select variant, status, count(*)::int as n, count(opened_at)::int as opened
      from notification_log where campaign_id = ${id} group by variant, status`);
    return rows.rows;
  }
}
