import pg, { type Pool } from 'pg';
import {
  assignRole,
  createDepartment,
  createOrganization,
  createOwnerPool,
  createRole,
  createRuntimePool,
  createSite,
  createUser,
  expectDbError,
  getCatalogPermissionCodes,
  getRolePermissionCodes,
  runtimeConnectionString,
  shortId,
} from './helpers/db.js';

const { Client: DedicatedClient } = pg;

type RaceSide = 'A' | 'B';

interface RaceOutcome {
  side: RaceSide;
  status: 'fulfilled' | 'rejected';
  result?: unknown;
  error?: { code?: string; message?: string };
}

interface TwoTransactionRaceResult {
  pids: Record<RaceSide, number>;
  winner: RaceSide;
  blocked: RaceSide;
  outcomes: Record<RaceSide, RaceOutcome>;
}

async function connectDedicatedSession(): Promise<{
  client: InstanceType<typeof DedicatedClient>;
  pid: number;
}> {
  const client = new DedicatedClient({
    connectionString: runtimeConnectionString(),
  });
  await client.connect();
  const result = await client.query<{ pid: number }>(
    'SELECT pg_backend_pid() AS pid',
  );
  const pid = result.rows[0]?.pid;
  if (!pid) throw new Error('Dedicated connection returned no backend PID');
  return { client, pid };
}

