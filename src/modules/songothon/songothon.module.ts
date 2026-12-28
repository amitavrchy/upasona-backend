import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { outOfScopeTerm } from '../../common/scope/out-of-scope.js';
import { divisionOf } from '../../common/scope/division.js';
import { addDays, isoDate, localDate } from '../../common/time/dates.js';
import type { Database } from '../../db/database.js';
import { eventAttendance, EVENT_KINDS } from '../events/events.schema.js';
import { EventsModule } from '../events/events.module.js';
import { COMMITTEE_STATUS } from '../membership/membership.schema.js';
import { MembershipModule } from '../membership/membership.module.js';
import { MembershipService } from '../membership/membership.service.js';
import { panditServiceSchema, weeklyHours } from '../pandits/pandits.module.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import { AdminPolicy } from '../rbac/admin.policy.js';
import type { AuthUser } from '../users/user.types.js';
import { AttendanceService } from './attendance.service.js';
import { CommitteesService, type CommitteeInput, type SeatInput } from './committees.service.js';
import { SongothonMembersService, type PurohitInput } from './members.service.js';

const divisionQuery = z.object({ regionId: z.uuid().optional() });
const note = z.string().trim().max(1000).nullable().optional();
const committeeSchema = z.object({
  /** Empty = the central committee. */
  regionId: z.uuid().nullable().optional(),
  name: localizedText,
  startsOn: isoDate,
  endsOn: isoDate,
  note,
});
const seats = z.object({ members: z.array(z.object({ membershipId: z.uuid(), roleId: z.uuid() })).max(200) });
const purohitSchema = z
  .object({
    services: z.array(panditServiceSchema).min(1).max(30),
    city: z.string().trim().max(120).nullable().optional(),
    serviceArea: z.string().trim().max(300).nullable().optional(),
    /** Shown to a person only after their booking is accepted. */
    phone: z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/).nullable().optional(),
    bio: optionalLocalizedText.nullable().optional(),
    weeklyHours: weeklyHours.default([]),
    acceptingBookings: z.boolean().default(true),
  })
  .superRefine((p, ctx) => {
    const term = outOfScopeTerm(p.bio as never, ...p.services.flatMap((s) => [s.key, s.name]));
    if (term) ctx.addIssue({ code: 'custom', message: `"${term}" is outside this app's scope`, path: ['services'] });
  });
const attendanceSchema = z.object({
  /** User ids of the members who came; everyone else is absent. */
  present: z.array(z.uuid()).max(5000),
  guests: z.number().int().min(0).max(100_000).default(0),
  note,
});

/** The organisation's CRM. Central staff see every division; a division's staff see their own. */
@ApiTags('admin:songothon')
@ApiBearerAuth()
@Controller('admin/songothon')
export class SongothonController {
  constructor(
    private readonly membership: MembershipService,
    private readonly members: SongothonMembersService,
    private readonly committees: CommitteesService,
    private readonly attendance: AttendanceService,
  ) {}

  /** The divisions this staff member can choose from. */
  @Get('divisions')
  @Can(AdminPolicy, 'staff')
  divisions(@CurrentUser() user: AuthUser) {
    return this.members.divisions(divisionOf(user));
  }

