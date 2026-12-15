# ADR-0001 — Toolchain Compatibility and ESM

- **Status:** Accepted for DB-0
- **Date:** 2026-12-15
- **Environment tested:** Windows, Node.js 24.14.1, pnpm 11.8.0

## Context

The repository was empty. The specification named NestJS, TypeScript, Jest, and Prisma, but no versions were installed. The npm registry currently reports:

- `typescript@latest` = 7.0.2
- `prisma@latest` = `8.0.0-rc.43` (release candidate), while `@prisma/client@latest` = 7.10.1
- `@nestjs/core@latest` = 12.7.0, whose packages are ESM-only
- `@nestjs/schematics@12.0.17` peer requirement: `typescript ^6.0.0`
- `ts-jest@29.4.15` peer requirement: `typescript >=4.3 <7`

The team agreed to test compatibility before pinning and to use the latest stable TypeScript 5.x/6.x if TypeScript 7 failed.

## Compatibility experiments

A throwaway compatibility lab using NestJS 12.7.0, Prisma 7.10.1, Jest 30.5.2, and ts-jest 29.4.15 produced these results:

| Candidate | Result |
|---|---|
| TypeScript 7.0.2, CommonJS | `nest build` failed: Nest CLI requires the TypeScript programmatic compiler API, which 7.0.2 does not expose. |
| TypeScript 7.0.2, CommonJS | Jest failed before running tests: ts-jest requires the JavaScript compiler API, which 7.0.2 does not expose. |
| TypeScript 7.0.2 | `pnpm peers check` reported unmet peers for `@nestjs/schematics` and `ts-jest`. Prisma validate/generate still succeeded. |
| TypeScript 6.0.3, CommonJS | Failed: NestJS 12 packages are ESM and Jest could not `require` them, and TS 6 rejects deprecated `baseUrl`/`node10` settings used in the first lab config. |
| TypeScript 6.0.3, ESM (`NodeNext`) | Passed: no peer issues, `nest build` exit 0, `tsc --noEmit` exit 0, Prisma validate/generate exit 0, one Nest/ts-jest test passed. |

The successful ESM lab configuration was then used to build this repository, where the full test suite and a real PostgreSQL integration test passed.

## Decision

Pin these exact versions:

| Package | Version |
|---|---|
| `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/testing` | 12.7.0 |
| `@nestjs/cli` | 12.0.15 |
| `@nestjs/schematics` | 12.0.17 |
| `typescript` | 6.0.3 |
| `jest` | 30.5.2 |
| `ts-jest` | 29.4.15 |
| `@types/jest` | 30.0.0 |
| `prisma`, `@prisma/client`, `@prisma/adapter-pg` | 7.10.1 |
| `pg` | 8.23.1 |
| `dotenv` | 18.0.10 |
| `reflect-metadata` | 0.2.2 |
| `rxjs` | 7.8.2 |
| `supertest` | 7.3.2 |
| `@types/supertest` | 7.2.1 |
| `@types/pg` | 8.23.1 |
| `@types/node` | 24.19.5 |

The API uses:

- `"type": "module"` and `module`/`moduleResolution: "nodenext"`.
- Explicit `.js` extensions on relative imports.
- Prisma's `prisma-client` generator with `moduleFormat = "esm"` and `importFileExtension = "js"`, generated into the Git-ignored `apps/api/src/generated/prisma/`.
- Prisma's `prisma.config.ts` and the `@prisma/adapter-pg` driver adapter. Prisma 7 does not use the earlier inline `datasource.url` schema style.
- Jest 30 with ts-jest's ESM support via `node --experimental-vm-modules`; no `jest` global is assumed in tests.
- `.npmrc` with `save-exact=true`, `engine-strict=true`, and `strict-peer-dependencies=true`.
- `.nvmrc` and `.node-version` pinned to `24.14.1`.

## Consequences

- `pnpm peers check` reports no issues.
- All dependency versions are exact; upgrades require a deliberate change and rerun of the verification suite.
- Node prints an `ExperimentalWarning` for Jest's VM modules flag. If Jest removes this requirement, the scripts should be simplified.
- `pnpm-workspace.yaml` must keep `allowBuilds` enabled for `prisma` and `@prisma/engines`. `@parcel/watcher` builds are denied because no current feature needs them.
- Prisma CLI's update notice advertises the 8.0 release candidate. It must not be accepted without a new compatibility evaluation.
