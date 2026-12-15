import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';

export interface HealthResponse {
  status: 'ok' | 'error';
  database: 'up' | 'down';
  checkedAt: string;
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(private readonly prisma: PrismaService) {}

  async check(): Promise<HealthResponse> {
    const checkedAt = new Date().toISOString();

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      this.logger.warn('Database health check failed');
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'down',
        checkedAt,
      } satisfies HealthResponse);
    }

    return {
      status: 'ok',
      database: 'up',
      checkedAt,
    };
  }
}