  /** Member activity: joining, app use, practice, quiet members, by division and tag. */
  @Get('dashboard')
  @AdminAccess('membership', 'read')
  dashboard(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery }) q: { regionId?: string }) {
    return this.members.dashboard(divisionOf(user, q.regionId));
  }

  // ---------- one member ----------

  /** Upasona and lifestyle history (from the app), participation, giving, committee positions, purohit work. */
  @Get('members/:id/activity')
  @AdminAccess('membership', 'read')
  async activity(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.members.activity(await this.membership.assertMember(user, id));
  }

  @Get('purohits')
  @AdminAccess('membership', 'read')
  purohits(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery }) q: { regionId?: string }) {
    return this.members.purohits(divisionOf(user, q.regionId));
  }

  /** Make a member a purohit people can book in the app, or update their profile. */
  @Put('members/:id/purohit')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  async assignPurohit(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: purohitSchema }) b: PurohitInput) {
    return this.members.assignPurohit(await this.membership.assertMember(user, id), user.id, b);
  }

  @Delete('members/:id/purohit')
  @AdminAccess('membership', 'write')
  @HttpCode(204)
  async removePurohit(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.members.removePurohit(await this.membership.assertMember(user, id));
  }

  // ---------- committees ----------

  @Get('committees')
  @AdminAccess('membership', 'read')
  listCommittees(@CurrentUser() user: AuthUser, @Query({ schema: z.object({ regionId: z.union([z.uuid(), z.literal('central')]).optional(), status: z.enum(COMMITTEE_STATUS).optional() }) }) q: { regionId?: string; status?: (typeof COMMITTEE_STATUS)[number] }) {
    return this.committees.list({ ...q, regionId: this.committees.regionFilter(user, q.regionId) });
  }

  @Post('committees')
  @AdminAccess('membership', 'write')
  createCommittee(@CurrentUser() user: AuthUser, @Body({ schema: committeeSchema }) b: CommitteeInput) {
    return this.committees.create(user, b);
  }

  @Get('committees/:id')
  @AdminAccess('membership', 'read')
  committee(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.committees.detail(user, id);
  }

  @Patch('committees/:id')
  @AdminAccess('membership', 'write')
  updateCommittee(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: committeeSchema.omit({ regionId: true }).partial() }) b: Partial<Omit<CommitteeInput, 'regionId'>>) {
    return this.committees.update(user, id, b);
  }

  /** Delete a draft; past committees stay. */
  @Delete('committees/:id')
  @AdminAccess('membership', 'write')
  @HttpCode(204)
  removeCommittee(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.committees.remove(user, id);
  }

  /** The committee's members and positions, in order (replaces the list). */
  @Put('committees/:id/members')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  setSeats(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: seats }) b: { members: SeatInput[] }) {
    return this.committees.setMembers(user, id, b.members);
  }

  /** Start the term; the committee before it ends and the members' roles change over. */
  @Post('committees/:id/activate')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  activate(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.committees.activate(user, id);
  }

  @Post('committees/:id/end')
  @AdminAccess('membership', 'write')
  @HttpCode(200)
  end(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.committees.end(user, id);
  }

  /** Draft next year's committee from this one. */
  @Post('committees/:id/renew')
  @AdminAccess('membership', 'write')
  renew(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: committeeSchema.pick({ name: true, startsOn: true, endsOn: true }).partial() }) b: Partial<Pick<CommitteeInput, 'name' | 'startsOn' | 'endsOn'>>) {
    return this.committees.renew(user, id, b);
  }

  // ---------- attendance ----------

  /** Attendance over a period (last 180 days unless given): each meeting, by month, by division, top participants. */
  @Get('attendance')
  @AdminAccess('events', 'read')
  report(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery.extend({ from: isoDate.optional(), to: isoDate.optional(), kind: z.enum(EVENT_KINDS).optional() }) }) q: { regionId?: string; from?: string; to?: string; kind?: (typeof EVENT_KINDS)[number] }) {
    const to = q.to ?? localDate('Asia/Dhaka');
    const from = q.from ?? addDays(to, -180);
    this.members.assertPeriod(from, to);
    return this.attendance.report({ from, to, kind: q.kind, regionId: divisionOf(user, q.regionId) });
  }

  /** The dates an event met on, and where attendance was taken. */
  @Get('events/:id/sessions')
  @AdminAccess('events', 'read')
  sessions(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Query({ schema: z.object({ from: isoDate.optional(), to: isoDate.optional() }) }) q: { from?: string; to?: string }) {
    return this.attendance.sessions(user, id, q);
  }

  /** The roll for one meeting: the members expected and who came. */
  @Get('events/:id/sessions/:date')
  @AdminAccess('events', 'read')
  roll(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('date', { schema: isoDate }) date: string) {
    return this.attendance.roll(user, id, date);
  }

  @Put('events/:id/sessions/:date')
  @AdminAccess('events', 'write')
  @HttpCode(200)
  take(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('date', { schema: isoDate }) date: string, @Body({ schema: attendanceSchema }) b: z.infer<typeof attendanceSchema>) {
    return this.attendance.take(user, id, date, b);
  }

  @Delete('events/:id/sessions/:date')
  @AdminAccess('events', 'write')
  @HttpCode(204)
  removeSession(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('date', { schema: isoDate }) date: string) {
    return this.attendance.remove(user, id, date);
  }
}

@Module({
  imports: [MembershipModule, EventsModule],
  controllers: [SongothonController],
  providers: [SongothonMembersService, CommitteesService, AttendanceService],
})
export class SongothonModule implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'attendance', export: async (userId) => ({ attendance: await this.db.select({ eventId: eventAttendance.eventId, date: eventAttendance.date }).from(eventAttendance).where(eq(eventAttendance.userId, userId)) }) });
  }
}
