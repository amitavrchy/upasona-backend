import { Body, Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDrizzle } from '@nestjs/drizzle';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { tradition } from '../../db/columns.js';
import { PrivacyService } from '../privacy/privacy.service.js';
import { MediaService } from '../media/media.service.js';
import type { AuthUser } from './user.types.js';
import { UsersRepository } from './users.repository.js';

const profileSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: z.email().toLowerCase(),
    locale: z.enum(['bn', 'en', 'hi', 'sa']),
    timezone: z.string().max(64),
    regionId: z.uuid().nullable(),
    tradition: z.enum(tradition.enumValues).nullable(),
    fontScale: z.number().min(0.8).max(2),
    theme: z.enum(['system', 'light', 'dark']),
    analyticsConsent: z.boolean(),
    avatarKey: z.string().max(300).nullable(),
  })
  .partial();

const profileColumns = {
  id: users.id,
  email: users.email,
  phone: users.phone,
  name: users.name,
  role: users.role,
  avatarKey: users.avatarKey,
  locale: users.locale,
  timezone: users.timezone,
  regionId: users.regionId,
  tradition: users.tradition,
  fontScale: users.fontScale,
  theme: users.theme,
  analyticsConsent: users.analyticsConsent,
  createdAt: users.createdAt,
};

@ApiTags('me')
@ApiBearerAuth()
@Can.Anyone()
@Controller('me')
export class MeController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly privacy: PrivacyService,
    private readonly media: MediaService,
    private readonly repo: UsersRepository,
    private readonly events: EventEmitter2,
  ) {}

  @Get()
  async me(@CurrentUser() user: AuthUser) {
    const [row] = await this.db.select(profileColumns).from(users).where(eq(users.id, user.id));
    const [withUrl] = await this.media.withUrls([row]);
    return withUrl;
  }

  @Patch()
  async update(@Body({ schema: profileSchema }) body: z.infer<typeof profileSchema>, @CurrentUser() user: AuthUser) {
    if (body.email) await this.repo.assertEmailFree(body.email, user.id);
    if (body.avatarKey && !body.avatarKey.startsWith(this.media.ownKey(`avatars/${user.id}/`))) delete body.avatarKey;
    const [row] = await this.db
      .update(users)
      .set({ ...body, ...(body.email ? { emailVerified: false } : {}) })
      .where(eq(users.id, user.id))
      .returning(profileColumns);
    if (body.regionId) await this.events.emitAsync('user.region', { userId: user.id, regionId: body.regionId }).catch(() => undefined);
    return row;
  }

  /** Signed upload for the user's avatar (image only). */
  @Post('avatar-upload')
  async avatarUpload(
    @Body({ schema: z.object({ contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']), size: z.number().int().positive().max(5 * 1024 ** 2) }) })
    body: { contentType: string; size: number },
    @CurrentUser() user: AuthUser,
  ) {
    const ext = body.contentType.split('/')[1];
    const key = this.media.ownKey(`avatars/${user.id}/${Date.now()}.${ext}`);
    return { key, upload: await this.media.signedUploadFor(key, body.contentType, body.size) };
  }

  /** GDPR-style export of every piece of personal data, prepared in the background. */
  @Post('export')
  requestExport(@CurrentUser() user: AuthUser) {
    return this.privacy.requestExport(user.id);
  }

  @Get('exports')
  exports(@CurrentUser() user: AuthUser) {
    return this.privacy.exports(user.id);
  }

  /** Permanently delete the account and all personal data. */
  @Delete()
  @HttpCode(204)
  async deleteAccount(@CurrentUser() user: AuthUser) {
    await this.privacy.deleteAccount(user.id);
  }
}
