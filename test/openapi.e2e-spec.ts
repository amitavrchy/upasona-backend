import { buildOpenApiDocument } from '../src/openapi.js';
import { createTestApp, type TestContext } from './helpers.js';

describe('OpenAPI document (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('documents Zod request bodies and query parameters', () => {
    const doc = JSON.parse(JSON.stringify(buildOpenApiDocument(ctx.app)));
    const body = doc.paths['/admin/pranayam/types'].post.requestBody.content['application/json'].schema;
    expect(body.properties.slug).toBeDefined();
    expect(body.properties.name.required).toEqual(['bn']);
    const params = doc.paths['/admin/pranayam/types'].get.parameters.map((p: { name: string }) => p.name);
    expect(params).toEqual(expect.arrayContaining(['limit', 'cursor', 'q', 'status']));
  });
});
