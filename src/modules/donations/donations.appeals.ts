import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gt, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { pickText, type Locale } from '../../common/localized.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { users } from '../../db/core.schema.js';
import type { Database } from '../../db/database.js';
import { ref } from '../../db/ref.js';
import { memberships } from '../membership/membership.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { AuthUser } from '../users/user.types.js';
import { donationAppeals, donationCampaigns, type AppealAudience } from './donations.schema.js';

type Appeal = typeof donationAppeals.$inferSelect;

/** Push text is short; the full context is on the appeal page. */
export function pushBody(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

@Injectable()
export class DonationAppealsService implements OnModuleInit {
  private readonly logger = new Logger(DonationAppealsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly notifications: NotificationsService,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit() {
    this.scheduler.register({ name: 'donations.appeals', pattern: '*/5 * * * *', handler: () => this.runDue() });
  }

  /** Users an appeal goes to (enabled accounts only). */
  private audienceWhere(audience: AppealAudience, tierIds: string[]): SQL {
    if (audience === 'all') return eq(users.disabled, false);
    return and(
      eq(users.disabled, false),
      sql`exists (select 1 from ${memberships} m where m.user_id = ${ref(users.id)} and m.status = 'active' ${audience === 'tiers' ? sql`and m.tier_id in ${tierIds.length ? tierIds : ['00000000-0000-0000-0000-000000000000']}` : sql``})`,
    )!;
  }

  async estimate(audience: AppealAudience, tierIds: string[]) {
    const [{ count }] = await this.db.select({ count: sql<number>`count(*)::int` }).from(users).where(this.audienceWhere(audience, tierIds));
    return { users: count };
  }

  private async get(id: string) {
    const [a] = await this.db.select().from(donationAppeals).where(eq(donationAppeals.id, id));
    if (!a) throw new NotFoundException('Appeal not found');
    return a;
  }

  /** Send now, or at a later time. */
  async send(id: string, at: Date | null) {
    const a = await this.get(id);
    if (!['draft', 'scheduled'].includes(a.status)) throw new ConflictException(`The appeal is ${a.status}`);
    if (a.audience === 'tiers' && !a.tierIds.length) throw new BadRequestException('Choose at least one membership type');
    const later = at && at.getTime() > Date.now() + 60_000;
    const [row] = await this.db
      .update(donationAppeals)
      .set({ status: 'scheduled', scheduledAt: later ? at : new Date() })
      .where(and(eq(donationAppeals.id, id), inArray(donationAppeals.status, ['draft', 'scheduled'])))
      .returning();
    if (!row) throw new ConflictException('The appeal changed meanwhile; please reload');
    if (!later) void this.run(id).catch((e: Error) => this.logger.error(`Appeal ${id}: ${e.message}`));
    return row;
  }

  async cancel(id: string) {
    const [row] = await this.db
      .update(donationAppeals)
      .set({ status: 'cancelled' })
      .where(and(eq(donationAppeals.id, id), inArray(donationAppeals.status, ['draft', 'scheduled'])))
      .returning();
    if (!row) throw new ConflictException('Only a draft or scheduled appeal can be cancelled');
    return row;
  }

  /** Fan the appeal out to its audience in batches, in each user's language. Runs once per appeal. */
  async run(id: string) {
    const [a] = await this.db
      .update(donationAppeals)
      .set({ status: 'sending' })
      .where(and(eq(donationAppeals.id, id), eq(donationAppeals.status, 'scheduled')))
      .returning();
    if (!a) return { skipped: true };
    let sent = 0;
    let after: string | null = null;
    for (;;) {
      const batch: { id: string; locale: Locale }[] = await this.db
        .select({ id: users.id, locale: users.locale })
        .from(users)
        .where(and(this.audienceWhere(a.audience, a.tierIds), after ? gt(users.id, after) : undefined))
        .orderBy(asc(users.id))
        .limit(500);
      if (!batch.length) break;
      for (const u of batch) {
        try {
          const status = await this.notifications.sendToUser(u.id, {
            category: 'donation_appeal',
            title: pickText(a.title, u.locale),
            body: pushBody(pickText(a.message, u.locale)),
            data: { type: 'donation_appeal', appealId: a.id, deepLink: `/donate/appeals/${a.id}` },
          });
          if (status === 'sent' || status === 'logged') sent++;
        } catch (error) {
          this.logger.warn(`Appeal ${a.id} to ${u.id}: ${(error as Error).message}`);
        }
      }
      after = batch[batch.length - 1].id;
    }
    await this.db.update(donationAppeals).set({ status: 'sent', sentAt: new Date(), recipients: sent }).where(eq(donationAppeals.id, a.id));
    return { recipients: sent };
  }

  async runDue() {
    const due = await this.db.select({ id: donationAppeals.id }).from(donationAppeals).where(and(eq(donationAppeals.status, 'scheduled'), lte(donationAppeals.scheduledAt, sql`now()`)));
    for (const d of due) await this.run(d.id);
    return { ran: due.length };
  }

  // ---------- what people see ----------

  /** Appeals sent to everyone, or to members when the caller is one (and in a chosen type). */
  private visibleTo(user: AuthUser | null): SQL {
    const everyone = eq(donationAppeals.audience, 'all');
    if (!user) return everyone;
    return or(
      everyone,
      sql`exists (select 1 from ${memberships} m where m.user_id = ${user.id} and m.status = 'active' and (${ref(donationAppeals.audience)} = 'members' or (${ref(donationAppeals.audience)} = 'tiers' and m.tier_id = any(${ref(donationAppeals.tierIds)}))))`,
    )!;
  }

  private columns() {
    return {
      a: donationAppeals,
      campaign: { id: donationCampaigns.id, slug: donationCampaigns.slug, title: donationCampaigns.title, status: donationCampaigns.status },
    };
  }

  private view(r: { a: Appeal; campaign: { id: string | null; slug: string | null; title: unknown; status: string | null } | null }) {
    const { a } = r;
    return {
      id: a.id,
      title: a.title,
      message: a.message,
      suggestedAmount: a.suggestedAmount,
      currency: a.currency,
      deadline: a.deadline,
      sentAt: a.sentAt,
      campaign: r.campaign?.id && r.campaign.status === 'published' ? { id: r.campaign.id, slug: r.campaign.slug, title: r.campaign.title } : null,
    };
  }

  /** Recent appeals (last 90 days) the caller may see, newest first. */
  async list(user: AuthUser | null) {
    const rows = await this.db
      .select(this.columns())
      .from(donationAppeals)
      .leftJoin(donationCampaigns, eq(donationCampaigns.id, donationAppeals.campaignId))
      .where(and(eq(donationAppeals.status, 'sent'), gte(donationAppeals.sentAt, sql`now() - interval '90 days'`), this.visibleTo(user)))
      .orderBy(desc(donationAppeals.sentAt))
      .limit(20);
    return rows.map((r) => this.view(r));
  }

  async one(id: string, user: AuthUser | null) {
    const [row] = await this.db
      .select(this.columns())
      .from(donationAppeals)
      .leftJoin(donationCampaigns, eq(donationCampaigns.id, donationAppeals.campaignId))
      .where(and(eq(donationAppeals.id, id), eq(donationAppeals.status, 'sent'), this.visibleTo(user)));
    if (!row) throw new NotFoundException('Appeal not found');
    return this.view(row);
  }
}
