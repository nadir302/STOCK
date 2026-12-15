# DB-1 Database Design — Organization and Access

- **Milestone:** DB-1 — Organization and Access
- **Date:** 2026-12-15
- **Database:** PostgreSQL 18.7 (Docker image `postgres:18.7-alpine`)
- **ORM:** Prisma 7.10.1 with `@prisma/adapter-pg`
- **Migration:** `20261215193950_db1_organization_access`

## Scope

DB-1 creates the tenant, organization access, and append-only audit foundation. No product, inventory, warehouse, manufacturing, purchasing, or sales tables exist yet. DB-1 adds no HTTP auth controller, JWT/session layer, or authorization guard; it provides the database invariants plus the `AccessService` policy API and the `AuditService` append helper that later phases build on.

## Entities and relationships

```text
Organization 1 ── 0..1 OrganizationSettings
Organization 1 ── * Site 1 ── * Department (self-referencing hierarchy within one site)
Organization 1 ── * AppUser * ── * Role * ── * Permission
Organization 1 ── * AuditLog 0..1 ── AppUser / PlatformAdmin
PlatformAdmin (global, separate identity; no tenant role membership)
```

| Table | Ownership / tenant key | Notes |
|---|---|---|
| `Organization` | Global root, `id` UUID | Canonical unique `slug`, `ACTIVE` / `SUSPENDED` status. Runtime has no `DELETE` privilege (retained history). |
| `OrganizationSettings` | 1:1 `organizationId`, PK and FK | Defaults `USD`, `UTC`, `en`. Cascades only when an otherwise empty organization is deleted by the owner. |
| `Site` | `organizationId` | Types `FACTORY`, `DISTRIBUTION_CENTER`, `SALES_BRANCH`; unique `(organizationId, code)`. |
| `Department` | `organizationId`, `siteId`, optional `parentDepartmentId` | Belongs to one site. Parent composite FK `(organizationId, siteId, parentDepartmentId)` → `(organizationId, siteId, id)`; arbitrary depth per site; unique `(organizationId, siteId, code)`. |
| `AppUser` | `organizationId` | Email canonical lowercase/trimmed, unique per organization. Argon2id hashes only. Statuses `INVITED`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED`. Runtime has no `DELETE` privilege. |
| `Role` | `organizationId` | Unique `(organizationId, code)`. `ORG_ADMIN` system role is protected. Custom roles are deletable only when unassigned. |
| `Permission` | Global catalog, PK `code` | Read-only to runtime. Seeded with 11 access-management permissions. |
| `UserRole` | `(organizationId, userId, roleId)` PK | Composite FKs enforce that user and role belong to the same organization. |
| `RolePermission` | `(organizationId, roleId, permissionCode)` PK | Composite FK enforces role belongs to the organization; FK to global permission is `RESTRICT`; cascades with its custom role. |
| `PlatformAdmin` | Global identity, globally unique email | Separate from `AppUser`; no tenant role link. Runtime has no `DELETE` privilege. |
| `AuditLog` | Optional `organizationId`, actor shape | Append-only. Distinct `USER` / `PLATFORM_ADMIN` / `SYSTEM` actor combinations enforced by a CHECK. Service writes use the flat metadata allow-list; the DB CHECK covers top-level keys only. |

All UUID primary keys default to `gen_random_uuid()`. Timestamps use `timestamptz(6)`; `AuditLog.occurredAt` uses `clock_timestamp()`.

## Seeded permission catalog

`organization.read`, `organization.manage_settings`, `sites.read`, `sites.manage`, `departments.read`, `departments.manage`, `users.read`, `users.manage`, `roles.read`, `roles.manage`, `audit.read`.

Platform authority is not a permission in this catalog. It is represented by a `PlatformAdmin` identity.

## Custom SQL summary

The Prisma-generated migration SQL was reviewed before applying. Custom SQL was then appended to the same reviewed migration (see `apps/api/prisma/migrations/20261215193950_db1_organization_access/migration.sql` from the `DB-1 custom SQL` marker). It contains:

1. **Functions**: `audit_metadata_is_valid(jsonb)`, `prevent_audit_log_mutation()`, `grant_permission_to_org_admin()`, `grant_all_permissions_to_org_admin()`, `protect_system_role()`, `protect_org_admin_grants()`, `prevent_department_cycle()`, `count_active_org_admins(uuid, uuid)`, `enforce_last_org_admin_on_user()`, `enforce_last_org_admin_on_user_role()`.
2. **CHECK constraints**: canonical slugs/codes/emails/names, `currencyCode ~ '^[A-Z]{3}$'`, `locale IN ('en','fr','ar')`, non-blank names/descriptions, Argon2id hash prefix, invited/active password invariants, non-negative login attempts, permission code/module agreement, `ORG_ADMIN` must be a system role, department self-parent check, audit actor consistency, and audit metadata validation (JSON object, ≤ 2048 bytes normalized text, forbidden **top-level** secret keys case-insensitive). The DB metadata check does **not** inspect nested JSON: direct SQL can store `{"user":{"password":"x"}}`. The service allow-list described below is the primary nested-content control; this limitation is explicitly tested and documented.
3. **Triggers**:
   - `AuditLog` `BEFORE UPDATE OR DELETE` row trigger and `BEFORE TRUNCATE` statement trigger raise SQLSTATE `55000` with message containing `append-only`.
   - `Permission_grant_org_admin` (`AFTER INSERT`) grants a new catalog permission to every existing `ORG_ADMIN` role.
   - `Role_grant_all_permissions_to_org_admin` (`AFTER INSERT`) grants every catalog permission to a newly created `ORG_ADMIN` role.
   - `Role_protect_system_role` blocks deleting system roles, changing their organization/code/system flag, and promoting an existing custom role to a system role (SQLSTATE `55000`).
   - `RolePermission_protect_org_admin_grants` blocks UPDATE/DELETE of `ORG_ADMIN` grants (SQLSTATE `55000`).
   - `Department_prevent_cycle` takes a per-organization/site transaction advisory lock (`hashtextextended('department:' || organizationId || ':' || siteId, 0)`) and walks ancestors; a cycle raises SQLSTATE `23514` with constraint `department_hierarchy_no_cycle` and message containing `cycle`. This serializes concurrent parent changes.
   - `AppUser_enforce_last_org_admin` and `UserRole_enforce_last_org_admin` serialize on `hashtextextended('org_admin:' || organizationId, 0)` and prevent deactivating, suspending, deleting, moving, or removing the role from the last `ACTIVE` `ORG_ADMIN` (SQLSTATE `23514`, constraint `org_admin_must_remain_active`, message containing `last active ORG_ADMIN`). Non-`ACTIVE` users do not satisfy the invariant.
4. **Seed data**: the 11 access-management permissions.
5. **Runtime grants**: see below.

## Runtime role privilege matrix

`stockflow_runtime` is a non-owner login role created by `pnpm db:bootstrap-roles`. The reviewed migration grants:

| Object | Privileges |
|---|---|
| Schema `public` | `USAGE` only (`CREATE` revoked from `PUBLIC` and runtime) |
| `Permission` | `SELECT` |
| `Organization`, `OrganizationSettings`, `AppUser`, `PlatformAdmin` | `SELECT`, `INSERT`, `UPDATE` (no `DELETE`) |
| `Site`, `Department`, `Role` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` |
| `UserRole`, `RolePermission` | `SELECT`, `INSERT`, `DELETE` (no `UPDATE`) |
| `AuditLog` | `SELECT`, `INSERT` (no `UPDATE`, `DELETE`, `TRUNCATE`) |
| `_prisma_migrations` | none (not visible in runtime `information_schema.tables`) |
| `audit_metadata_is_valid(jsonb)`, `count_active_org_admins(uuid, uuid)` | `EXECUTE` |

