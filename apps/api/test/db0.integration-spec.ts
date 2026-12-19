import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { createOwnerPool } from './helpers/db.js';

const BASELINE_MIGRATION = '20261215000000_db0_baseline';

describe('DB-0 database and API harness (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let owner: Pool;

  beforeAll(async () => {
    owner = createOwnerPool();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    await owner.end();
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
    // Migration history is readable only by the owner/migration role.
    const rows = await owner.query<{
      migration_name: string;
      finished_at: Date | null;
      rolled_back_at: Date | null;
    }>(
      `SELECT migration_name, finished_at, rolled_back_at
       FROM "_prisma_migrations"
       WHERE migration_name = $1`,
      [BASELINE_MIGRATION],
    );

    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.finished_at).not.toBeNull();
    expect(rows.rows[0]?.rolled_back_at).toBeNull();
  });

  it('rolls back a failed transaction without leaving partial changes', async () => {
    const slug = `rollback-${Date.now()}`;
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.organization.create({
          data: { name: 'Rollback Probe', slug },
        });
        throw new Error('intentional rollback');
      }),
    ).rejects.toThrow('intentional rollback');

    const organization = await prisma.organization.findUnique({
      where: { slug },
    });
    expect(organization).toBeNull();
  });
});
