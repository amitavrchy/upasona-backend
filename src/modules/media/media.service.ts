import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Storage } from '@nestjs/storage';
import { eq } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { mediaAssets } from '../../db/core.schema.js';
import { currentTenant } from '../../common/tenancy/tenant-context.js';

export type MediaKind = 'image' | 'audio' | 'video' | 'pdf' | 'other';

const RULES: Record<MediaKind, { types: RegExp; maxBytes: number }> = {
  image: { types: /^image\/(jpeg|png|webp|gif|avif)$/, maxBytes: 10 * 1024 ** 2 },
  audio: { types: /^audio\/(mpeg|mp4|aac|ogg|wav|x-wav|webm|x-m4a)$/, maxBytes: 200 * 1024 ** 2 },
  video: { types: /^video\/(mp4|webm|quicktime)$/, maxBytes: 2 * 1024 ** 3 },
  pdf: { types: /^application\/pdf$/, maxBytes: 300 * 1024 ** 2 },
  other: { types: /^(text\/(csv|plain)|application\/json)$/, maxBytes: 20 * 1024 ** 2 },
};

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'file';

@Injectable()
export class MediaService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly storage: Storage,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Where this app's file goes: an organisation's files live under `t/<code>/`, the main app's at the root. */
  ownKey(path: string) {
    const { code } = currentTenant();
    return code ? `t/${code}/${path}` : path;
  }

  /**
   * Whether a stored key may be served here. Its own files always; inside an organisation also
   * main-app content it copied (those rows keep the main app's file keys), but never another
   * organisation's files or the main app's private ones (exports, avatars, users' own files).
   */
  readable(key: string) {
    const { code } = currentTenant();
    if (key.startsWith('t/')) return code !== null && key.startsWith(`t/${code}/`);
    return code === null || !/^(exports|avatars|users)\//.test(key);
  }

  async createUpload(input: {
    kind: MediaKind;
    filename: string;
    contentType: string;
    size: number;
    title?: string;
    license?: string;
    attribution?: string;
    sourceId?: string;
    uploadedBy: string;
  }) {
    const rule = RULES[input.kind];
    if (!rule.types.test(input.contentType)) throw new BadRequestException(`Content type ${input.contentType} not allowed for ${input.kind}`);
    if (input.size > rule.maxBytes) throw new BadRequestException(`File too large for ${input.kind}`);
    const ext = input.filename.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() ?? 'bin';
    const now = new Date();
    const key = this.ownKey(`${input.kind}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}-${slug(input.filename)}.${ext}`);
    const upload = await this.storage.disk().signedUpload(key, {
      contentType: input.contentType,
      contentLength: input.size,
      expiresIn: '30m',
    });
    const [asset] = await this.db
      .insert(mediaAssets)
      .values({
        key,
        kind: input.kind,
        contentType: input.contentType,
        size: input.size,
        title: input.title ?? input.filename,
        license: input.license ?? 'unspecified',
        attribution: input.attribution ?? null,
        sourceId: input.sourceId ?? null,
        uploadedBy: input.uploadedBy,
      })
      .returning();
    return { asset, upload };
  }

  /** After the client PUT the file: check it exists and record its real size. */
  async confirm(id: string, durationSeconds?: number) {
    const asset = await this.get(id);
    const stat = await this.storage.disk().stat(asset.key).catch(() => null);
    if (!stat) throw new BadRequestException('File was not uploaded');
    const [row] = await this.db
      .update(mediaAssets)
      .set({ confirmed: true, size: stat.size ?? asset.size, durationSeconds: durationSeconds ?? asset.durationSeconds })
      .where(eq(mediaAssets.id, id))
      .returning();
    return row;
  }

  async get(id: string) {
    const [row] = await this.db.select().from(mediaAssets).where(eq(mediaAssets.id, id));
    if (!row) throw new NotFoundException();
    return row;
  }

  async remove(id: string) {
    const asset = await this.get(id);
    await this.storage.disk().delete(asset.key).catch(() => undefined);
    await this.db.delete(mediaAssets).where(eq(mediaAssets.id, id));
  }

  /** URL a client can fetch: the CDN when configured, else a short-lived signed URL. */
  async url(key: string | null | undefined, opts: { download?: string } = {}): Promise<string | null> {
    if (!key || !this.readable(key)) return null;
    const cdn = this.config.get('CDN_BASE_URL', { infer: true });
    if (cdn && !opts.download) return `${cdn.replace(/\/$/, '')}/${key}`;
    return this.storage.disk().signedUrl(key, {
      expiresIn: this.config.get('SIGNED_URL_TTL') as never,
      ...(opts.download ? { filename: opts.download, disposition: 'attachment' as const } : {}),
    });
  }

  /** Replace every `*Key` field of each object with a resolved `*Url` (e.g. audioKey → audioUrl). */
  async withUrls<T extends Record<string, unknown>>(rows: T[]): Promise<(T & Record<string, string | null>)[]> {
    return Promise.all(
      rows.map(async (row) => {
        const out: Record<string, unknown> = { ...row };
        for (const [k, v] of Object.entries(row)) {
          if (k.endsWith('Key') && (typeof v === 'string' || v === null)) out[`${k.slice(0, -3)}Url`] = await this.url(v as string | null);
        }
        return out as T & Record<string, string | null>;
      }),
    );
  }

  /** Signed PUT for a caller-chosen key (user-owned files such as avatars); build it with ownKey. */
  signedUploadFor(key: string, contentType: string, size: number) {
    if (!this.readable(key)) throw new BadRequestException('Not a file of this app');
    return this.storage.disk().signedUpload(key, { contentType, contentLength: size, expiresIn: '15m' });
  }

  async putBuffer(key: string, body: Buffer, contentType: string) {
    if (!this.readable(key)) throw new BadRequestException('Not a file of this app');
    await this.storage.disk().put(key, body, { contentType });
    return key;
  }

  getBuffer(key: string) {
    if (!this.readable(key)) return Promise.reject(new NotFoundException('File not found'));
    return this.storage.disk().getBuffer(key);
  }

  deleteKeys(keys: string[]) {
    return keys.length ? this.storage.disk().delete(keys) : Promise.resolve();
  }
}
