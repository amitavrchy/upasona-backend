// Writes docs/openapi.json (the contract the admin/client repos generate their typed clients from).
import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { buildOpenApiDocument } from './openapi.js';

const app = await NestFactory.create(AppModule, { logger: ['error'] });
await app.init();
writeFileSync(new URL('../docs/openapi.json', import.meta.url), JSON.stringify(buildOpenApiDocument(app), null, 2));
await app.close();
console.log('docs/openapi.json written');
process.exit(0);
