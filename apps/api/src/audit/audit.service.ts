import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import {
  validateAuditMetadata,
  type AuditMetadata,
} from './audit-metadata.js';

export {
  AUDIT_METADATA_ALLOWED_KEYS,
  AUDIT_METADATA_MAX_BYTES,
  InvalidAuditMetadataError,
  validateAuditMetadata,
} from './audit-metadata.js';

export type AuditOutcome = 'SUCCESS' | 'FAILURE' | 'DENIED';

export type AuditContext =
  | {
      actorType: 'USER';
      organizationId: string;
      actorUserId: string;
    }
  | {
      actorType: 'PLATFORM_ADMIN';
      actorPlatformAdminId: string;
      organizationId?: string | null;
    }
  | {
      actorType: 'SYSTEM';
      organizationId?: string | null;
    };

export interface RecordAuditEventInput {
  context: AuditContext;
  action: string;
  targetType: string;
  targetId?: string | null;
  outcome?: AuditOutcome;
  requestId?: string | null;
  metadata?: unknown;
}

export interface RecordedAuditEvent {
  id: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Appends one audit event. Tenant actor context supplies organizationId;
   * callers cannot pass an independent tenant id next to a USER actor. The
   * metadata allow-list is validated before any database write is attempted.
   *
   * Writes use explicit scalar columns rather than Prisma nested relation
   * connects, following ADR-0004.
   */
  async record(input: RecordAuditEventInput): Promise<RecordedAuditEvent> {
    const metadata: AuditMetadata = validateAuditMetadata(input.metadata);
    const context = input.context;
    const organizationId =
      context.actorType === 'USER'
        ? context.organizationId
        : (context.organizationId ?? null);

    return this.prisma.auditLog.create({
      data: {
        organizationId,
        actorType: context.actorType,
        actorUserId:
          context.actorType === 'USER' ? context.actorUserId : null,
        actorPlatformAdminId:
          context.actorType === 'PLATFORM_ADMIN'
            ? context.actorPlatformAdminId
            : null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        outcome: input.outcome ?? 'SUCCESS',
        requestId: input.requestId ?? null,
        metadata,
      },
      select: { id: true },
    });
  }
}
