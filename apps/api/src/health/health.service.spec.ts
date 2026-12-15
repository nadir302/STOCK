import { ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service.js';
import { HealthService } from './health.service.js';

describe('HealthService', () => {
  function createService(
    queryRaw: () => Promise<unknown>,
  ): HealthService {
    return new HealthService({ $queryRaw: queryRaw } as unknown as PrismaService);
  }

  it('reports the database as up after a successful query', async () => {
    let calls = 0;
    const service = createService(async () => {
      calls += 1;
      return [{ '?column?': 1 }];
    });

    const result = await service.check();

    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: 'ok', database: 'up' });
    expect(Number.isNaN(Date.parse(result.checkedAt))).toBe(false);
  });

  it('throws a sanitized 503 response when the database query fails', async () => {
    const service = createService(async () => {
      throw new Error(
        'connection refused for postgresql://user:secret@db/internal',
      );
    });

    let thrown: unknown;
    try {
      await service.check();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ServiceUnavailableException);
    const exception = thrown as ServiceUnavailableException;
    expect(exception.getStatus()).toBe(503);
    expect(exception.getResponse()).toMatchObject({
      status: 'error',
      database: 'down',
    });
    expect(JSON.stringify(exception.getResponse())).not.toContain('secret');
  });
});
