import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { LocalizedText } from '../../common/localized.js';
import { divisionOf, writeDivision } from '../../common/scope/division.js';
import { addDays } from '../../common/time/dates.js';
import { regions } from '../../db/core.schema.js';
import type { Database, Executor } from '../../db/database.js';
import { isForeignKeyViolation, isUniqueViolation } from '../../db/errors.js';
import { ref } from '../../db/ref.js';
import { committeeMembers, committees, memberRoles, memberships, type CommitteeStatus } from '../membership/membership.schema.js';
import type { AuthUser } from '../users/user.types.js';

type Staff = Pick<AuthUser, 'id' | 'scopeRegionId'>;
export interface CommitteeInput {
  regionId?: string | null;
  name: LocalizedText;
  startsOn: string;
  endsOn: string;
  note?: string | null;
}
export type SeatInput = { membershipId: string; roleId: string };

/** The same date a year later, less a day: a one-year term. 29 February ends on 28 February. */
export function yearFrom(startsOn: string): string {
  const [y, rest] = [Number(startsOn.slice(0, 4)), startsOn.slice(4)];
  return rest === '-02-29' ? `${y + 1}-02-28` : addDays(`${y + 1}${rest}`, -1);
}

/** Committees by term. While a term is active, its positions are also the members' roles. */
@Injectable()
export class CommitteesService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async list(q: { regionId?: string; status?: CommitteeStatus }) {
    return this.db
      .select({
        id: committees.id,
        regionId: committees.regionId,
        regionName: regions.name,
        name: committees.name,
        startsOn: committees.startsOn,
        endsOn: committees.endsOn,
        status: committees.status,
        note: committees.note,
        previousId: committees.previousId,
        members: sql<number>`(select count(*)::int from ${committeeMembers} cm where cm.committee_id = ${ref(committees.id)})`,
      })
      .from(committees)
      .leftJoin(regions, eq(regions.id, committees.regionId))
      .where(and(q.regionId === 'central' ? isNull(committees.regionId) : q.regionId ? eq(committees.regionId, q.regionId) : undefined, q.status ? eq(committees.status, q.status) : undefined))
      .orderBy(sql`case ${committees.status} when 'active' then 0 when 'draft' then 1 else 2 end`, desc(committees.startsOn))
      .limit(200);
  }

  /** The committee, locked when a transaction is given. */
  private async row(user: Staff, id: string, tx?: Executor) {
    const [c] = tx ? await tx.select().from(committees).where(eq(committees.id, id)).for('update') : await this.db.select().from(committees).where(eq(committees.id, id));
    if (!c || (user.scopeRegionId && c.regionId !== user.scopeRegionId)) throw new NotFoundException('Committee not found');
    return c;
  }

  async detail(user: Staff, id: string) {
    const c = await this.row(user, id);
    const members = await this.db
      .select({
        id: committeeMembers.id,
        membershipId: committeeMembers.membershipId,
        roleId: committeeMembers.roleId,
        fullName: committeeMembers.fullName,
        roleName: committeeMembers.roleName,
        memberNo: memberships.memberNo,
        phone: memberships.phone,
        memberStatus: memberships.status,
      })
      .from(committeeMembers)
      .leftJoin(memberships, eq(memberships.id, committeeMembers.membershipId))
      .where(eq(committeeMembers.committeeId, id))
      .orderBy(asc(committeeMembers.sortOrder), asc(committeeMembers.createdAt));
    const [region] = c.regionId ? await this.db.select({ name: regions.name }).from(regions).where(eq(regions.id, c.regionId)) : [];
    return { ...c, regionName: region?.name ?? null, members };
  }

  private dates(c: { startsOn: string; endsOn: string }) {
    if (c.endsOn <= c.startsOn) throw new BadRequestException('The term must end after it starts');
  }

  async create(user: Staff, input: CommitteeInput) {
    this.dates(input);
    try {
      const [row] = await this.db.insert(committees).values({ ...input, regionId: writeDivision(user, input.regionId) }).returning();
      return this.detail(user, row.id);
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new BadRequestException('Unknown division');
      throw error;
    }
  }

  async update(user: Staff, id: string, input: Partial<Omit<CommitteeInput, 'regionId'>>) {
    const c = await this.row(user, id);
    this.dates({ ...c, ...input });
    await this.db.update(committees).set(input).where(eq(committees.id, id));
    return this.detail(user, id);
  }

  async remove(user: Staff, id: string) {
    const c = await this.row(user, id);
    if (c.status !== 'draft') throw new ConflictException('Only a draft can be deleted; past committees are kept as history');
    await this.db.delete(committees).where(and(eq(committees.id, id), eq(committees.status, 'draft')));
  }

  /** Set the whole committee, in order. A division's committee takes only its own members. */
  async setMembers(user: Staff, id: string, seats: SeatInput[]) {
    if (new Set(seats.map((s) => s.membershipId)).size !== seats.length) throw new BadRequestException('A member can hold one position in a committee');
    await this.db.transaction(async (tx) => {
      const c = await this.row(user, id, tx);
      if (c.status === 'ended') throw new ConflictException('This term has ended; renew it to change the committee');
      // One after another: a transaction has a single connection.
      const people = seats.length ? await tx.select({ id: memberships.id, fullName: memberships.fullName, status: memberships.status, regionId: memberships.regionId }).from(memberships).where(inArray(memberships.id, seats.map((x) => x.membershipId))) : [];
      const roles = seats.length ? await tx.select({ id: memberRoles.id, name: memberRoles.name }).from(memberRoles).where(and(eq(memberRoles.active, true), inArray(memberRoles.id, seats.map((x) => x.roleId)))) : [];
      const before = await this.seats(tx, id);
      const person = new Map(people.map((p) => [p.id, p]));
      const role = new Map(roles.map((r) => [r.id, r]));
      const values = seats.map((s, sortOrder) => {
        const p = person.get(s.membershipId);
        const r = role.get(s.roleId);
        if (!p || (c.regionId && p.regionId !== c.regionId)) throw new BadRequestException('Choose members of this division');
        if (p.status !== 'active') throw new BadRequestException(`${p.fullName} is not an active member`);
        if (!r) throw new BadRequestException('Unknown or inactive member role');
        return { committeeId: id, membershipId: p.id, roleId: r.id, fullName: p.fullName, roleName: r.name, sortOrder };
      });
      await tx.delete(committeeMembers).where(eq(committeeMembers.committeeId, id));
      if (values.length) await tx.insert(committeeMembers).values(values);
      if (c.status === 'active') await this.syncRoles(tx, before, seats.map((s) => s.membershipId));
    });
    return this.detail(user, id);
  }

  /** Start this term: the committee before it (same division, or central) ends, and roles pass to the new one. */
  async activate(user: Staff, id: string) {
    try {
      await this.db.transaction(async (tx) => {
        const c = await this.row(user, id, tx);
        if (c.status !== 'draft') throw new ConflictException(`This committee is already ${c.status}`);
        const now = await this.seats(tx, id);
        if (!now.length) throw new BadRequestException('Add the committee’s members first');
        const old = await tx
          .update(committees)
          .set({ status: 'ended' })
          .where(and(c.regionId ? eq(committees.regionId, c.regionId) : isNull(committees.regionId), eq(committees.status, 'active'), ne(committees.id, id)))
          .returning({ id: committees.id });
        const before = old.length ? await this.seats(tx, old[0].id) : [];
        await tx.update(committees).set({ status: 'active' }).where(eq(committees.id, id));
        await this.syncRoles(tx, before, now.flatMap((s) => (s.membershipId ? [s.membershipId] : [])));
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Another committee was started meanwhile; please reload');
      throw error;
    }
    return this.detail(user, id);
  }

  async end(user: Staff, id: string) {
    await this.db.transaction(async (tx) => {
      const c = await this.row(user, id, tx);
      if (c.status !== 'active') throw new ConflictException('Only the current committee can be ended');
      await tx.update(committees).set({ status: 'ended' }).where(eq(committees.id, id));
      await this.syncRoles(tx, await this.seats(tx, id), []);
    });
    return this.detail(user, id);
  }

  /** Next year's committee as a draft: same members and positions (those still active), ready to edit and start. */
  async renew(user: Staff, id: string, input: { name?: LocalizedText; startsOn?: string; endsOn?: string }) {
    const newId = await this.db.transaction(async (tx) => {
      const c = await this.row(user, id, tx);
      const startsOn = input.startsOn ?? addDays(c.endsOn, 1);
      const endsOn = input.endsOn ?? yearFrom(startsOn);
      this.dates({ startsOn, endsOn });
      const [next] = await tx.insert(committees).values({ regionId: c.regionId, name: input.name ?? c.name, startsOn, endsOn, previousId: c.id }).returning({ id: committees.id });
      await tx.execute(sql`
        insert into ${committeeMembers} (committee_id, membership_id, role_id, full_name, role_name, sort_order)
        select ${next.id}, m.id, r.id, m.full_name, r.name, cm.sort_order
        from ${committeeMembers} cm
        join ${memberships} m on m.id = cm.membership_id and m.status = 'active' ${c.regionId ? sql`and m.region_id = ${c.regionId}` : sql``}
        join ${memberRoles} r on r.id = cm.role_id and r.active
        where cm.committee_id = ${id}`);
      return next.id;
    });
    return this.detail(user, newId);
  }

  private seats(tx: Executor, id: string) {
    return tx.select({ membershipId: committeeMembers.membershipId, roleId: committeeMembers.roleId }).from(committeeMembers).where(eq(committeeMembers.committeeId, id));
  }

  /**
   * Members' roles follow the active committees (the central one first). Someone who left loses
   * the role that committee gave them, but keeps a different one staff assigned by hand.
   */
  private async syncRoles(tx: Executor, before: { membershipId: string | null; roleId: string | null }[], now: string[]) {
    const had = new Map(before.flatMap((b) => (b.membershipId ? [[b.membershipId, b.roleId] as const] : [])));
    const ids = [...new Set([...had.keys(), ...now])];
    if (!ids.length) return;
    const held = await tx
      .select({ membershipId: committeeMembers.membershipId, roleId: committeeMembers.roleId })
      .from(committeeMembers)
      .innerJoin(committees, eq(committees.id, committeeMembers.committeeId))
      .where(and(eq(committees.status, 'active'), inArray(committeeMembers.membershipId, ids)))
      .orderBy(sql`${committees.regionId} is null`);
    // Central rows come last, so they win.
    const role = new Map(held.map((h) => [h.membershipId!, h.roleId]));
    for (const id of ids) {
      const next = role.get(id);
      if (next) await tx.update(memberships).set({ roleId: next }).where(eq(memberships.id, id));
      else if (had.get(id)) await tx.update(memberships).set({ roleId: null }).where(and(eq(memberships.id, id), eq(memberships.roleId, had.get(id)!)));
    }
  }

  /** `central` is a filter only central staff can use. */
  regionFilter(user: Staff, asked?: string) {
    return asked === 'central' && !user.scopeRegionId ? asked : divisionOf(user, asked);
  }
}
