import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { currentBrand } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import { InjectDrizzle } from '@nestjs/drizzle';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { TokenService } from '@nestjs/authentication';
import { ZipArchive } from 'archiver';
import { and, desc, eq } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { dataExports, devices, notificationPrefs, users } from '../../db/core.schema.js';
import { tenantJobId, withTenant } from '../../common/tenancy/tenant-context.js';
import { QUEUES } from '../../common/queue/queue.module.js';
import { UserKeysService } from '../../common/crypto/user-keys.service.js';
import { MediaService } from '../media/media.service.js';
import { PrivacyRegistry } from './privacy.registry.js';

@Injectable()
export class PrivacyService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @InjectQueue(QUEUES.privacy) private readonly queue: Queue,
    private readonly registry: PrivacyRegistry,
    private readonly media: MediaService,
    private readonly tokens: TokenService,
    private readonly keys: UserKeysService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async requestExport(userId: string) {
    const [row] = await this.db.insert(dataExports).values({ userId }).returning();
    await this.queue.add('export', withTenant({ exportId: row.id }), { jobId: tenantJobId(`export-${row.id}`) });
    return row;
  }

  async exports(userId: string) {
    const rows = await this.db.select().from(dataExports).where(eq(dataExports.userId, userId)).orderBy(desc(dataExports.createdAt)).limit(10);
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        status: r.status,
        createdAt: r.createdAt,
        completedAt: r.completedAt,
        downloadUrl: r.status === 'ready' ? await this.media.url(r.fileKey, { download: `${currentBrand(this.config).slug}-export-${r.id}.zip` }) : null,
      })),
    );
  }

  /** Worker: collect every feature's personal data (decrypted) into a zip in storage. */
  async buildExport(exportId: string) {
    const [job] = await this.db.select().from(dataExports).where(eq(dataExports.id, exportId));
    if (!job || job.status !== 'pending') return;
    try {
      const [profile] = await this.db.select().from(users).where(eq(users.id, job.userId));
      const { dataKeyWrapped: _omit, ...publicProfile } = profile;
      const parts: Record<string, unknown> = {
        profile: publicProfile,
        notificationPrefs: (await this.db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, job.userId)))[0] ?? null,
        devices: await this.db.select({ platform: devices.platform, appVersion: devices.appVersion, lastSeenAt: devices.lastSeenAt }).from(devices).where(eq(devices.userId, job.userId)),
      };
      for (const p of this.registry.all()) parts[p.name] = await p.export(job.userId);

      const buffer = await zip(Object.entries(parts).map(([name, data]) => ({ name: `${name}.json`, data: JSON.stringify(data, null, 2) })));
      const key = this.media.ownKey(`exports/${job.userId}/${exportId}.zip`);
      await this.media.putBuffer(key, buffer, 'application/zip');
      await this.db.update(dataExports).set({ status: 'ready', fileKey: key, completedAt: new Date() }).where(eq(dataExports.id, exportId));
    } catch (error) {
      await this.db.update(dataExports).set({ status: 'failed', error: String(error).slice(0, 500) }).where(eq(dataExports.id, exportId));
      throw error;
    }
  }

  /** Permanent deletion: files, sessions, then the user row (every personal table cascades). */
  async deleteAccount(userId: string) {
    const keys: string[] = [];
    for (const p of this.registry.all()) if (p.storageKeys) keys.push(...(await p.storageKeys(userId)));
    const exportsRows = await this.db.select({ k: dataExports.fileKey }).from(dataExports).where(and(eq(dataExports.userId, userId)));
    keys.push(...exportsRows.map((r) => r.k).filter((k): k is string => !!k));
    const [u] = await this.db.select({ avatar: users.avatarKey }).from(users).where(eq(users.id, userId));
    if (!u) throw new NotFoundException();
    if (u.avatar) keys.push(u.avatar);

    await this.media.deleteKeys(keys).catch(() => undefined);
    await this.tokens.revokeAll(userId);
    await this.db.delete(users).where(eq(users.id, userId));
    this.keys.forget(userId);
  }
}

function zip(files: { name: string; data: string }[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 9 } });
    const chunks: Buffer[] = [];
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);
    for (const f of files) archive.append(f.data, { name: f.name });
    void archive.finalize();
  });
}
