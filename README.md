# StockFlow 360

Enterprise inventory, manufacturing, and supply chain management platform.

**Current milestone: DB-0 — Foundation and database harness only.**

DB-0 establishes a tested workspace, local PostgreSQL, Prisma migration history, and a real database-backed health check. It intentionally contains **no business tables, no authentication, and no domain modules**. Business modeling starts with DB-1.

## Verified toolchain

Pinned versions are exact. This combination was compiled and tested on Node 24.14.1 before being adopted.

| Component | Version |
|---|---|
| Node.js | 24.14.1 (`.nvmrc`) |
| pnpm | 11.8.0 |
| NestJS | 12.7.0 |
| TypeScript | 6.0.3 |
| Jest / ts-jest | 30.5.2 / 29.4.15 |
| Prisma CLI / Client | 7.10.1 |
| `@prisma/adapter-pg` / `pg` | 7.10.1 / 8.23.1 |
| PostgreSQL (Docker) | `postgres:18.7-alpine` |

TypeScript 7.0.2 was tested and rejected: Nest CLI 12 and ts-jest cannot use its compiler API, and ts-jest declares `typescript <7`. See [ADR-0001](docs/adr/0001-toolchain-compatibility.md).

## Workspace layout

```text
apps/
  api/                  NestJS API, Prisma schema and migration harness
  web/                  Placeholder only; Next.js is initialized in a later phase
docs/
  adr/                  Architecture Decision Records
  database/             Database baseline documentation
  testing/              Executed test reports
compose.yaml            Local PostgreSQL 18.7
pnpm-workspace.yaml     Workspace and pnpm build-script policy
```

## Local setup

Prerequisites: Node 24.14.1, pnpm 11.8.0, and Docker with Compose v2.

```powershell
Copy-Item .env.example .env
# Edit .env and replace the placeholder password.
# Use letters and digits only, or URL-encode the password inside DATABASE_URL.
pnpm install
pnpm db:up
pnpm prisma:generate
pnpm db:migrate
```

`.env` is ignored by Git. It is the single local environment file for Docker Compose, the API, and Prisma. Existing process environment variables take precedence over `.env`, so production does not depend on a file.

Default local ports:

| Service | Port |
|---|---|
| API | 3000 |
| PostgreSQL | 5433 on the host, mapped to 5432 in the container |

Port 5433 is the default in `.env.example` to avoid clashing with a PostgreSQL server already using 5432.

## Running and verifying

```powershell
pnpm verify                      # Prisma validate, typecheck, unit, integration, build
pnpm --filter @stockflow/api start:dev
pnpm --filter @stockflow/api start:prod   # after pnpm build
```

Health check:

```http
GET http://localhost:3000/api/v1/health
```

Successful response (`200`):

```json
{
  "status": "ok",
  "database": "up",
  "checkedAt": "2026-12-15T19:09:50.659Z"
}
```

If the database query fails, the endpoint returns `503` with `status: "error"` and `database: "down"` and does not expose connection details.

## Root scripts

| Script | Purpose |
|---|---|
| `pnpm db:up` | Start PostgreSQL and wait for its health check |
| `pnpm db:down` | Stop and remove containers; keeps the named data volume |
| `pnpm db:logs` | Follow PostgreSQL logs |
| `pnpm db:ps` | Show Compose service status |
| `pnpm prisma:validate` | Validate the Prisma schema |
| `pnpm prisma:generate` | Generate the Prisma client into the ignored `apps/api/src/generated/` folder |
| `pnpm db:migrate` | Apply pending migrations with `prisma migrate deploy` |
| `pnpm db:status` | Show migration status |
| `pnpm typecheck` | Generate client and run `tsc --noEmit` |
| `pnpm test` | Run unit tests with Jest |
| `pnpm test:integration` | Run integration tests against the real local PostgreSQL |
| `pnpm build` | Build the API |
| `pnpm verify` | Run the full DB-0 verification sequence |

`db:down` does not use `-v`. The local data volume `stockflow360_postgres_data` survives a normal stop. Removing the volume deletes local database data and requires an explicit destructive command.

## ESM and Jest notes

NestJS 12 is ESM-only. The API therefore uses `"type": "module"`, `NodeNext` module resolution, and `.js` extensions in relative imports. Jest runs through `--experimental-vm-modules`; Node prints an `ExperimentalWarning` during tests, which is expected. `jest` is not a global under ESM; import it from `@jest/globals` if a test needs it.

Prisma 8 is currently published as a release candidate. Do not accept its update prompt; DB-0 is pinned and tested on Prisma 7.10.1.

## DB-0 documentation

- [ADR-0001 — Toolchain compatibility and ESM](docs/adr/0001-toolchain-compatibility.md)
- [ADR-0002 — Local PostgreSQL and migration harness](docs/adr/0002-local-postgres-and-migration-harness.md)
- [DB-0 database baseline](docs/database/db-0-baseline.md)
- [DB-0 test report](docs/testing/db-0-test-report.md)

## Current limitations

- No business domains, tables, endpoints, or authentication. The only table in PostgreSQL is Prisma's `_prisma_migrations`.
- `apps/web` is an empty workspace placeholder; Next.js is not initialized.
- No CI pipeline, deployment configuration, backup automation, or observability stack is configured yet.
- DB-0 tests prove infrastructure and rollback behavior only, not inventory invariants. Those begin in DB-1 and DB-3.
