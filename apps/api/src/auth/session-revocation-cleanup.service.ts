import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { loadAppConfig } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';

@Injectable()
export class SessionRevocationCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionRevocationCleanupService.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly intervalMs: number;
  private running = false;

  constructor(private readonly prisma: PrismaService) {
    this.intervalMs = loadAppConfig().authRevocationCleanupIntervalSeconds * 1000;
  }

  onModuleInit(): void {
    this.start();
  }

  onModuleDestroy(): void {
    this.stop();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runCleanup();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async runCleanup(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const rows = await this.prisma.$queryRaw<Array<{ cleanup_expired_session_revocations: number }>>`
        SELECT api."cleanup_expired_session_revocations"(clock_timestamp())::int AS cleanup_expired_session_revocations
      `;
      return rows[0]?.cleanup_expired_session_revocations ?? 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Session revocation cleanup failed: ${message}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  // Exposed for tests.
  hasTimer(): boolean {
    return this.timer !== null;
  }

  getIntervalMs(): number {
    return this.intervalMs;
  }
}