async function waitForBlockedAdvisoryLock(
  observer: Pool,
  pid: number,
  timeoutMs = 5000,
): Promise<{ locktype: string; granted: boolean; wait_event_type: string | null }> {
  const deadline = Date.now() + timeoutMs;
  let lastState: {
    locktype: string;
    granted: boolean;
    wait_event_type: string | null;
  } | null = null;

  while (Date.now() < deadline) {
    const locks = await observer.query<{
      locktype: string;
      granted: boolean;
      wait_event_type: string | null;
      wait_event: string | null;
    }>(
      `SELECT l.locktype, l.granted, a.wait_event_type, a.wait_event
       FROM pg_locks l
       LEFT JOIN pg_stat_activity a ON a.pid = l.pid
       WHERE l.pid = $1 AND l.locktype = 'advisory' AND NOT l.granted`,
      [pid],
    );
    if (locks.rows.length > 0) {
      return {
        locktype: locks.rows[0]!.locktype,
        granted: locks.rows[0]!.granted,
        wait_event_type: locks.rows[0]!.wait_event_type,
      };
    }
    const activity = await observer.query<{
      locktype: string;
      granted: boolean;
      wait_event_type: string | null;
    }>(
      `SELECT 'none' AS locktype, false AS granted, wait_event_type
       FROM pg_stat_activity WHERE pid = $1`,
      [pid],
    );
    lastState = activity.rows[0] ?? lastState;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error(
    `Backend ${pid} was not waiting on an advisory lock within ${timeoutMs}ms; last state: ${JSON.stringify(lastState)}`,
  );
}

/**
 * Runs two uncommitted UPDATE transactions on two separate PostgreSQL
 * connections. Both statements are started before either transaction commits.
 * The test proves that one backend completes its update while the other is
 * actually waiting on an advisory lock, then commits the winner and verifies
 * the blocked transaction's outcome. This makes overlap and serialization
 * observable rather than relying on Promise scheduling alone.
 */
async function raceTwoUncommittedUpdates(
  owner: Pool,
  statementA: { sql: string; params: unknown[] },
  statementB: { sql: string; params: unknown[] },
): Promise<TwoTransactionRaceResult> {
  const sessionA = await connectDedicatedSession();
  const sessionB = await connectDedicatedSession();
  const sessions: Record<RaceSide, typeof sessionA> = {
    A: sessionA,
    B: sessionB,
  };
  let winnerCommitted = false;
  let winner: RaceSide | null = null;

  try {
    expect(sessionA.pid).not.toBe(sessionB.pid);

    await sessionA.client.query('BEGIN');
    await sessionB.client.query('BEGIN');

    const makePromise = (
      side: RaceSide,
      statement: { sql: string; params: unknown[] },
    ): Promise<RaceOutcome> =>
      sessions[side].client
        .query(statement.sql, statement.params)
        .then(
          (result): RaceOutcome => ({
            side,
            status: 'fulfilled',
            result: result.rows,
          }),
          (error: unknown): RaceOutcome => {
            const dbError = error as { code?: string; message?: string };
            return {
              side,
              status: 'rejected',
              error: { code: dbError.code, message: dbError.message },
            };
          },
        );

    // Start both transactions before either commits.
    const promiseA = makePromise('A', statementA);
    const promiseB = makePromise('B', statementB);
    const settled: Partial<Record<RaceSide, RaceOutcome>> = {};

    promiseA.then((outcome) => {
      settled.A = outcome;
    });
    promiseB.then((outcome) => {
      settled.B = outcome;
    });

    const deadline = Date.now() + 5000;
    while (!winner) {
      if (settled.A?.status === 'fulfilled') winner = 'A';
      else if (settled.B?.status === 'fulfilled') winner = 'B';
      else if (settled.A && settled.B) {
        throw new Error(
          `Expected exactly one uncommitted update to be serialized, but both settled early: ${JSON.stringify(settled)}`,
        );
      } else if (Date.now() > deadline) {
        throw new Error(
          `Neither concurrent transaction completed its update within 5000ms: ${JSON.stringify(settled)}`,
        );
      } else {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    const blocked: RaceSide = winner === 'A' ? 'B' : 'A';
    if (settled[blocked]) {
      throw new Error(
        `Expected the losing transaction to remain blocked while the winner was uncommitted, but it already settled: ${JSON.stringify(settled[blocked])}`,
      );
    }

    // Prove the other backend is genuinely waiting on an advisory lock while
    // the winner has applied its UPDATE but not yet committed.
    const blockedLock = await waitForBlockedAdvisoryLock(
      owner,
      sessions[blocked].pid,
    );
    expect(blockedLock).toMatchObject({ locktype: 'advisory', granted: false });

    await sessions[winner].client.query('COMMIT');
    winnerCommitted = true;

    const [outcomeA, outcomeB] = await Promise.all([promiseA, promiseB]);
    const outcomes: Record<RaceSide, RaceOutcome> = {
      A: outcomeA,
      B: outcomeB,
    };

    if (outcomes[blocked].status === 'rejected') {
      await sessions[blocked].client
        .query('ROLLBACK')
        .catch(() => undefined);
    }

    return {
      pids: { A: sessionA.pid, B: sessionB.pid },
      winner,
      blocked,
      outcomes,
    };
  } catch (error) {
    if (!winnerCommitted && winner) {
      await sessions[winner].client
        .query('ROLLBACK')
        .catch(() => undefined);
    }
    throw error;
  } finally {
    await sessionA.client.end().catch(() => undefined);
    await sessionB.client.end().catch(() => undefined);
  }
}

describe('DB-1 ORG_ADMIN synchronization, last-admin rule and department concurrency (integration)', () => {
  let runtime: Pool;
  let owner: Pool;

  beforeAll(() => {
    runtime = createRuntimePool();
    owner = createOwnerPool();
  });

  afterAll(async () => {
    await runtime.end();
    await owner.end();
  });

  async function createOrgWithAdminRole(): Promise<{
    org: { id: string; slug: string };
    adminRole: { id: string; code: string };
  }> {
    const org = await createOrganization(runtime);
    const adminRole = await createRole(runtime, org.id, {
      code: 'ORG_ADMIN',
      isSystemRole: true,
    });
    return { org, adminRole };
  }

  async function createActiveAdmin(
    organizationId: string,
    adminRoleId: string,
  ): Promise<{ id: string; email: string }> {
    const user = await createUser(runtime, { organizationId });
    await assignRole(runtime, organizationId, user.id, adminRoleId);
    return user;
  }

  async function countMissingOrgAdminGrants(db: Pool): Promise<number> {
    const result = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM "Role" r
       CROSS JOIN "Permission" p
       WHERE r."code" = 'ORG_ADMIN'
         AND r."isSystemRole" = true
         AND NOT EXISTS (
           SELECT 1
           FROM "RolePermission" rp
           WHERE rp."organizationId" = r."organizationId"
             AND rp."roleId" = r."id"
             AND rp."permissionCode" = p."code"
         )`,
    );
    return Number(result.rows[0]?.count ?? '-1');
  }

  describe('ORG_ADMIN system role synchronization and protection', () => {
    it('grants every catalog permission to a newly provisioned ORG_ADMIN role and keeps every ORG_ADMIN complete', async () => {
      const catalog = await getCatalogPermissionCodes(runtime);
      const { org, adminRole } = await createOrgWithAdminRole();

      const grants = await getRolePermissionCodes(runtime, org.id, adminRole.id);
      expect(grants).toEqual(catalog);

      const missing = await countMissingOrgAdminGrants(runtime);
      expect(missing).toBe(0);

      const role = await runtime.query<{ isSystemRole: boolean }>(
        'SELECT "isSystemRole" FROM "Role" WHERE "id" = $1',
        [adminRole.id],
      );
      expect(role.rows[0]?.isSystemRole).toBe(true);
    });

    it('grants newly inserted catalog permissions to every existing ORG_ADMIN role', async () => {
      const catalog = await getCatalogPermissionCodes(runtime);
      const first = await createOrgWithAdminRole();
      const second = await createOrgWithAdminRole();
      const newPermissionCode = `futuremodule.flag_${shortId().toLowerCase()}`;

      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO "Permission" ("code", "module", "description")
           VALUES ($1, 'futuremodule', 'Permission added by a future migration')`,
          [newPermissionCode],
        );

        const granted = await client.query<{
          roleId: string;
          organizationId: string;
        }>(
          `SELECT "roleId", "organizationId"
           FROM "RolePermission"
           WHERE "permissionCode" = $1`,
          [newPermissionCode],
        );
        const allOrgAdminRoles = await client.query<{
          id: string;
          organizationId: string;
        }>(
          `SELECT "id", "organizationId"
           FROM "Role"
           WHERE "code" = 'ORG_ADMIN' AND "isSystemRole" = true`,
        );
        const grantedPairs = granted.rows
          .map((row) => `${row.organizationId}:${row.roleId}`)
          .sort();
        const expectedPairs = allOrgAdminRoles.rows
          .map((row) => `${row.organizationId}:${row.id}`)
          .sort();
        expect(grantedPairs).toEqual(expectedPairs);
        expect(grantedPairs).toEqual(
          expect.arrayContaining([
            `${first.org.id}:${first.adminRole.id}`,
            `${second.org.id}:${second.adminRole.id}`,
          ]),
        );

        // Every ORG_ADMIN role, including ones provisioned in the same
        // transaction or previously, must hold the complete catalog.
        const missing = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM "Role" r
           CROSS JOIN "Permission" p
           WHERE r."code" = 'ORG_ADMIN'
             AND r."isSystemRole" = true
             AND NOT EXISTS (
               SELECT 1
               FROM "RolePermission" rp
               WHERE rp."organizationId" = r."organizationId"
                 AND rp."roleId" = r."id"
                 AND rp."permissionCode" = p."code"
             )`,
        );
        expect(missing.rows[0]?.count).toBe('0');
        expect(
          (
            await getRolePermissionCodes(
              client,
              first.org.id,
              first.adminRole.id,
            )
          ).includes(newPermissionCode),
        ).toBe(true);
        expect(
          (
            await getRolePermissionCodes(
              client,
              second.org.id,
              second.adminRole.id,
            )
          ).includes(newPermissionCode),
        ).toBe(true);

        await client.query('ROLLBACK');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }

      // The test permission was rolled back and the seeded catalog is intact.
      expect(await getCatalogPermissionCodes(runtime)).toEqual(catalog);
      const leftover = await runtime.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM "Permission" WHERE "code" = $1',
        [newPermissionCode],
      );
      expect(leftover.rows[0]?.count).toBe('0');
      expect(await countMissingOrgAdminGrants(runtime)).toBe(0);
    });

    it('protects ORG_ADMIN grants from revocation or modification', async () => {
      const { org, adminRole } = await createOrgWithAdminRole();

      await expectDbError(
        () =>
          runtime.query(
            `DELETE FROM "RolePermission"
             WHERE "organizationId" = $1 AND "roleId" = $2 AND "permissionCode" = 'audit.read'`,
            [org.id, adminRole.id],
          ),
        { code: '55000', constraint: 'org_admin_grants_protected' },
      );

      await expectDbError(
        () =>
          owner.query(
            `UPDATE "RolePermission"
             SET "grantedAt" = CURRENT_TIMESTAMP
             WHERE "organizationId" = $1 AND "roleId" = $2 AND "permissionCode" = 'audit.read'`,
            [org.id, adminRole.id],
          ),
        { code: '55000', constraint: 'org_admin_grants_protected' },
      );

      const grants = await getRolePermissionCodes(runtime, org.id, adminRole.id);
      expect(grants).toEqual(await getCatalogPermissionCodes(runtime));
    });

    it('protects system roles from deletion, code/flag/organization changes, and promotion of custom roles', async () => {
      const { org, adminRole } = await createOrgWithAdminRole();
      const otherOrg = await createOrganization(runtime);
      const customRole = await createRole(runtime, org.id);

      await expectDbError(
        () =>
          runtime.query('DELETE FROM "Role" WHERE "id" = $1', [
            adminRole.id,
          ]),
        { code: '55000', constraint: 'system_role_protected' },
      );

      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "Role" SET "code" = $1 WHERE "id" = $2',
            ['SUPER_ADMIN', adminRole.id],
          ),
        { code: '55000', constraint: 'system_role_protected' },
      );

      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "Role" SET "isSystemRole" = false WHERE "id" = $1',
            [adminRole.id],
          ),
        { code: '55000', constraint: 'system_role_protected' },
      );

      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "Role" SET "organizationId" = $1 WHERE "id" = $2',
            [otherOrg.id, adminRole.id],
          ),
        { code: '55000', constraint: 'system_role_protected' },
      );

      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "Role" SET "isSystemRole" = true WHERE "id" = $1',
            [customRole.id],
          ),
        { code: '55000', constraint: 'system_role_protected' },
      );

      const role = await runtime.query<{
        code: string;
        isSystemRole: boolean;
        organizationId: string;
      }>(
        'SELECT "code", "isSystemRole", "organizationId" FROM "Role" WHERE "id" = $1',
        [adminRole.id],
      );
      expect(role.rows[0]).toEqual({
        code: 'ORG_ADMIN',
        isSystemRole: true,
        organizationId: org.id,
      });

      const custom = await runtime.query<{
        code: string;
        isSystemRole: boolean;
      }>('SELECT "code", "isSystemRole" FROM "Role" WHERE "id" = $1', [
        customRole.id,
      ]);
      expect(custom.rows[0]).toEqual({
        code: customRole.code,
        isSystemRole: false,
      });
    });
  });

  describe('last ACTIVE ORG_ADMIN rule', () => {
    it('blocks deactivating, suspending, or removing the role from the last active ORG_ADMIN', async () => {
      const { org, adminRole } = await createOrgWithAdminRole();
      const adminA = await createActiveAdmin(org.id, adminRole.id);

      for (const status of ['SUSPENDED', 'DEACTIVATED']) {
        await expectDbError(
          () =>
            runtime.query(
              'UPDATE "AppUser" SET "status" = $1 WHERE "id" = $2',
              [status, adminA.id],
            ),
          {
            code: '23514',
            constraint: 'org_admin_must_remain_active',
            messageIncludes: 'last active ORG_ADMIN',
          },
        );
      }

      await expectDbError(
        () =>
          runtime.query(
            `DELETE FROM "UserRole"
             WHERE "organizationId" = $1 AND "userId" = $2 AND "roleId" = $3`,
            [org.id, adminA.id, adminRole.id],
          ),
        {
          code: '23514',
          constraint: 'org_admin_must_remain_active',
          messageIncludes: 'last active ORG_ADMIN',
        },
      );

      await expectDbError(
        () =>
          owner.query(
            `DELETE FROM "UserRole"
             WHERE "organizationId" = $1 AND "userId" = $2 AND "roleId" = $3`,
            [org.id, adminA.id, adminRole.id],
          ),
        {
          code: '23514',
          constraint: 'org_admin_must_remain_active',
          messageIncludes: 'last active ORG_ADMIN',
        },
      );

      const stillActiveAndAssigned = await runtime.query<{
        status: string;
        role_count: string;
      }>(
        `SELECT u."status",
                (SELECT count(*)::text FROM "UserRole" ur
                 WHERE ur."organizationId" = u."organizationId"
                   AND ur."userId" = u."id" AND ur."roleId" = $1) AS role_count
         FROM "AppUser" u WHERE u."id" = $2`,
        [adminRole.id, adminA.id],
      );
      expect(stillActiveAndAssigned.rows[0]).toEqual({
        status: 'ACTIVE',
        role_count: '1',
      });

      // A non-ACTIVE ORG_ADMIN does not satisfy the invariant.
      const invitedAdmin = await createUser(runtime, {
        organizationId: org.id,
        status: 'INVITED',
      });
      await assignRole(runtime, org.id, invitedAdmin.id, adminRole.id);
      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "AppUser" SET "status" = \'DEACTIVATED\' WHERE "id" = $1',
            [adminA.id],
          ),
        {
          code: '23514',
          messageIncludes: 'last active ORG_ADMIN',
        },
      );

      // With a second ACTIVE ORG_ADMIN, deactivating the first is allowed.
      const adminB = await createActiveAdmin(org.id, adminRole.id);
      await runtime.query(
        'UPDATE "AppUser" SET "status" = \'SUSPENDED\' WHERE "id" = $1',
        [adminA.id],
      );

      // adminB is now the only ACTIVE ORG_ADMIN; invitedAdmin still does not count.
      await expectDbError(
        () =>
          runtime.query(
            'UPDATE "AppUser" SET "status" = \'DEACTIVATED\' WHERE "id" = $1',
            [adminB.id],
          ),
        {
          code: '23514',
          messageIncludes: 'last active ORG_ADMIN',
        },
      );
      await expectDbError(
        () =>
          runtime.query(
            `DELETE FROM "UserRole"
             WHERE "organizationId" = $1 AND "userId" = $2 AND "roleId" = $3`,
            [org.id, adminB.id, adminRole.id],
          ),
        {
          code: '23514',
          messageIncludes: 'last active ORG_ADMIN',
        },
      );
    });

    it('blocks reassigning the ORG_ADMIN UserRole away from the last active admin', async () => {
      const { org, adminRole } = await createOrgWithAdminRole();
      const admin = await createActiveAdmin(org.id, adminRole.id);
      const customRole = await createRole(runtime, org.id);

      await expectDbError(
        () =>
          owner.query(
            `UPDATE "UserRole"
             SET "roleId" = $1
             WHERE "organizationId" = $2 AND "userId" = $3 AND "roleId" = $4`,
            [customRole.id, org.id, admin.id, adminRole.id],
          ),
        {
          code: '23514',
          messageIncludes: 'last active ORG_ADMIN',
        },
      );

      const assignments = await runtime.query<{ roleId: string }>(
        `SELECT "roleId" FROM "UserRole"
         WHERE "organizationId" = $1 AND "userId" = $2`,
        [org.id, admin.id],
      );
      expect(assignments.rows.map((row) => row.roleId)).toEqual([
        adminRole.id,
      ]);
    });

    it('rejects deactivating two ORG_ADMIN users concurrently on two separate connections so exactly one commits', async () => {
      const { org, adminRole } = await createOrgWithAdminRole();
      const adminA = await createActiveAdmin(org.id, adminRole.id);
      const adminB = await createActiveAdmin(org.id, adminRole.id);

      const race = await raceTwoUncommittedUpdates(
        owner,
        {
          sql: 'UPDATE "AppUser" SET "status" = \'DEACTIVATED\' WHERE "id" = $1',
          params: [adminA.id],
        },
        {
          sql: 'UPDATE "AppUser" SET "status" = \'DEACTIVATED\' WHERE "id" = $1',
          params: [adminB.id],
        },
      );

      expect(race.pids.A).not.toBe(race.pids.B);
      expect(race.outcomes[race.winner]).toMatchObject({ status: 'fulfilled' });
      expect(race.outcomes[race.blocked].status).toBe('rejected');
      const reason = race.outcomes[race.blocked].error;
      expect(reason?.code).toBe('23514');
      expect(reason?.message).toContain('last active ORG_ADMIN');

      // The blocked transaction started while the winner was uncommitted and
      // only reached the trigger after the advisory lock was released. The
      // winner's committed state is what left zero remaining active admins.
      const winnerUserId = race.winner === 'A' ? adminA.id : adminB.id;
      const blockedUserId = race.winner === 'A' ? adminB.id : adminA.id;

      const state = await runtime.query<{
        winner_status: string;
        blocked_status: string;
        active_admins: string;
        active_users: string;
        deactivated_users: string;
      }>(
        `SELECT
           (SELECT "status" FROM "AppUser" WHERE "id" = $3) AS winner_status,
           (SELECT "status" FROM "AppUser" WHERE "id" = $4) AS blocked_status,
           (SELECT count(*)::text
            FROM "AppUser" u
            WHERE u."organizationId" = $1
              AND u."status" = 'ACTIVE'
              AND EXISTS (
                SELECT 1 FROM "UserRole" ur
                WHERE ur."organizationId" = u."organizationId"
                  AND ur."userId" = u."id"
                  AND ur."roleId" = $2
              )) AS active_admins,
           (SELECT count(*)::text FROM "AppUser"
            WHERE "organizationId" = $1 AND "status" = 'ACTIVE') AS active_users,
           (SELECT count(*)::text FROM "AppUser"
            WHERE "organizationId" = $1 AND "status" = 'DEACTIVATED') AS deactivated_users`,
        [org.id, adminRole.id, winnerUserId, blockedUserId],
      );
      expect(state.rows[0]).toEqual({
        winner_status: 'DEACTIVATED',
        blocked_status: 'ACTIVE',
        active_admins: '1',
        active_users: '1',
        deactivated_users: '1',
      });
    });

    it('serializes concurrent ORG_ADMIN role removals so exactly one succeeds', async () => {
      const { org, adminRole } = await createOrgWithAdminRole();
      const adminA = await createActiveAdmin(org.id, adminRole.id);
      const adminB = await createActiveAdmin(org.id, adminRole.id);

      const removeRole = async (userId: string): Promise<'committed'> => {
        const client = await runtime.connect();
        try {
          await client.query('BEGIN');
          await client.query(
            `DELETE FROM "UserRole"
             WHERE "organizationId" = $1 AND "userId" = $2 AND "roleId" = $3`,
            [org.id, userId, adminRole.id],
          );
          await client.query('COMMIT');
          return 'committed';
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw error;
        } finally {
          client.release();
        }
      };

      const results = await Promise.allSettled([
        removeRole(adminA.id),
        removeRole(adminB.id),
      ]);

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      const rejected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      const reason = rejected?.reason as { code?: string; message?: string };
      expect(reason.code).toBe('23514');
      expect(reason.message).toContain('last active ORG_ADMIN');

      const remaining = await runtime.query<{ active_admins: string }>(
        `SELECT count(*)::text AS active_admins
         FROM "AppUser" u
         WHERE u."organizationId" = $1
           AND u."status" = 'ACTIVE'
           AND EXISTS (
             SELECT 1 FROM "UserRole" ur
             WHERE ur."organizationId" = u."organizationId"
               AND ur."userId" = u."id"
               AND ur."roleId" = $2
           )`,
        [org.id, adminRole.id],
      );
      expect(remaining.rows[0]?.active_admins).toBe('1');
    });
  });

  describe('department cycle prevention under concurrency', () => {
    it('rejects two concurrent parent changes that would form a cycle on two separate connections', async () => {
      const org = await createOrganization(runtime);
      const site = await createSite(runtime, org.id);
      const departmentA = await createDepartment(runtime, {
        organizationId: org.id,
        siteId: site.id,
      });
      const departmentB = await createDepartment(runtime, {
        organizationId: org.id,
        siteId: site.id,
      });

      const race = await raceTwoUncommittedUpdates(
        owner,
        {
          sql: 'UPDATE "Department" SET "parentDepartmentId" = $1 WHERE "id" = $2',
          params: [departmentB.id, departmentA.id],
        },
        {
          sql: 'UPDATE "Department" SET "parentDepartmentId" = $1 WHERE "id" = $2',
          params: [departmentA.id, departmentB.id],
        },
      );

      expect(race.pids.A).not.toBe(race.pids.B);
      expect(race.outcomes[race.winner]).toMatchObject({ status: 'fulfilled' });
      expect(race.outcomes[race.blocked].status).toBe('rejected');
      const reason = race.outcomes[race.blocked].error;
      expect(reason?.code).toBe('23514');
      expect(reason?.message).toContain('cycle');

      const rows = await runtime.query<{
        id: string;
        parentDepartmentId: string | null;
      }>(
        `SELECT "id", "parentDepartmentId"
         FROM "Department"
         WHERE "id" = ANY($1::uuid[])`,
        [[departmentA.id, departmentB.id]],
      );
      const byId = new Map(
        rows.rows.map((row) => [row.id, row.parentDepartmentId]),
      );
      const linked = [departmentA.id, departmentB.id].filter(
        (id) => byId.get(id) !== null,
      );
      expect(linked).toHaveLength(1);
      // Only the winner's parent link remains; walk it to prove no cycle.
      const start = linked[0];
      if (!start) throw new Error('Expected one department to have a parent');
      let cursor: string | null | undefined = byId.get(start);
      const visited = new Set<string>([start]);
      while (cursor) {
        expect(visited.has(cursor)).toBe(false);
        visited.add(cursor);
        cursor = byId.get(cursor) ?? null;
      }
      expect(visited.size).toBe(2);
    });
  });
});
