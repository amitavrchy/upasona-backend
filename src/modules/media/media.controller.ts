import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ContentService } from '../../common/content/content.service.js';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { mediaAssets, mediaKind } from '../../db/core.schema.js';
import { eq } from 'drizzle-orm';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { MediaService } from './media.service.js';

const uploadSchema = z.object({
  kind: z.enum(mediaKind.enumValues),
  filename: z.string().trim().min(1).max(200),
  contentType: z.string().trim().max(100),
  size: z.number().int().positive(),
  title: z.string().trim().max(200).optional(),
  license: z.string().trim().min(1).max(200),
  attribution: z.string().trim().max(500).optional(),
  sourceId: z.uuid().optional(),
});
const listSchema = z.object({
  kind: z.enum(mediaKind.enumValues).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  cursor: z.string().optional(),
});

@ApiTags('admin:media')
@Controller('admin/media')
export class MediaAdminController {
  constructor(
    private readonly media: MediaService,
    private readonly content: ContentService,
  ) {}

  /** Media library: browse uploaded assets with their URLs. */
  @Get()
  @AdminAccess('media', 'read')
  async list(@Query({ schema: listSchema }) q: z.infer<typeof listSchema>) {
    const page = await this.content.list(mediaAssets, {
      limit: q.limit,
      cursor: q.cursor,
      q: q.q,
      searchColumns: [mediaAssets.title, mediaAssets.key],
      where: q.kind ? eq(mediaAssets.kind, q.kind) : undefined,
    });
    return { ...page, items: await Promise.all(page.items.map(async (a) => ({ ...a, url: await this.media.url(a.key as string) }))) };
  }

  /** Step 1: get a signed PUT URL. Upload the file straight to storage, then confirm. */
  @Post('uploads')
  @AdminAccess('media', 'write')
  createUpload(@Body({ schema: uploadSchema }) body: z.infer<typeof uploadSchema>, @CurrentUser() user: AuthUser) {
    return this.media.createUpload({ ...body, uploadedBy: user.id });
  }

  /** Step 2: confirm the upload landed. */
  @Post(':id/confirm')
  @AdminAccess('media', 'write')
  @HttpCode(200)
  confirm(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ durationSeconds: z.number().int().positive().optional() }) }) body: { durationSeconds?: number },
  ) {
    return this.media.confirm(id, body.durationSeconds);
  }

  @Get(':id')
  @AdminAccess('media', 'read')
  async get(@Param('id', { schema: uuidParam }) id: string) {
    const asset = await this.media.get(id);
    return { ...asset, url: await this.media.url(asset.key) };
  }

  @Delete(':id')
  @AdminAccess('media', 'delete')
  @HttpCode(204)
  async remove(@Param('id', { schema: uuidParam }) id: string) {
    await this.media.remove(id);
  }
}
