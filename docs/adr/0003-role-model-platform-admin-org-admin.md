# ADR-0003 — Platform Admin and Tenant Role Model

- **Status:** Accepted for DB-1
- **Date:** 2026-12-15

## Context

DB-1 introduces organizations, users, roles, and permissions. Two different kinds of privileged identity must be kept apart:

- A platform operator who manages organizations across the platform and does not belong to any single tenant.
- An organization administrator who manages one organization and its access data.

The original DB-1 design named the platform role `SUPER_ADMIN`. During design review this was rejected: `SUPER_ADMIN` suggests a tenant role and blurs the boundary between the platform and a customer organization. It also conflicted with the tenant permission catalog, which must never contain platform-level permissions.

## Decision

### Role identities

- **Platform operators live in `PlatformAdmin`, not in `AppUser`.** A `PlatformAdmin` is a separate global identity with a globally unique canonical email and its own `ACTIVE` / `SUSPENDED` / `DEACTIVATED` status. There is no `UserRole` relationship from `PlatformAdmin` to tenant roles. Platform admin identities are not members of an organization and cannot authenticate through the tenant access path.
- **`SUPER_ADMIN` is renamed to `PlatformAdmin`** for the platform identity described above. No row, enum, or permission uses the code `SUPER_ADMIN`.
- **Each organization has a tenant top role with code `ORG_ADMIN`.** It is a system role (`isSystemRole = true`) scoped to one organization. It always holds every permission in the global tenant `Permission` catalog and cannot be deleted, renamed, demoted, moved, or have individual permissions revoked by tenant operations.
- **Other initial roles** (for example warehouse, production, purchasing, or sales roles) are **not seeded in DB-1**. They will be seeded in later phases when their module permissions exist, as organization-scoped custom roles or later system roles. Only `ORG_ADMIN` is required now because Amendment 2 needs a role guaranteed to receive every new catalog permission.
- The `Permission` table is a **global tenant permission catalog** keyed by `code`. `RolePermission` links organization-scoped roles to global permissions. Platform-level authority is expressed by being a `PlatformAdmin`; platform permissions are not rows in the tenant catalog.

### Authorization boundary at the database level

- `UserRole` references `AppUser` through the composite key `(organizationId, userId)` and `Role` through `(organizationId, roleId)`. `PlatformAdmin.id` cannot satisfy the `AppUser` foreign key, so a platform admin cannot be assigned a tenant role through the schema.
- `AuditLog` distinguishes `actorType` (`USER`, `PLATFORM_ADMIN`, `SYSTEM`) and holds separate nullable `actorUserId` and `actorPlatformAdminId` references. A table check enforces exactly the consistent actor shape for each type.

### Runtime and migration database roles

- Migrations and ownership use the `stockflow` PostgreSQL owner role through `DEV_MIGRATION_DATABASE_URL`.
- The API and integration tests connect as the separate non-owner `stockflow_runtime` login role through `DATABASE_URL` / `TEST_DATABASE_URL`. The runtime role is `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, owns no objects, cannot create in `public`, and has no privileges on `_prisma_migrations`.
- `pnpm db:bootstrap-roles` creates/updates the runtime role and grants only `CONNECT` on the application database. All schema, table, and function privileges are granted by reviewed migration SQL. This makes the privilege matrix independently testable and prevents the runtime login from altering schema, deleting retained identities, or mutating the audit log. Integration tests never invoke this bootstrap against the development database.

### Prisma composite relations and nested connects

Optional composite relations for `Department.parent` (matching organization and site) and `AuditLog.actorUser` (matching organization) are modeled as native Prisma relations. The generated client was verified with real create/connect/read operations.

Prisma's nested composite `connect` populates the shared scalar columns from the connected record. For example, connecting a `Department` parent via `organizationId_siteId_id` sets the child's `organizationId` and `siteId` from the parent, and connecting `AuditLog.actorUser` via `organizationId_id` sets the log's `organizationId` from the actor. Therefore:

- A nested connect cannot be used to construct a cross-tenant mismatch; Prisma normalizes the shared columns to the connected record and the database write stays internally consistent.
- Cross-tenant rejection is still enforced by the database composite foreign keys, and is tested using explicit scalar foreign keys (`parentDepartmentId` / `actorUserId` on unchecked creates) and raw SQL.
- Application code must still scope every query and mutation by the authenticated tenant; Prisma relation helpers are not a tenant-isolation mechanism by themselves.

**Follow-up decision (ADR-0004):** after this behavior was confirmed, tenant-owned writes are required to use explicit scalar composite keys with `organizationId` taken only from authenticated context, and nested `connect`/`create`/`update`/`connectOrCreate`/`upsert` on tenant relations is forbidden in write payloads. Relations remain allowed on reads. See [ADR-0004](0004-tenant-scoped-writes-scalar-composite-keys.md) and the [tenant-scoped writes rule](../engineering-rules/tenant-scoped-writes.md).

## Consequences

- Platform administration and tenant administration are separate identities at the database level, avoiding a special tenant user that bypasses organization scoping.
- Tenant code never grants platform authority through the tenant permission catalog.
- `ORG_ADMIN` is guaranteed complete by triggers: inserting a new `Permission` grants it to every existing `ORG_ADMIN`, and inserting an `ORG_ADMIN` role grants every catalog permission. Both paths have integration tests.
- Creating later system roles will require their own seeding and protection decisions; they are not implied by DB-1.
- Runtime database failures that depend on owner-only tables (notably `_prisma_migrations`) must use the owner connection in tests and operational tooling.
- Prisma nested-connect tenant-column behavior is documented so future code reviews do not mistake it for cross-tenant validation.
