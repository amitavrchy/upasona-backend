import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { divisionOf, writeDivision } from '../../common/scope/division.js';
import { addDays, localDate } from '../../common/time/dates.js';
import { regions, users } from '../../db/core.schema.js';
import type { Database } from '../../db/database.js';
import { isForeignKeyViolation } from '../../db/errors.js';
import { ref } from '../../db/ref.js';
import { donationCampaigns, donations } from '../donations/donations.schema.js';
import { toMajor } from '../donations/donations.money.js';
import { communityEvents, eventInvites } from '../events/events.schema.js';
import { memberPayments, memberships } from '../membership/membership.schema.js';
import { addMonths, periodRange } from '../membership/periods.js';
import { SettingsService } from '../settings/settings.service.js';
import type { AuthUser } from '../users/user.types.js';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, fundEntries, type FundCategory, type FundKind } from './funds.schema.js';

type Staff = Pick<AuthUser, 'id' | 'scopeRegionId'>;

export interface FundEntryInput {
  kind: FundKind;
  category: FundCategory;
  amount: number;
  currency: string;
  occurredOn: string;
  description: string;
  party?: string | null;
  method?: string | null;
  reference?: string | null;
  regionId?: string | null;
  eventId?: string | null;
  campaignId?: string | null;
}
export interface FundEntryQuery {
  regionId?: string;
  kind?: FundKind;
  category?: FundCategory;
  eventId?: string;
  campaignId?: string;
  from?: string;
  to?: string;
  q?: string;
  limit: number;
  offset: number;
}

const total = (where: SQL) => sql<number>`coalesce(sum(${fundEntries.amount}) filter (where ${where}), 0)`.mapWith(Number);
const isIncome = eq(fundEntries.kind, 'income');
const isExpense = eq(fundEntries.kind, 'expense');

/**
 * The organisation's accounts. Dues, donations and programme contributions are read from where
 * staff verified them, so they are never typed in twice; everything else is a cash book entry.
 */
