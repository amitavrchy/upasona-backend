import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InMemoryDisk, S3Disk, StorageModule } from '@nestjs/storage';
import type { Env } from '../../config/env.js';
import { MediaAdminController } from './media.controller.js';
import { MediaService } from './media.service.js';

// Without keys the API still boots; only media calls fail until S3 is configured.
export function s3Credentials(accessKeyId: string, secretAccessKey: string) {
  if (accessKeyId && secretAccessKey) return { accessKeyId, secretAccessKey };
  return () => Promise.reject(new Error('Media storage is not configured: set S3_ACCESS_KEY and S3_SECRET_KEY'));
}

// Global: nearly every feature resolves media keys to URLs.
@Global()
@Module({
  imports: [
    StorageModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        default: 'media',
        disks: {
          media:
            config.get('NODE_ENV') === 'test'
              ? new InMemoryDisk({ signedUrls: { baseUrl: 'http://localhost/test-files', keys: ['test-only-signing-key-0123456789abcdef'] } })
              : new S3Disk({
                  bucket: config.get('S3_BUCKET'),
                  region: config.get('S3_REGION'),
                  endpoint: config.get('S3_ENDPOINT', { infer: true }),
                  forcePathStyle: config.get('S3_FORCE_PATH_STYLE'),
                  credentials: s3Credentials(config.get('S3_ACCESS_KEY'), config.get('S3_SECRET_KEY')),
                }),
        },
      }),
    }),
  ],
  controllers: [MediaAdminController],
  providers: [MediaService],
  exports: [MediaService],
})
export class MediaModule {}
