# DB-0 Database Baseline

> **Historical baseline.** This document records the state at DB-0 completion. DB-1 (`20261215193950_db1_organization_access`) subsequently added the Organization and Access tables, custom SQL, and runtime role privileges; see [DB-1 design](db-1-organization-access.md) for the current schema. Statements below about "no business tables" and "only `_prisma_migrations`" describe the DB-0 point in time.

- **Milestone:** DB-0 — Foundation and database harness
- **Date:** 2026-12-15
- **Database:** PostgreSQL 18.7 (Docker image `postgres:18.7-alpine`)
- **ORM:** Prisma 7.10.1 with `@prisma/adapter-pg`

## Scope

DB-0 contains no business entities. There is no ERD, data dictionary for domain tables, or row-level tenant model yet because no business table exists. Those deliverables begin with DB-1 (Organization and Access).

The Prisma schema contains only the generator and PostgreSQL datasource:

- Generator `prisma-client`, ESM output, `.js` import extension, output to the ignored `apps/api/src/generated/prisma/`.
- Datasource provider `postgresql`. The connection URL comes from `prisma.config.ts` using `DATABASE_URL` from the environment or local root `.env`.

## Migration history

| Migration | Contents | Effect |
|---|---|---|
| `20261215000000_db0_baseline` | `SELECT 1;` | Records the baseline in Prisma's `_prisma_migrations` table. Creates no tables. |

After migrations, the `public` schema contains only `_prisma_migrations`, which is Prisma infrastructure. The integration suite asserts this list explicitly.

Migration policy from DB-1 onward:

1. Design and review entity ownership, cardinality, deletion behavior, and tenant keys before writing schema code.
2. Generate migration SQL in a local environment, then inspect it.
3. Add custom SQL for constraints Prisma cannot express directly (for example partial unique indexes, check constraints, or append-only triggers).
4. Apply to a fresh database in tests and verify constraints directly.
5. Never edit a migration that has been applied to a shared environment; correct it with a new migration.

## Database access and configuration

- Compose service: `postgres` from `compose.yaml`.
- Host connection: `localhost:5433` by default, from `.env`.
- Container health check: `pg_isready`.
- Volume: `stockflow360_postgres_data` mounted at `/var/lib/postgresql`.
- API connection: `PrismaService` extends the generated `PrismaClient` and supplies `PrismaPg` with `DATABASE_URL`.
- API start fails fast if PostgreSQL is unreachable because `PrismaService.onModuleInit` calls `$connect`.
- Health endpoint: `GET /api/v1/health`, executing `SELECT 1` and returning `200` when the query succeeds or a sanitized `503` when it fails.

## Proof established by DB-0

- Prisma schema validates with no models.
- Migration deployment succeeds against a fresh PostgreSQL 18.7 database.
- The NestJS API connects through the Prisma driver adapter and answers a real HTTP health request.
- A failed interactive Prisma transaction that performs DDL and DML is rolled back completely; its transient table does not remain.
- No business tables are created as a side effect.

## Deliberately not present

- No Organization, User, Role, Product, Warehouse, Inventory, or other domain tables.
- No `organizationId` tenant constraints.
- No Row-Level Security policies.
- No seed or demo data.
- No backup/restore automation or production database configuration.
- No performance or concurrency tests; those require real domain invariants.

## Next database step

DB-1 will design and implement Organization and Access with composite tenant keys and constraints, after its entities, relationships, workflows, security rules, and acceptance criteria are documented and reviewed. Supplier lot numbers are a future `ProductLot` requirement: an internal `lotNumber` plus a separate nullable `supplierLotNumber`; neither exists yet.
