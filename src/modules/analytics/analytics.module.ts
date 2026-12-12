import { Body, Controller, Get, HttpCode, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { isoDate } from '../../common/time/dates.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import { UpasonaModule } from '../upasona/upasona.module.js';
import type { AuthUser } from '../users/user.types.js';
import { ANALYTICS_EVENTS } from './analytics.schema.js';
import { AnalyticsService, FUNNELS, type IncomingEvent } from './analytics.service.js';

const propValue = z.union([z.string().max(200), z.number(), z.boolean()]);
const collectSchema = z.object({
  /** Signed-out clients send the consent they collected; signed-in users' saved choice wins. */
  consent: z.boolean(),
  anonymousId: z.string().min(8).max(100).optional(),
  platform: z.enum(['android', 'ios', 'web']).optional(),
  appVersion: z.string().max(30).optional(),
  locale: z.enum(['bn', 'en', 'hi', 'sa']).optional(),
  events: z
    .array(
      z.object({
        name: z.enum(ANALYTICS_EVENTS),
        props: z
          .record(z.string().max(40), propValue)
          .refine((p) => Object.keys(p).length <= 20, 'At most 20 properties')
          .optional(),
        occurredAt: z.coerce.date().optional(),
      }),
    )
    .min(1)
    .max(50),
});

@ApiTags('analytics')
@Authenticate({ optional: true })
@Can.Anyone()
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  /** Product events (consent required; dropped otherwise). */
  @Post('events')
  @HttpCode(202)
  collect(@CurrentUser() user: AuthUser | null, @Body({ schema: collectSchema }) b: z.infer<typeof collectSchema> & { events: IncomingEvent[] }) {
    return this.analytics.collect(user, b);
  }
}

const daysQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

@ApiTags('admin:dashboard')
@Controller('admin/dashboard')
export class DashboardController {
  constructor(private readonly analytics: AnalyticsService) {}

  /** DAU/WAU/MAU, stickiness, sign-ups, platforms and languages. */
  @Get('overview')
  @AdminAccess('dashboard', 'read')
  overview(@Query({ schema: daysQuery }) q: { days: number }) {
    return this.analytics.overview(q.days);
  }

  /** Completion rates, streak distribution and drop-off. */
  @Get('engagement')
  @AdminAccess('dashboard', 'read')
  engagement(@Query({ schema: daysQuery }) q: { days: number }) {
    return this.analytics.engagement(q.days);
  }

  @Get('funnels')
  @AdminAccess('dashboard', 'read')
  funnels() {
    return Object.entries(FUNNELS).map(([key, f]) => ({ key, label: f.label, steps: f.steps.length }));
  }

  @Get('funnels/:name')
  @AdminAccess('dashboard', 'read')
  async funnel(@Param('name', { schema: z.string().max(40) }) name: string, @Query({ schema: daysQuery }) q: { days: number }) {
    const f = await this.analytics.funnel(name, q.days);
    if (!f) throw new NotFoundException('Unknown funnel');
    return f;
  }

  @Get('popular')
  @AdminAccess('dashboard', 'read')
  popular(@Query({ schema: daysQuery.extend({ limit: z.coerce.number().int().min(1).max(50).default(10) }) }) q: { days: number; limit: number }) {
    return this.analytics.popular(q.days, q.limit);
  }

  /** Items per content type, with counts per workflow status (draft, review, approved, published, archived). */
  @Get('content')
  @AdminAccess('dashboard', 'read')
  content() {
    return this.analytics.contentCounts();
  }

  @Get('history')
  @AdminAccess('dashboard', 'read')
  history(@Query({ schema: z.object({ from: isoDate, to: isoDate }) }) q: { from: string; to: string }) {
    return this.analytics.history(q.from, q.to);
  }
}

@Module({ imports: [UpasonaModule], controllers: [AnalyticsController, DashboardController], providers: [AnalyticsService] })
export class AnalyticsModule {}
