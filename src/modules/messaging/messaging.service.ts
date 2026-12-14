import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { ref } from '../../db/ref.js';
import { currentTenant } from '../../common/tenancy/tenant-context.js';
import { memberDues, memberships, membershipTiers } from '../membership/membership.schema.js';
import { MembershipService, moneyText } from '../membership/membership.service.js';
import { messageLogs, messageTemplates, type MessageChannel } from './messaging.schema.js';
import { toWhatsAppNumber } from './phones.js';

export const AUDIENCES = ['all', 'members', 'owing', 'pending', 'tier', 'staff', 'user'] as const;
export type Audience = (typeof AUDIENCES)[number];

export interface RecipientQuery {
  audience: Audience;
  tierId?: string;
  userId?: string;
  q?: string;
  limit: number;
  offset: number;
}

export interface LogInput {
  channel: MessageChannel;
  templateId?: string;
  entries: { userId?: string; phone: string; body: string }[];
}

@Injectable()
export class MessagingService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly membership: MembershipService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** What staff may use here: the tenant's messaging settings, or everything in the main app. */
  settings() {
    const { tenant } = currentTenant();
    if (!tenant) return { sms: true, whatsapp: true, moderators: true, countryCode: '880', signature: '', org: this.config.get('APP_NAME') };
    return {
      sms: tenant.messaging.sms,
      whatsapp: tenant.messaging.whatsapp,
      moderators: tenant.messaging.moderators,
      countryCode: tenant.messaging.countryCode,
      signature: tenant.messaging.signature ?? '',
      org: tenant.branding.appName || tenant.name,
    };
  }

  /**
   * People to message, with what their phone app needs (the number as saved and its WhatsApp
   * form) and the values templates can fill in. Only people with a phone number are listed.
   */
  async recipients(q: RecipientQuery) {
    const s = this.settings();
    const current = await this.membership.currentPeriod();
    const term = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const m = alias(memberships, 'm');
    const owedMonths = sql<number>`(select count(*)::int from ${memberDues} d where d.membership_id = ${m.id} and d.status = 'due' and d.period <= ${current})`;
    const owedAmount = sql<number>`(select coalesce(sum(d.amount), 0) from ${memberDues} d where d.membership_id = ${m.id} and d.status = 'due' and d.period <= ${current})`.mapWith(Number);
    const lastMessagedAt = sql<Date | null>`(select max(l.created_at) from ${messageLogs} l where l.user_id = ${ref(users.id)})`.mapWith((v: unknown) => (v ? new Date(v as string) : null));
    const phone = sql<string>`coalesce(nullif(${m.phone}, ''), ${users.phone})`;
    const membersOnly = q.audience === 'members' || q.audience === 'owing' || q.audience === 'pending' || q.audience === 'tier';
    const rows = await this.db
      .select({
        userId: users.id,
        name: sql<string | null>`coalesce(${m.fullName}, ${users.name})`,
        phone,
        role: users.role,
        memberNo: m.memberNo,
        memberStatus: m.status,
        tierName: membershipTiers.name,
        currency: m.currency,
        owedMonths,
        owedAmount,
        lastMessagedAt,
      })
      .from(users)
      .leftJoin(m, eq(m.userId, users.id))
      .leftJoin(membershipTiers, eq(membershipTiers.id, m.tierId))
      .where(
        and(
          eq(users.disabled, false),
          sql`${phone} is not null`,
          membersOnly ? sql`${m.id} is not null` : undefined,
          q.audience === 'members' || q.audience === 'owing' || q.audience === 'tier' ? eq(m.status, 'active') : undefined,
          q.audience === 'pending' ? eq(m.status, 'pending') : undefined,
          q.audience === 'owing' ? sql`${owedMonths} > 0` : undefined,
          q.audience === 'tier' && q.tierId ? eq(m.tierId, q.tierId) : undefined,
          q.audience === 'staff' ? ne(users.role, 'user') : undefined,
          q.audience === 'user' && q.userId ? eq(users.id, q.userId) : undefined,
          term ? or(ilike(users.name, term), ilike(m.fullName, term), ilike(users.phone, term), ilike(m.phone, term), ilike(m.memberNo, term)) : undefined,
        ),
      )
      .orderBy(sql`coalesce(${m.fullName}, ${users.name}) nulls last`, users.id)
      .limit(q.limit)
      .offset(q.offset);
    return {
      settings: s,
      recipients: rows.map((r) => ({
        ...r,
        whatsapp: toWhatsAppNumber(r.phone, s.countryCode),
        // Values for {placeholders}; owed amounts as text in the member's currency.
        vars: {
          name: r.name ?? '',
          memberNo: r.memberNo ?? '',
          owed: r.memberNo && r.owedAmount > 0 ? moneyText(r.owedAmount, r.currency ?? 'BDT') : '',
          months: r.memberNo ? r.owedMonths : '',
          org: s.org,
        },
      })),
    };
  }

  /** Record the messages a staff member opened their SMS/WhatsApp app for. */
  async log(staffId: string, input: LogInput) {
    const s = this.settings();
    if ((input.channel === 'sms' && !s.sms) || (input.channel === 'whatsapp' && !s.whatsapp)) {
      throw new ForbiddenException(`${input.channel === 'sms' ? 'SMS' : 'WhatsApp'} messaging is turned off`);
    }
    const ids = [...new Set(input.entries.map((e) => e.userId).filter((v): v is string => !!v))];
    const known = ids.length ? new Set((await this.db.select({ id: users.id }).from(users).where(inArray(users.id, ids))).map((u) => u.id)) : new Set<string>();
    const rows = input.entries.map((e) => ({
      userId: e.userId && known.has(e.userId) ? e.userId : null,
      phone: e.phone,
      channel: input.channel,
      body: e.body,
      templateId: input.templateId ?? null,
      sentBy: staffId,
    }));
    await this.db.insert(messageLogs).values(rows);
    return { logged: rows.length };
  }

  async logs(q: { limit: number; offset: number; userId?: string }) {
    const sender = alias(users, 'sender');
    const rows = await this.db
      .select({
        id: messageLogs.id,
        channel: messageLogs.channel,
        phone: messageLogs.phone,
        body: messageLogs.body,
        createdAt: messageLogs.createdAt,
        userId: messageLogs.userId,
        userName: users.name,
        sentBy: sender.name,
        template: messageTemplates.name,
      })
      .from(messageLogs)
      .leftJoin(users, eq(users.id, messageLogs.userId))
      .leftJoin(sender, eq(sender.id, messageLogs.sentBy))
      .leftJoin(messageTemplates, eq(messageTemplates.id, messageLogs.templateId))
      .where(q.userId ? eq(messageLogs.userId, q.userId) : undefined)
      .orderBy(desc(messageLogs.createdAt))
      .limit(q.limit)
      .offset(q.offset);
    return rows;
  }

  templates() {
    return this.db.select().from(messageTemplates).where(eq(messageTemplates.active, true)).orderBy(messageTemplates.sortOrder, messageTemplates.name);
  }
}