All other schema tables/functions remain unavailable to runtime. Append-only is enforced twice: by runtime privileges, and by owner-executed triggers even when the owner attempts UPDATE/DELETE/TRUNCATE.

## Access policy service (DB-1 scope)

`AccessService` (`apps/api/src/access/access.service.ts`) provides:

- `authenticate({ organizationSlug, email, password })`: only an `ACTIVE` user in an `ACTIVE` organization can authenticate. Organization slug is trimmed; email is trimmed and lowercased. Unknown organization/user, inactive organization/user, missing password, active lockout, and wrong password all throw the same `InvalidCredentialsError('Invalid credentials')`. Successful login updates `lastLoginAt`, resets failed attempts and lockout, and returns sorted effective permission codes.
- Failed passwords increment `failedLoginAttempts`; the fifth failure sets `lockedUntil` to 15 minutes from the database clock. A locked account rejects even the correct password until the lock expires; a later success resets counters.
- `getEffectivePermissions(organizationId, userId)`: returns distinct sorted permission codes from the user's assigned roles only when both user and organization are `ACTIVE`; otherwise returns `[]`. Malformed UUIDs return `[]`.
- Passwords use `@node-rs/argon2` 2.2.2 Argon2id with memory 19,456 KiB, time cost 2, parallelism 1, output length 32 bytes. The database accepts only hashes starting with `$argon2id$`.

## Audit service metadata allow-list

`AuditService` (`apps/api/src/audit/audit.service.ts`, `audit-metadata.ts`) appends audit rows using explicit scalar actor columns (no nested relation connects), following ADR-0004.