@Injectable()
export class FundsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly settings: SettingsService,
  ) {}

  // ---------- cash book ----------

  private entryWhere(q: Omit<FundEntryQuery, 'limit' | 'offset'>) {
    const term = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : null;
    return and(
      q.regionId ? eq(fundEntries.regionId, q.regionId) : undefined,
      q.kind ? eq(fundEntries.kind, q.kind) : undefined,
      q.category ? eq(fundEntries.category, q.category) : undefined,
      q.eventId ? eq(fundEntries.eventId, q.eventId) : undefined,
      q.campaignId ? eq(fundEntries.campaignId, q.campaignId) : undefined,
      q.from ? gte(fundEntries.occurredOn, q.from) : undefined,
      q.to ? lte(fundEntries.occurredOn, q.to) : undefined,
      term ? or(ilike(fundEntries.description, term), ilike(fundEntries.party, term), ilike(fundEntries.reference, term)) : undefined,
    );
  }

  async entries(q: FundEntryQuery) {
    const rows = await this.db
      .select({ e: fundEntries, regionName: regions.name, eventTitle: communityEvents.title, campaignTitle: donationCampaigns.title, createdByName: users.name })
      .from(fundEntries)
      .leftJoin(regions, eq(regions.id, fundEntries.regionId))
      .leftJoin(communityEvents, eq(communityEvents.id, fundEntries.eventId))
      .leftJoin(donationCampaigns, eq(donationCampaigns.id, fundEntries.campaignId))
      .leftJoin(users, eq(users.id, fundEntries.createdBy))
      .where(this.entryWhere(q))
      .orderBy(desc(fundEntries.occurredOn), desc(fundEntries.createdAt))
      .limit(q.limit)
      .offset(q.offset);
    return rows.map(({ e, ...names }) => ({ ...e, ...names }));
  }

  entriesCsv(rows: Awaited<ReturnType<FundsService['entries']>>) {
    const esc = (v: string | number | null | undefined) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s;
    };
    const name = (n: { en?: string; bn?: string } | null) => n?.en ?? n?.bn;
    const lines = ['date,kind,category,amount,currency,description,party,method,reference,division,programme,campaign'];
    for (const r of rows) {
      lines.push([r.occurredOn, r.kind, r.category, toMajor(r.amount, r.currency), r.currency, r.description, r.party, r.method, r.reference, name(r.regionName) ?? 'Central', name(r.eventTitle), name(r.campaignTitle)].map(esc).join(','));
    }
    return `${lines.join('\n')}\n`;
  }

  private async entry(user: Staff, id: string) {
    const [row] = await this.db.select().from(fundEntries).where(eq(fundEntries.id, id));
    if (!row || (user.scopeRegionId && row.regionId !== user.scopeRegionId)) throw new NotFoundException('Entry not found');
    return row;
  }

  /** The programme and campaign an entry names: they must exist, be this staff member's to use, and share its currency. */
  private async check(user: Staff, e: Pick<FundEntryInput, 'kind' | 'category' | 'currency' | 'eventId' | 'campaignId'>) {
    const allowed: readonly string[] = e.kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    if (!allowed.includes(e.category)) throw new BadRequestException(`"${e.category}" is not an ${e.kind} category`);
    const [event] = e.eventId ? await this.db.select({ regionId: communityEvents.regionId, currency: communityEvents.currency }).from(communityEvents).where(eq(communityEvents.id, e.eventId)) : [];
    const [campaign] = e.campaignId ? await this.db.select({ regionId: donationCampaigns.regionId, currency: donationCampaigns.currency }).from(donationCampaigns).where(eq(donationCampaigns.id, e.campaignId)) : [];
    for (const [id, found, what] of [[e.eventId, event, 'programme'], [e.campaignId, campaign, 'campaign']] as const) {
      if (!id) continue;
      if (!found || (user.scopeRegionId && found.regionId !== user.scopeRegionId)) throw new BadRequestException(`Unknown ${what}`);
      if (found.currency !== e.currency) throw new BadRequestException(`This ${what} keeps its accounts in ${found.currency}`);
    }
    return event?.regionId ?? campaign?.regionId ?? null;
  }

  async add(user: Staff, input: FundEntryInput) {
    const from = await this.check(user, input);
    // Money for a division's programme or campaign belongs to that division unless said otherwise.
    const regionId = writeDivision(user, input.regionId === undefined ? from : input.regionId);
    return this.write(async () => (await this.db.insert(fundEntries).values({ ...input, regionId, createdBy: user.id }).returning())[0]);
  }

  async update(user: Staff, id: string, input: Partial<FundEntryInput>) {
    const current = await this.entry(user, id);
    await this.check(user, { ...current, ...input });
    const regionId = input.regionId === undefined ? current.regionId : writeDivision(user, input.regionId);
    return this.write(async () => (await this.db.update(fundEntries).set({ ...input, regionId }).where(eq(fundEntries.id, id)).returning())[0]);
  }

  async remove(user: Staff, id: string) {
    await this.entry(user, id);
    await this.db.delete(fundEntries).where(eq(fundEntries.id, id));
  }

  private async write<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new BadRequestException('Unknown division');
      throw error;
    }
  }

  // ---------- accounts ----------

  /** Every movement of money, from all four places it is recorded, as one table. */
  private ledger(timezone: string, regionId?: string) {
    const own = (column: SQL) => (regionId ? sql`and ${column} = ${regionId}` : sql``);
    return sql`(
      select 'income' as kind, 'dues' as source, m.region_id, p.paid_on as day, p.amount, p.currency
        from ${memberPayments} p join ${memberships} m on m.id = p.membership_id
        where p.status = 'verified' ${own(sql`m.region_id`)}
      union all
      select 'income', 'donation', d.region_id, coalesce(d.paid_on, (d.paid_at at time zone ${timezone})::date), d.amount, d.currency
        from ${donations} d where d.status = 'succeeded' ${own(sql`d.region_id`)}
      union all
      select 'income', 'contribution', e.region_id, coalesce(i.paid_on, (i.reviewed_at at time zone ${timezone})::date), i.paid_amount, e.currency
        from ${eventInvites} i join ${communityEvents} e on e.id = i.event_id
        where i.contribution_status = 'confirmed' and i.paid_amount > 0 ${own(sql`e.region_id`)}
      union all
      select f.kind, f.category, f.region_id, f.occurred_on, f.amount, f.currency
        from ${fundEntries} f where true ${own(sql`f.region_id`)}
    )`;
  }

  /**
   * Income, expense and balance of a period: by month, by where it came from or went, and by
   * division (central staff looking at everything). `opening` is the balance the day before.
   */
  async summary(q: { from: string; to: string; currency: string; regionId?: string }) {
    if (q.to < q.from) throw new BadRequestException('The end date is before the start date');
    const timezone = await this.settings.get('membership.timezone');
    const ledger = this.ledger(timezone, q.regionId);
    const run = async <T>(query: SQL) => (await this.db.execute<Record<string, unknown>>(query)).rows as T[];
    const signed = sql`case when l.kind = 'income' then l.amount else -l.amount end`;
    const [opening, months, sources, divisions, currencies] = await Promise.all([
      run<{ amount: string }>(sql`select coalesce(sum(${signed}), 0) as amount from ${ledger} l where l.currency = ${q.currency} and l.day < ${q.from}`),
      run<{ month: string; income: string; expense: string }>(sql`
        select to_char(l.day, 'YYYY-MM') as month, coalesce(sum(l.amount) filter (where l.kind = 'income'), 0) as income, coalesce(sum(l.amount) filter (where l.kind = 'expense'), 0) as expense
        from ${ledger} l where l.currency = ${q.currency} and l.day between ${q.from} and ${q.to} group by 1`),
      run<{ kind: FundKind; source: string; amount: string; count: number }>(sql`
        select l.kind, l.source, sum(l.amount) as amount, count(*)::int as count
        from ${ledger} l where l.currency = ${q.currency} and l.day between ${q.from} and ${q.to} group by 1, 2 order by 3 desc`),
      q.regionId
        ? Promise.resolve([])
        : run<{ regionId: string | null; name: unknown; income: string; expense: string; balance: string }>(sql`
        select l.region_id as "regionId", r.name,
          coalesce(sum(l.amount) filter (where l.kind = 'income' and l.day >= ${q.from}), 0) as income,
          coalesce(sum(l.amount) filter (where l.kind = 'expense' and l.day >= ${q.from}), 0) as expense,
          coalesce(sum(${signed}), 0) as balance
        from ${ledger} l left join ${regions} r on r.id = l.region_id
        where l.currency = ${q.currency} and l.day <= ${q.to} group by l.region_id, r.name order by balance desc`),
      run<{ currency: string }>(sql`select distinct l.currency from ${ledger} l order by 1`),
    ]);
    const byMonth = new Map(months.map((m) => [m.month, m]));
    const rows = periodRange(q.from.slice(0, 7), q.to.slice(0, 7)).map((month) => ({ month, income: Number(byMonth.get(month)?.income ?? 0), expense: Number(byMonth.get(month)?.expense ?? 0) }));
    const income = rows.reduce((n, m) => n + m.income, 0);
    const expense = rows.reduce((n, m) => n + m.expense, 0);
    const open = Number(opening[0]?.amount ?? 0);
    return {
      from: q.from,
      to: q.to,
      currency: q.currency,
      currencies: currencies.map((c) => c.currency),
      opening: open,
      income,
      expense,
      balance: open + income - expense,
      months: rows,
      sources: sources.map((s) => ({ ...s, amount: Number(s.amount) })),
      divisions: divisions.map((d) => ({ ...d, income: Number(d.income), expense: Number(d.expense), balance: Number(d.balance) })),
    };
  }

  /** Default period: the last 12 months, up to today. */
  async defaultPeriod() {
    const to = localDate(await this.settings.get('membership.timezone'));
    return { from: `${addMonths(to.slice(0, 7), -11)}-01`, to };
  }

  // ---------- programmes and charity ----------

  /** Programmes with money in them: contributions, linked campaigns' donations and other income against what was spent. */
  async programs(regionId?: string, eventId?: string) {
    const other = this.db.select({ id: fundEntries.eventId, income: total(isIncome).as('other_income'), spent: total(isExpense).as('spent') }).from(fundEntries).where(isNotNull(fundEntries.eventId)).groupBy(fundEntries.eventId).as('book');
    const contributions = sql<number>`(select coalesce(sum(i.paid_amount), 0) from ${eventInvites} i where i.event_id = ${ref(communityEvents.id)} and i.contribution_status = 'confirmed')`.mapWith(Number);
    const expected = sql<number>`(select coalesce(sum(i.contribution_amount), 0) from ${eventInvites} i where i.event_id = ${ref(communityEvents.id)} and i.contribution_status <> 'waived')`.mapWith(Number);
    const given = sql<number>`(select coalesce(sum(d.amount), 0) from ${donations} d join ${donationCampaigns} c on c.id = d.campaign_id where c.event_id = ${ref(communityEvents.id)} and d.status = 'succeeded' and d.currency = ${ref(communityEvents.currency)})`.mapWith(Number);
    const rows = await this.db
      .select({
        id: communityEvents.id,
        title: communityEvents.title,
        kind: communityEvents.kind,
        status: communityEvents.status,
        startsAt: communityEvents.startsAt,
        cancelledAt: communityEvents.cancelledAt,
        regionId: communityEvents.regionId,
        regionName: regions.name,
        currency: communityEvents.currency,
        budget: communityEvents.budgetAmount,
        expectedContributions: expected,
        contributions,
        donations: given,
        otherIncome: sql<number>`coalesce(${other.income}, 0)`.mapWith(Number),
        spent: sql<number>`coalesce(${other.spent}, 0)`.mapWith(Number),
      })
      .from(communityEvents)
      .leftJoin(regions, eq(regions.id, communityEvents.regionId))
      .leftJoin(other, eq(other.id, communityEvents.id))
      .where(
        and(
          regionId ? eq(communityEvents.regionId, regionId) : undefined,
          eventId ? eq(communityEvents.id, eventId) : or(eq(communityEvents.kind, 'onusthan'), isNotNull(communityEvents.budgetAmount), isNotNull(other.id), sql`${contributions} > 0`, sql`${given} > 0`),
        ),
      )
      .orderBy(desc(communityEvents.startsAt))
      .limit(200);
    return rows.map((r) => {
      const raised = r.contributions + r.donations + r.otherIncome;
      return { ...r, raised, balance: raised - r.spent };
    });
  }

  async program(user: Staff, eventId: string) {
    const [row] = await this.programs(divisionOf(user), eventId);
    if (!row) throw new NotFoundException('Programme not found');
    const [entries, byCategory, campaigns] = await Promise.all([
      this.entries({ eventId, limit: 500, offset: 0 }),
      this.db.select({ kind: fundEntries.kind, category: fundEntries.category, amount: sql<number>`sum(${fundEntries.amount})`.mapWith(Number) }).from(fundEntries).where(eq(fundEntries.eventId, eventId)).groupBy(fundEntries.kind, fundEntries.category).orderBy(desc(sql`sum(${fundEntries.amount})`)),
      this.campaigns(undefined, { eventId }),
    ]);
    return { ...row, entries, byCategory, campaigns };
  }

  /** Charity collections: what each campaign brought in, what was spent from it, and what is left. */
  async campaigns(regionId?: string, only: { eventId?: string; ids?: string[] } = {}) {
    const inCurrency = sql`d.campaign_id = ${ref(donationCampaigns.id)} and d.currency = ${ref(donationCampaigns.currency)}`;
    const rows = await this.db
      .select({
        id: donationCampaigns.id,
        title: donationCampaigns.title,
        status: donationCampaigns.status,
        regionId: donationCampaigns.regionId,
        regionName: regions.name,
        eventId: donationCampaigns.eventId,
        currency: donationCampaigns.currency,
        goal: donationCampaigns.goalAmount,
        endsAt: donationCampaigns.endsAt,
        raised: sql<number>`(select coalesce(sum(d.amount), 0) from ${donations} d where ${inCurrency} and d.status = 'succeeded')`.mapWith(Number),
        donations: sql<number>`(select count(*)::int from ${donations} d where ${inCurrency} and d.status = 'succeeded')`,
        pending: sql<number>`(select coalesce(sum(d.amount), 0) from ${donations} d where ${inCurrency} and d.status = 'pending')`.mapWith(Number),
        otherIncome: sql<number>`(select coalesce(sum(f.amount), 0) from ${fundEntries} f where f.campaign_id = ${ref(donationCampaigns.id)} and f.kind = 'income')`.mapWith(Number),
        spent: sql<number>`(select coalesce(sum(f.amount), 0) from ${fundEntries} f where f.campaign_id = ${ref(donationCampaigns.id)} and f.kind = 'expense')`.mapWith(Number),
      })
      .from(donationCampaigns)
      .leftJoin(regions, eq(regions.id, donationCampaigns.regionId))
      .where(and(regionId ? eq(donationCampaigns.regionId, regionId) : undefined, only.eventId ? eq(donationCampaigns.eventId, only.eventId) : undefined, only.ids ? inArray(donationCampaigns.id, only.ids) : undefined))
      .orderBy(desc(donationCampaigns.createdAt))
      .limit(200);
    return rows.map((r) => ({ ...r, balance: r.raised + r.otherIncome - r.spent }));
  }

  /** Programmes and campaigns an entry can name, for the form's pickers. */
  async options(regionId?: string) {
    const since = addDays(localDate('UTC'), -730);
    const [events, campaigns] = await Promise.all([
      this.db
        .select({ id: communityEvents.id, title: communityEvents.title, currency: communityEvents.currency, startsAt: communityEvents.startsAt })
        .from(communityEvents)
        .where(and(regionId ? eq(communityEvents.regionId, regionId) : undefined, isNull(communityEvents.cancelledAt), or(gte(communityEvents.startsAt, new Date(since)), eq(communityEvents.kind, 'onusthan'))))
        .orderBy(desc(communityEvents.startsAt))
        .limit(300),
      this.db.select({ id: donationCampaigns.id, title: donationCampaigns.title, currency: donationCampaigns.currency }).from(donationCampaigns).where(regionId ? eq(donationCampaigns.regionId, regionId) : undefined).orderBy(desc(donationCampaigns.createdAt)).limit(300),
    ]);
    return { incomeCategories: INCOME_CATEGORIES, expenseCategories: EXPENSE_CATEGORIES, events, campaigns };
  }
}
