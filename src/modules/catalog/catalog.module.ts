import { Module } from '@nestjs/common';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { regions, sources } from '../../db/core.schema.js';
import { CatalogController } from './catalog.controller.js';
import { regionSchema, sourceSchema } from './catalog.schemas.js';

const SourcesAdmin = createAdminCrudController({
  path: 'sources',
  module: 'sources',
  entityType: 'source',
  table: sources,
  create: sourceSchema,
  update: sourceSchema.partial(),
  labelField: 'name',
  searchColumns: () => [sources.name, sources.url],
});

const RegionsAdmin = createAdminCrudController({
  path: 'regions',
  module: 'regions',
  entityType: 'region',
  table: regions,
  create: regionSchema,
  update: regionSchema.partial(),
  localizedFields: ['name'],
  labelField: 'code',
  searchColumns: () => [regions.code, regions.country],
});

@Module({ controllers: [CatalogController, SourcesAdmin, RegionsAdmin] })
export class CatalogModule {}
