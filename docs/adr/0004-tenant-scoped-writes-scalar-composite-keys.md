# ADR-0004 - Tenant-Scoped Writes Use Scalar Composite Keys and No Nested Connect

- **Status:** Accepted for DB-1 (binding for DB-2 onward)
- **Date:** 2026-12-15

## Context

DB-1 models tenant ownership with composite keys and composite foreign keys. The generated Prisma client was verified against real PostgreSQL and exposed a behavior that is unsafe for tenant-owned writes:

- Prisma nested composite `connect` populates the shared tenant scalar columns (`organizationId`, and for `Department` also `siteId`) from the connected record.
- When a write payload contains both a tenant context and a nested relation connect, the connected record's tenant columns win. The row is inserted successfully, but in the connected record's tenant.

This was reproduced with the generated Prisma 7.10.1 client and real PostgreSQL:

| Unsafe payload | Actual result |
|---|---|
| `Department` create with `site` connected to organization A's site and `parent` connected to organization B's department | Row inserted with organization B's `organizationId` and `siteId`, pointing at B's parent |
| `AuditLog` create with `organization` connected to organization A and `actorUser` connected to organization B's user | Row inserted with organization B as `organizationId` and B's user as actor |

The database composite foreign keys were not violated because Prisma made the row internally consistent using the connected relation's tenant columns. The failure is not a cross-tenant FK bypass; it is a **source-of-truth** failure. `organizationId` came from a relation connected by the write payload instead of from the authenticated context. A caller could therefore target another tenant's data without any database error, and code review could not tell from the scalar values which tenant was intended.

## Decision

1. **`organizationId` comes only from authenticated context.** For every tenant-scoped operation, the request/application layer resolves the authenticated principal once and passes its `organizationId` (and `userId` for audit actors) into the service. Values supplied in request bodies, query strings, route parameters, headers, or nested relation payloads must never become the tenant key.
2. **All writes to tenant-owned tables use explicit scalar composite keys.** Creates and updates must set tenant columns and composite key columns as scalar fields (Prisma unchecked scalar inputs or parameterized SQL), for example:
   - `Department`: `organizationId`, `siteId`, `parentDepartmentId` as explicit scalars;
   - `AuditLog`: `organizationId`, `actorType`, `actorUserId` / `actorPlatformAdminId` as explicit scalars;
   - future stock, lot, serial, warehouse, and movement tables: `organizationId` plus the related record's scalar key columns.
3. **Nested `connect`, `connectOrCreate`, `create`, `update`, and `upsert` are forbidden for tenant relations in write payloads.** This includes any tenant-owned relation that shares `organizationId` (or another tenant-scoping column) with the parent record. Composite foreign keys remain the database backstop, not the source of the tenant key.
4. **Relations remain allowed for reads.** `include`/`select` may load tenant relations after the query has been scoped by `organizationId` and the record id. Read relation loading does not choose which tenant is written.
5. **Platform and system audit events are separate trusted contexts.** `PlatformAdmin` and `SYSTEM` audit events do not take a tenant id from request input; a platform event's optional target `organizationId` is supplied by trusted platform code, not by a tenant caller.
6. **The pattern is demonstrated by a test and enforced in review.** `apps/api/test/db1-tenant-write-patterns.integration-spec.ts` executes the unsafe nested-connect patterns and the safe scalar patterns against real PostgreSQL. Any new tenant-owned model must add matching negative/safe coverage in its migration tests.

The short operational rule is in [Tenant-scoped writes engineering rule](../engineering-rules/tenant-scoped-writes.md).

## Consequences

- Tenant writes are slightly more verbose and use Prisma's scalar/unchecked input shape instead of nested relation helpers.
- Cross-tenant scalar values are rejected by the same composite foreign keys, and rejected statements leave no partial row.
- A nested connect can no longer silently move a write to another tenant because such payloads are not written. If a future Prisma release changes nested-connect behavior, the demonstration test fails and this ADR must be revisited explicitly.
- `AuditService` follows this decision: tenant actor context supplies `organizationId`, and inserts use scalar actor columns only.
- Code review must reject tenant-relation nested connects in application services even when tests pass; a database FK cannot detect a value that was overwritten before reaching PostgreSQL.

## Related documents

- [ADR-0003 - Platform Admin and Tenant Role Model](0003-role-model-platform-admin-org-admin.md)
- [Tenant-scoped writes engineering rule](../engineering-rules/tenant-scoped-writes.md)
- [DB-1 Organization and Access design](../database/db-1-organization-access.md)