- Allowed metadata keys are a flat allow-list: `changedFields`, `userId`, `roleId`, `permissionCode`, `siteId`, `departmentId`, `reasonCode`.
- Values must be primitives (string, finite number, boolean, null) or arrays of strings. Nested objects and arrays of objects (for example `{"user":{"password":"x"}}`) are rejected with `InvalidAuditMetadataError` before any database call.
- The serialized service metadata is limited to 1,024 bytes, below the database's 2,048-byte check.
- Tested in `apps/api/test/db1-audit-service.integration-spec.ts`: nested/unknown/oversized metadata rejected by the service with no rows written; direct SQL insert of `{"user":{"password":"x"}}` succeeds (proving the DB check covers top-level keys only); top-level `password` is still rejected by the database; flat allow-listed metadata and `USER`/`PLATFORM_ADMIN`/`SYSTEM` scalar appends succeed.
- Because direct SQL can bypass the allow-list for nested objects, all application audit writes must go through `AuditService`; owner-only maintenance scripts must not insert untrusted metadata. Recursive DB hardening remains a deferred option in the backlog.

## Prisma composite relation notes

- `Department.parent` uses `(organizationId, siteId, parentDepartmentId) → (organizationId, siteId, id)`; `Department.site` uses `(organizationId, siteId) → (organizationId, id)`.
- `AuditLog.actorUser` uses `(organizationId, actorUserId) → (organizationId, id)`; `AuditLog.actorPlatformAdmin` uses `actorPlatformAdminId → PlatformAdmin.id`.
- Verified against the generated Prisma 7.10.1 client: nested composite `connect` writes the shared tenant scalar columns from the connected record, which can silently select another tenant from a write payload. Rejection of cross-tenant scalar values is verified with explicit scalar keys (unchecked create) and raw SQL.
- **Binding rule (ADR-0004):** all writes to tenant-owned tables use explicit scalar composite keys; `organizationId` comes only from authenticated context; nested `connect`/`create`/`update`/`connectOrCreate`/`upsert` on tenant relations is forbidden in write payloads. Relations may be used for reads after tenant-scoped filtering. See [ADR-0004](../adr/0004-tenant-scoped-writes-scalar-composite-keys.md) and [tenant-scoped writes rule](../engineering-rules/tenant-scoped-writes.md). `db1-tenant-write-patterns.integration-spec.ts` demonstrates both the unsafe nested-connect result and the safe scalar result against real PostgreSQL.

## Deletion and retention summary

- `Organization` → `Site`, `AppUser`, `Role`, `AuditLog`, and `Department` relationships are `RESTRICT`; deleting an organization with any of them fails with SQLSTATE `23001` (`restrict_violation`), while an organization with only settings cascades the settings row.
- `Site` → `Department` is `RESTRICT`. `Department.parent` is `RESTRICT` (children block parent deletion).
- `Role` → `UserRole` is `RESTRICT`; `Role` → `RolePermission` is `CASCADE` for unassigned custom roles. System roles are protected from deletion by trigger regardless.
- `Permission` → `RolePermission` is `RESTRICT`.
- Runtime has no `DELETE` on retained identity/account tables; offboarding is a status transition (`DEACTIVATED`/`SUSPENDED`).

## Deliberately not in DB-1

- No product, inventory, warehouse, stock movement, purchasing, sales, or manufacturing tables (DB-2 not started).
- No HTTP authentication endpoints, cookies, JWT/session tokens, refresh tokens, or guards.
- No password reset, invitation delivery, MFA, or rate limiting beyond account lockout counters.
- No RLS policies; tenant scoping is enforced by composite keys/FKs, service queries, and future request-layer guards.
- No platform admin API or token issuance tests; the platform admin auth flow belongs to the HTTP/auth phase.
- No data migration or demo seed data beyond the permission catalog.
- No performance/load benchmarks.

Deferred tests and their target phases are listed in [docs/backlog-deferred-tests.md](../backlog-deferred-tests.md). Every accepted DB-1 item is mapped to its test and result in the [traceability matrix](../testing/db-1-traceability-matrix.md). Migration ordering and explicit grant obligations are in [deployment notes](../deployment-notes.md).

## Related documents

- [ADR-0003 - Platform Admin and Tenant Role Model](../adr/0003-role-model-platform-admin-org-admin.md)
- [ADR-0004 - Tenant-Scoped Writes Use Scalar Composite Keys and No Nested Connect](../adr/0004-tenant-scoped-writes-scalar-composite-keys.md)
- [Engineering rule - Tenant-Scoped Writes](../engineering-rules/tenant-scoped-writes.md)
- [DB-1 test report](../testing/db-1-test-report.md)
- [DB-1 traceability matrix](../testing/db-1-traceability-matrix.md)
- [Deferred test backlog](../backlog-deferred-tests.md)
- [pg adapter deprecation warning investigation](../investigations/pg-adapter-deprecation-warning.md)
- [Deployment notes](../deployment-notes.md)
