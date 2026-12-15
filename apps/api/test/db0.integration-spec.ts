import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';

const BASELINE_MIGRATION = '20261215000000_db0_baseline';

describe('DB-0 database and API harness (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health reports real PostgreSQL connectivity', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    expect(response.body).toMatchObject({ status: 'ok', database: 'up' });
    expect(typeof response.body.checkedAt).toBe('string');
    expect(Number.isNaN(Date.parse(response.body.checkedAt))).toBe(false);
  });

  it('records the DB-0 baseline migration as applied', async () => {
    const rows = await prisma.$queryRaw<
      Array<{
        migration_name: string;
        finished_at: Date | null;
        rolled_back_at: Date | null;
      }>
    >`
      SELECT migration_name, finished_at, rolled_back_at
      FROM "_prisma_migrations"
      WHERE migration_name = ${BASELINE_MIGRATION}
    `;

    expect(rows).toHaveLength(1);
    expect(rows[0]?.finished_at).not.toBeNull();
    expect(rows[0]?.rolled_back_at).toBeNull();
  });

  it('contains no business tables in the public schema', async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `;

    expect(rows.map((row) => row.table_name)).toEqual(['_prisma_migrations']);
  });

  it('rolls back a failed transaction without leaving partial changes', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          'CREATE TABLE "db0_rollback_probe" ("id" integer NOT NULL)',
        );
        await tx.$executeRawUnsafe(
          'INSERT INTO "db0_rollback_probe" ("id") VALUES (1)',
        );
        throw new Error('intentional rollback');
      }),
    ).rejects.toThrow('intentional rollback');

    const rows = await prisma.$queryRaw<Array<{ relation: string | null }>>`
      SELECT to_regclass('public.db0_rollback_probe')::text AS relation
    `;

    expect(rows[0]?.relation).toBeNull();
  });
});
