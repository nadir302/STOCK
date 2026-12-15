# Engineering Rule: Tenant-Scoped Writes

**Status:** Mandatory (ADR-0004). Applies to all current and future tenant-owned tables, including DB-2 Catalog and Warehouse tables.

1. **Tenant key source:** `organizationId` comes only from the authenticated context resolved by the request/auth layer. Never read `organizationId` for writes from a request body, query string, route parameter, header, cookie, or nested relation payload.
2. **Scalar composite writes:** every insert/update of a tenant-owned row sets `organizationId` and all composite key/FK columns explicitly as scalar fields (Prisma unchecked scalar input or parameterized SQL).
3. **No nested connect for tenant relations:** do not use `connect`, `connectOrCreate`, `create`, `update`, or `upsert` inside a write payload for a relation that carries or shares tenant columns. This includes `Department.parent`, `AuditLog` actor relations, and every future tenant-owned relation.
4. **Rule applies to filters as well as writes:** scope reads/updates/deletes by both `organizationId` (from auth context) and the record id; never look up a tenant-owned row by id alone.
5. **Reads may include relations:** `include`/`select` is allowed after the query is tenant-scoped.
6. **Database is the backstop:** composite FKs must reject cross-tenant scalar keys. Rely on the FK to fail closed, but keep the tenant key from auth context so the intended tenant is unambiguous.

## Safe pattern (allowed)

```ts
// organizationId and siteId are explicit scalars from authenticated context.
await prisma.department.create({
  data: {
    organizationId: auth.organizationId,
    siteId: auth.siteId,
    parentDepartmentId: input.parentDepartmentId ?? null,
    code: input.code,
    name: input.name,
  },
});

await prisma.auditLog.create({
  data: {
    organizationId: auth.organizationId,
    actorType: 'USER',
    actorUserId: auth.userId,
    action: 'access.user.updated',
    targetType: 'AppUser',
    targetId: input.userId,
    metadata: validatedMetadata,
  },
});
```

## Unsafe pattern (forbidden)

```ts
// FORBIDDEN: Prisma populates shared organizationId/siteId from the connected
// parent. A parent from another tenant silently moves the row to that tenant.
await prisma.department.create({
  data: {
    code: input.code,
    name: input.name,
    site: { connect: { organizationId_id: { organizationId: auth.organizationId, id: auth.siteId } } },
    parent: { connect: { organizationId_siteId_id: input.parentKey } },
  },
});

// FORBIDDEN: actorUser connect can overwrite organizationId with the actor's org.
await prisma.auditLog.create({
  data: {
    actorType: 'USER',
    action: 'access.user.updated',
    targetType: 'AppUser',
    organization: { connect: { id: auth.organizationId } },
    actorUser: { connect: { organizationId_id: input.actorKey } },
  },
});
```

## Proof

- `apps/api/test/db1-tenant-write-patterns.integration-spec.ts` demonstrates both unsafe nested-connect payloads (they insert under the wrong tenant) and the safe scalar payloads (correct tenant; cross-tenant scalar keys rejected with `23503` and no partial row).
- See [ADR-0004](../adr/0004-tenant-scoped-writes-scalar-composite-keys.md).
