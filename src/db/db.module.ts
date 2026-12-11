import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DrizzleModule } from '@nestjs/drizzle';
import type { Env } from '../config/env.js';
import { createDatabase } from './database.js';

@Module({
  imports: [
    DrizzleModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const { db } = createDatabase(config.get('DATABASE_URL'), config.get('DATABASE_POOL_MAX'));
        return { db };
      },
    }),
  ],
})
export class DbModule {}
