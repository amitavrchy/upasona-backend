import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { z } from 'zod';

/** Zod → OpenAPI 3.0, documenting Date params as ISO strings instead of failing on them. */
function zodConverter(schema: unknown, { schemaType }: { schemaType: 'input' | 'output' }) {
  if (!(schema instanceof z.ZodType)) return undefined;
  return z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: schemaType,
    unrepresentable: 'any',
    override: (ctx) => {
      const def = (ctx.zodSchema as { _zod: { def: { type: string } } })._zod.def;
      if (def.type === 'date') {
        ctx.jsonSchema.type = 'string';
        ctx.jsonSchema.format = 'date-time';
      }
    },
  }) as Record<string, unknown>;
}

export function buildOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('Upasona API')
    .setDescription(
      'REST API for the Upasona mobile app, client web panel and admin panel. ' +
        'Send Accept-Language (bn, en, hi, sa) or ?lang= to choose the content language. ' +
        'Admin routes live under /admin and need a staff role with the module permission.',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config, { standardSchemaConverter: zodConverter as never });
  document.paths['/docs-json'] = { get: { summary: 'This OpenAPI document', responses: { '200': { description: 'The document' } } } };
  return document;
}

export function setupOpenApi(app: INestApplication) {
  SwaggerModule.setup('docs', app, () => buildOpenApiDocument(app));
}
