import { resolve } from 'node:path';
import { config } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

config({
  path: resolve(import.meta.dirname, '../../.env'),
  quiet: true,
});

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Migrations run as the owner/migration role, never as the API runtime role.
    url: env('DEV_MIGRATION_DATABASE_URL'),
  },
});
