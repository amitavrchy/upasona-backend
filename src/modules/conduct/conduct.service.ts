import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gte, lt } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { addDays, localDate } from '../../common/time/dates.js';
import { conductItems, conductLogs } from './conduct.schema.js';
import { conductStreaks, conductSummary, editableDate, nextMonth } from './conduct.logic.js';

/** The daily conduct tracker: the items, each person's ticks per day, and the outcome. */
@Injectable()
export class ConductService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  items() {
    return this.db
      .select({ key: conductItems.key, name: conductItems.name, groupName: conductItems.groupName, description: conductItems.description, icon: conductItems.icon, timeOfDay: conductItems.timeOfDay })
      .from(conductItems)
      .where(eq(conductItems.active, true))
      .orderBy(asc(conductItems.sortOrder), asc(conductItems.createdAt));
  }

  private logs(userId: string, from: string, to: string) {
    return this.db
      .select({ date: conductLogs.date, done: conductLogs.done })
      .from(conductLogs)
      .where(and(eq(conductLogs.userId, userId), gte(conductLogs.date, from), lt(conductLogs.date, to)))
      .orderBy(asc(conductLogs.date));
  }

  /** A month of the tracker: items, the ticks of each day, and the month's outcome. */
  async month(userId: string, timezone: string, month?: string) {
    const today = localDate(timezone);
    const m = month ?? today.slice(0, 7);
    const [items, days] = await Promise.all([this.items(), this.logs(userId, `${m}-01`, `${nextMonth(m)}-01`)]);
    return { today, items, days, summary: conductSummary(items.map((i) => i.key), days, m, today) };
  }

  /** Tick a day (replaces that day's list). */
  async setDay(userId: string, timezone: string, date: string, done: string[]) {
    const today = localDate(timezone);
    if (!editableDate(date, today)) throw new BadRequestException('Only today and the past two months can be filled in');
    const known = new Set((await this.items()).map((i) => i.key));
    const keys = [...new Set(done)].filter((k) => known.has(k));
    const [row] = await this.db
      .insert(conductLogs)
      .values({ userId, date, done: keys })
      .onConflictDoUpdate({ target: [conductLogs.userId, conductLogs.date], set: { done: keys, updatedAt: new Date() } })
      .returning({ date: conductLogs.date, done: conductLogs.done });
    return row;
  }

  /** The home-screen card: today's progress, this month's outcome, the last 7 days and the streak. */
  async summary(userId: string, timezone: string) {
    const today = localDate(timezone);
    const month = today.slice(0, 7);
    const from = addDays(today, -370);
    const [items, logs] = await Promise.all([this.items(), this.logs(userId, from < `${month}-01` ? from : `${month}-01`, addDays(today, 1))]);
    const keys = items.map((i) => i.key);
    const known = new Set(keys);
    const clean = logs.map((l) => ({ date: l.date, done: l.done.filter((k) => known.has(k)) }));
    const byDate = new Map(clean.map((l) => [l.date, l.done]));
    const last7 = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)).map((date) => ({ date, done: byDate.get(date)?.length ?? 0, total: keys.length }));
    return {
      today,
      todayDone: byDate.get(today) ?? [],
      items,
      month: conductSummary(keys, clean.filter((l) => l.date.startsWith(month)), month, today),
      last7,
      streak: conductStreaks(clean, today),
    };
  }

  async exportData(userId: string) {
    return { conduct: await this.db.select().from(conductLogs).where(eq(conductLogs.userId, userId)).orderBy(asc(conductLogs.date)) };
  }
}
