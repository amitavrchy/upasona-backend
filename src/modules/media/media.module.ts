import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InMemoryDisk, S3Disk, StorageModule } from '@nestjs/storage';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { Env } from '../../config/env.js';
import { MediaAdminController } from './media.controller.js';
import { MediaService } from './media.service.js';

/**
 * Static keys (local MinIO) when both are set; otherwise the AWS default credential chain
 * (env, profile, EC2 instance role), resolved lazily so the API still boots without any.
 */
export function s3Credentials(accessKeyId: string, secretAccessKey: string, chain: () => Promise<{ accessKeyId: string; secretAccessKey: string; sessionToken?: string }> = fromNodeProviderChain()) {
  if (accessKeyId && secretAccessKey) return { accessKeyId, secretAccessKey };
  return async () => {
    try {
      const { accessKeyId: id, secretAccessKey: secret, sessionToken } = await chain();
      return { accessKeyId: id, secretAccessKey: secret, ...(sessionToken ? { sessionToken } : {}) };
    } catch (error) {
      throw new Error(`Media storage is not configured: set S3_ACCESS_KEY/S3_SECRET_KEY or provide AWS credentials (${(error as Error).message})`);
    }
  };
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
