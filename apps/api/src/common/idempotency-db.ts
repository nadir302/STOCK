import type { Prisma } from '../generated/prisma/client.js';
import { AppError } from './errors.js';

export type IdempotencyClaimRow = { claim: string | object };

export type IdempotencyClaim =
  | { claimed: true }
  | { claimed: false; responseType: string | null; responseId: string | null };

export function parseClaim(value: string | object): IdempotencyClaim {
  const obj = typeof value === 'string' ? JSON.parse(value) : value;
  if (obj.claimed === true) return { claimed: true };
  return {
    claimed: false,
    responseType: obj.responseType ?? null,
    responseId: obj.responseId ?? null,
  };
}

export async function claimIdempotency(
  tx: Prisma.TransactionClient,
  params: { organizationId: string; actorUserId: string; operation: string; idempotencyKey: string; payloadHash: string },
): Promise<IdempotencyClaim> {
  const rows = await tx.$queryRaw<Array<{ claim: unknown }>>`
    SELECT api."idempotency_claim"(
      ${params.organizationId}::uuid,
      ${params.operation}::text,
      ${params.idempotencyKey}::text,
      ${params.payloadHash}::text,
      ${params.actorUserId}::uuid
    ) AS claim
  `;
  const raw = rows[0]?.claim;
  if (raw === undefined || raw === null) throw new AppError('INTERNAL_ERROR');
  return parseClaim(raw as any);
}

export async function completeIdempotency(
  tx: Prisma.TransactionClient,
  params: { organizationId: string; operation: string; idempotencyKey: string; responseType: string; responseId: string },
): Promise<void> {
  await tx.$queryRaw`
    SELECT api."idempotency_complete"(
      ${params.organizationId}::uuid,
      ${params.operation}::text,
      ${params.idempotencyKey}::text,
      ${params.responseType}::text,
      ${params.responseId}::text
    ) AS ok
  `;
}
