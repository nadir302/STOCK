import { randomUUID } from 'node:crypto';
import {
  approveSalesOrder,
  cancelSalesOrder,
  createCustomer,
  createSalesOrder,
  hashPayload,
  key,
  submitSalesOrder,
  type SalesOrderLineInput,
} from './inventory.js';
import type { DbClient } from './db.js';

/**
 * Deterministic, date-complete test-fixture helpers.
 * Uses only existing approved fixture mechanisms (SQL domain functions through
 * the existing inventory test helpers) against disposable stockflow_test.
 * Dates are fixed calendar dates - never wall-clock/random - so measurements
 * are reproducible. Do not run against development/production/shared databases.
 */
export function fixedDateRange(startDate: string, days: number, skip: string[] = []): string[] {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  if (Number.isNaN(start)) throw new Error(`Invalid startDate: ${startDate}`);
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    return date;
  }).filter((date) => !skip.includes(date));
}

export async function seedDatedCustomer(
  db: DbClient,
  input: { orgId: string; actorId: string; label: string },
): Promise<string> {
  return createCustomer(db, {
    orgId: input.orgId,
    actorId: input.actorId,
    key: key('fixture-customer'),
    hash: hashPayload({ fixture: input.label }),
    code: `CUS-${input.label}-${randomUUID().slice(0, 8)}`,
    name: `Fixture Customer ${input.label}`,
  });
}

export async function seedApprovedSalesOrder(
  runtime: DbClient,
  input: {
    orgId: string;
    creatorId: string;
    approverId: string;
    customerId: string;
    soNumber: string;
    lines: SalesOrderLineInput[];
  },
): Promise<string> {
  const soId = await createSalesOrder(runtime, {
    orgId: input.orgId,
    actorId: input.creatorId,
    key: key('fixture-so'),
    hash: hashPayload({ so: input.soNumber }),
    customerId: input.customerId,
    soNumber: input.soNumber,
    lines: input.lines,
  });
  await submitSalesOrder(runtime, {
    orgId: input.orgId,
    actorId: input.creatorId,
    key: key('fixture-submit'),
    hash: hashPayload({ submit: input.soNumber }),
    soId,
  });
  await approveSalesOrder(runtime, {
    orgId: input.orgId,
    actorId: input.approverId,
    key: key('fixture-approve'),
    hash: hashPayload({ approve: input.soNumber }),
    soId,
  });
  return soId;
}

export async function seedDraftSalesOrder(
  runtime: DbClient,
  input: {
    orgId: string;
    actorId: string;
    customerId: string;
    soNumber: string;
    lines: SalesOrderLineInput[];
  },
): Promise<string> {
  return createSalesOrder(runtime, {
    orgId: input.orgId,
    actorId: input.actorId,
    key: key('fixture-draft'),
    hash: hashPayload({ draft: input.soNumber }),
    customerId: input.customerId,
    soNumber: input.soNumber,
    lines: input.lines,
  });
}

export async function seedCancelledAfterApprovalSalesOrder(
  runtime: DbClient,
  input: {
    orgId: string;
    creatorId: string;
    approverId: string;
    customerId: string;
    soNumber: string;
    lines: SalesOrderLineInput[];
  },
): Promise<string> {
  const soId = await seedApprovedSalesOrder(runtime, input);
  await cancelSalesOrder(runtime, {
    orgId: input.orgId,
    actorId: input.creatorId,
    key: key('fixture-cancel'),
    hash: hashPayload({ cancel: input.soNumber }),
    soId,
  });
  return soId;
}
