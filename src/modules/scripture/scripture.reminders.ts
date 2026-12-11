import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { I18nService } from '@nestjs/i18n';
import { and, asc, eq, gt, isNotNull } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { pickText, resolveLocale } from '../../common/localized.js';
import { RemindersService } from '../../common/queue/reminders.service.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { addDays, localDate, zonedInstant } from '../../common/time/dates.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { planEnrollments, readingPlans } from './scripture.schema.js';
import { currentPlanDay } from './scripture.service.js';

type Data = { userId: string; enrollmentId: string; date: string; fireAt: string };

/** Daily reading reminder at the time the user chose for each plan. */
@Injectable()
export class ScriptureReminders implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly reminders: RemindersService,
    private readonly scheduler: SchedulerService,
    private readonly notifications: NotificationsService,
    private readonly i18n: I18nService,
  ) {}

  onModuleInit() {
    this.reminders.register<Data>('scripture.reminder', (d) => this.fire(d));
    this.scheduler.register({ name: 'scripture.plan-reminders', pattern: '11 */4 * * *', handler: () => this.planAll() });
  }

  async planAll() {
    let lastId: string | null = null;
    let queued = 0;
    for (;;) {
      const page: { id: string; userId: string; reminderTime: string | null; timezone: string }[] = await this.db
        .select({ id: planEnrollments.id, userId: planEnrollments.userId, reminderTime: planEnrollments.reminderTime, timezone: users.timezone })
        .from(planEnrollments)
        .innerJoin(users, eq(users.id, planEnrollments.userId))
        .where(and(eq(planEnrollments.status, 'active'), isNotNull(planEnrollments.reminderTime), lastId ? gt(planEnrollments.id, lastId) : undefined))
        .orderBy(asc(planEnrollments.id))
        .limit(500);
      if (!page.length) break;
      lastId = page[page.length - 1].id;
      for (const e of page) {
        const today = localDate(e.timezone);
        for (const date of [today, addDays(today, 1)]) {
          const fireAt = zonedInstant(date, e.reminderTime!.slice(0, 5), e.timezone);
          if (fireAt.getTime() - Date.now() > 30 * 3600_000) continue;
          if (await this.reminders.schedule('scripture.reminder', `${e.id}-${date}`, fireAt, { userId: e.userId, enrollmentId: e.id, date })) queued++;
        }
      }
    }
    return queued;
  }

  async fire(d: Data) {
    const [row] = await this.db
      .select({ e: planEnrollments, planTitle: readingPlans.title, planDays: readingPlans.days, timezone: users.timezone, locale: users.locale })
      .from(planEnrollments)
      .innerJoin(readingPlans, eq(readingPlans.id, planEnrollments.planId))
      .innerJoin(users, eq(users.id, planEnrollments.userId))
      .where(eq(planEnrollments.id, d.enrollmentId));
    if (!row || row.e.status !== 'active' || !row.e.reminderTime) return 'inactive';
    const expected = zonedInstant(d.date, row.e.reminderTime.slice(0, 5), row.timezone).getTime();
    if (Math.abs(expected - Date.parse(d.fireAt)) > 60_000) return 'stale';
    const day = currentPlanDay(row.e, row.planDays, d.date);
    if (row.e.completedDays.includes(day)) return 'done';
    const locale = resolveLocale(row.locale);
    return this.notifications.sendToUser(d.userId, {
      category: 'study_reminder',
      title: this.i18n.translate('scripture.reminderTitle', { locale }),
      body: this.i18n.translate('scripture.reminderBody', { locale, args: { plan: pickText(row.planTitle, locale), day } }),
      data: { type: 'scripture', enrollmentId: d.enrollmentId, day: String(day) },
    });
  }

  /** Re-plan one enrollment after its reminder time changes. */
  async planOne(enrollmentId: string) {
    const [e] = await this.db
      .select({ id: planEnrollments.id, userId: planEnrollments.userId, reminderTime: planEnrollments.reminderTime, timezone: users.timezone, status: planEnrollments.status })
      .from(planEnrollments)
      .innerJoin(users, eq(users.id, planEnrollments.userId))
      .where(eq(planEnrollments.id, enrollmentId));
    if (!e?.reminderTime || e.status !== 'active') return 0;
    const today = localDate(e.timezone);
    let queued = 0;
    for (const date of [today, addDays(today, 1)]) {
      if (await this.reminders.schedule('scripture.reminder', `${e.id}-${date}`, zonedInstant(date, e.reminderTime.slice(0, 5), e.timezone), { userId: e.userId, enrollmentId: e.id, date })) queued++;
    }
    return queued;
  }
}
