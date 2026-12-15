-- CreateEnum
CREATE TYPE "OrganizationStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "SiteType" AS ENUM ('FACTORY', 'DISTRIBUTION_CENTER', 'SALES_BRANCH');

-- CreateEnum
CREATE TYPE "SiteStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "DepartmentStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('INVITED', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "PlatformAdminStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "AuditActorType" AS ENUM ('USER', 'PLATFORM_ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "AuditOutcome" AS ENUM ('SUCCESS', 'FAILURE', 'DENIED');

-- CreateTable
CREATE TABLE "Organization" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "status" "OrganizationStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrganizationSettings" (
    "organizationId" UUID NOT NULL,
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'USD',
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "locale" VARCHAR(5) NOT NULL DEFAULT 'en',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrganizationSettings_pkey" PRIMARY KEY ("organizationId")
);

-- CreateTable
CREATE TABLE "Site" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "type" "SiteType" NOT NULL,
    "status" "SiteStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Site_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Department" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "parentDepartmentId" UUID,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "status" "DepartmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppUser" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "passwordHash" TEXT,
    "displayName" VARCHAR(160) NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'INVITED',
    "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMPTZ(6),
    "lastLoginAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "isSystemRole" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Permission" (
    "code" VARCHAR(100) NOT NULL,
    "module" VARCHAR(50) NOT NULL,
    "description" VARCHAR(255) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "assignedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("organizationId","userId","roleId")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "organizationId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "permissionCode" VARCHAR(100) NOT NULL,
    "grantedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("organizationId","roleId","permissionCode")
);

-- CreateTable
CREATE TABLE "PlatformAdmin" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(320) NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "displayName" VARCHAR(160) NOT NULL,
    "status" "PlatformAdminStatus" NOT NULL DEFAULT 'ACTIVE',
    "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMPTZ(6),
    "lastLoginAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformAdmin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "occurredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "organizationId" UUID,
    "actorType" "AuditActorType" NOT NULL,
    "actorUserId" UUID,
    "actorPlatformAdminId" UUID,
    "action" VARCHAR(100) NOT NULL,
    "targetType" VARCHAR(60) NOT NULL,
    "targetId" VARCHAR(100),
    "outcome" "AuditOutcome" NOT NULL DEFAULT 'SUCCESS',
    "requestId" UUID,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");

-- CreateIndex
CREATE INDEX "Site_organizationId_status_idx" ON "Site"("organizationId", "status");

-- CreateIndex
CREATE INDEX "Site_organizationId_type_idx" ON "Site"("organizationId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "Site_organizationId_id_key" ON "Site"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Site_organizationId_code_key" ON "Site"("organizationId", "code");

-- CreateIndex
CREATE INDEX "Department_organizationId_siteId_parentDepartmentId_idx" ON "Department"("organizationId", "siteId", "parentDepartmentId");

-- CreateIndex
CREATE UNIQUE INDEX "Department_organizationId_id_key" ON "Department"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Department_organizationId_siteId_id_key" ON "Department"("organizationId", "siteId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Department_organizationId_siteId_code_key" ON "Department"("organizationId", "siteId", "code");

-- CreateIndex
CREATE INDEX "AppUser_organizationId_status_idx" ON "AppUser"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AppUser_organizationId_id_key" ON "AppUser"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AppUser_organizationId_email_key" ON "AppUser"("organizationId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "Role_organizationId_id_key" ON "Role"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Role_organizationId_code_key" ON "Role"("organizationId", "code");

-- CreateIndex
CREATE INDEX "UserRole_organizationId_roleId_idx" ON "UserRole"("organizationId", "roleId");

-- CreateIndex
CREATE INDEX "RolePermission_permissionCode_idx" ON "RolePermission"("permissionCode");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformAdmin_email_key" ON "PlatformAdmin"("email");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_occurredAt_id_idx" ON "AuditLog"("organizationId", "occurredAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_targetType_targetId_occurredAt_idx" ON "AuditLog"("organizationId", "targetType", "targetId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_actorUserId_occurredAt_idx" ON "AuditLog"("actorUserId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_actorPlatformAdminId_occurredAt_idx" ON "AuditLog"("actorPlatformAdminId", "occurredAt" DESC);

-- AddForeignKey
ALTER TABLE "OrganizationSettings" ADD CONSTRAINT "OrganizationSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Site" ADD CONSTRAINT "Site_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_organizationId_siteId_fkey" FOREIGN KEY ("organizationId", "siteId") REFERENCES "Site"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_organizationId_siteId_parentDepartmentId_fkey" FOREIGN KEY ("organizationId", "siteId", "parentDepartmentId") REFERENCES "Department"("organizationId", "siteId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AppUser" ADD CONSTRAINT "AppUser_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Role" ADD CONSTRAINT "Role_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_organizationId_userId_fkey" FOREIGN KEY ("organizationId", "userId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_organizationId_roleId_fkey" FOREIGN KEY ("organizationId", "roleId") REFERENCES "Role"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_organizationId_roleId_fkey" FOREIGN KEY ("organizationId", "roleId") REFERENCES "Role"("organizationId", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionCode_fkey" FOREIGN KEY ("permissionCode") REFERENCES "Permission"("code") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_actorUserId_fkey" FOREIGN KEY ("organizationId", "actorUserId") REFERENCES "AppUser"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorPlatformAdminId_fkey" FOREIGN KEY ("actorPlatformAdminId") REFERENCES "PlatformAdmin"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ============================================================================
-- DB-1 custom SQL (reviewed; not generated by Prisma)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Functions used by CHECK constraints and triggers
-- ----------------------------------------------------------------------------

-- Audit metadata guardrail: JSON object, at most 2,048 bytes of normalized JSON
-- text, and no forbidden top-level key (matched case-insensitively). The
-- application audit service's key allow-list remains the primary control.
CREATE FUNCTION public."audit_metadata_is_valid"(metadata jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN jsonb_typeof(metadata) <> 'object' THEN false
    WHEN octet_length(metadata::text) > 2048 THEN false
    ELSE NOT EXISTS (
      SELECT 1
      FROM jsonb_object_keys(metadata) AS entry(key)
      WHERE lower(entry.key) = ANY (
        ARRAY[
          'password', 'passwordhash', 'password_hash',
          'token', 'accesstoken', 'access_token',
          'refreshtoken', 'refresh_token',
          'secret', 'authorization',
          'cookie', 'setcookie', 'set-cookie',
          'apikey', 'api_key',
          'sessionid', 'session_id'
        ]
      )
    )
  END;
$$;

-- AuditLog append-only: UPDATE/DELETE row trigger and TRUNCATE statement trigger.
CREATE FUNCTION public."prevent_audit_log_mutation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: % is not permitted', TG_OP
    USING ERRCODE = '55000', CONSTRAINT = 'audit_log_append_only';
  RETURN NULL;
END;
$$;

-- ORG_ADMIN synchronization:
-- 1) A new catalog permission is granted to every existing ORG_ADMIN role.
CREATE FUNCTION public."grant_permission_to_org_admin"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public."RolePermission" ("organizationId", "roleId", "permissionCode")
  SELECT r."organizationId", r."id", NEW."code"
  FROM public."Role" r
  WHERE r."code" = 'ORG_ADMIN'
    AND r."isSystemRole" = true
  ON CONFLICT ("organizationId", "roleId", "permissionCode") DO NOTHING;
  RETURN NEW;
END;
$$;

-- 2) A newly provisioned ORG_ADMIN role receives every existing catalog permission.
CREATE FUNCTION public."grant_all_permissions_to_org_admin"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW."code" = 'ORG_ADMIN' AND NEW."isSystemRole" = true THEN
    INSERT INTO public."RolePermission" ("organizationId", "roleId", "permissionCode")
    SELECT NEW."organizationId", NEW."id", p."code"
    FROM public."Permission" p
    ON CONFLICT ("organizationId", "roleId", "permissionCode") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

-- System roles cannot be deleted, and their code/system flag/organization are
-- immutable. Existing custom roles cannot be promoted to system roles.
CREATE FUNCTION public."protect_system_role"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."isSystemRole" THEN
      RAISE EXCEPTION 'System role % cannot be deleted', OLD."code"
        USING ERRCODE = '55000', CONSTRAINT = 'system_role_protected';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."isSystemRole" THEN
    IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
       OR NEW."code" IS DISTINCT FROM OLD."code"
       OR NEW."isSystemRole" IS DISTINCT FROM OLD."isSystemRole" THEN
      RAISE EXCEPTION 'System role % cannot change its organization, code, or system flag', OLD."code"
        USING ERRCODE = '55000', CONSTRAINT = 'system_role_protected';
    END IF;
  ELSIF NEW."isSystemRole" THEN
    RAISE EXCEPTION 'Existing role % cannot be promoted to a system role', OLD."code"
      USING ERRCODE = '55000', CONSTRAINT = 'system_role_protected';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'Role id is immutable'
      USING ERRCODE = '55000', CONSTRAINT = 'role_id_immutable';
  END IF;

  RETURN NEW;
END;
$$;

-- Grants of the ORG_ADMIN system role cannot be updated or revoked. Because
-- system roles cannot be deleted, the Role -> RolePermission cascade cannot be
-- used to remove them either.
CREATE FUNCTION public."protect_org_admin_grants"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  is_org_admin boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public."Role" r
    WHERE r."organizationId" = OLD."organizationId"
      AND r."id" = OLD."roleId"
      AND r."code" = 'ORG_ADMIN'
      AND r."isSystemRole" = true
  ) INTO is_org_admin;

  IF is_org_admin THEN
    RAISE EXCEPTION 'Permissions of the ORG_ADMIN system role cannot be modified or revoked'
      USING ERRCODE = '55000', CONSTRAINT = 'org_admin_grants_protected';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Department hierarchy cycle prevention. The per-site transaction-scoped
-- advisory lock serializes concurrent parent changes within the same site so
-- two transactions cannot each validate against the other's pre-change state.
CREATE FUNCTION public."prevent_department_cycle"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_parent uuid;
  next_parent uuid;
  visited uuid[];
BEGIN
  IF NEW."parentDepartmentId" IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'department:' || NEW."organizationId"::text || ':' || NEW."siteId"::text,
      0
    )
  );

  visited := ARRAY[NEW."id"];
  current_parent := NEW."parentDepartmentId";

  WHILE current_parent IS NOT NULL LOOP
    IF current_parent = ANY (visited) THEN
      RAISE EXCEPTION 'Department hierarchy cycle detected involving department %', current_parent
        USING ERRCODE = '23514', CONSTRAINT = 'department_hierarchy_no_cycle';
    END IF;
    visited := array_append(visited, current_parent);

    SELECT d."parentDepartmentId"
      INTO next_parent
      FROM public."Department" d
     WHERE d."organizationId" = NEW."organizationId"
       AND d."siteId" = NEW."siteId"
       AND d."id" = current_parent;

    IF NOT FOUND THEN
      -- A missing, cross-organization, or cross-site parent is rejected by the
      -- composite foreign key after this trigger returns.
      EXIT;
    END IF;

    current_parent := next_parent;
  END LOOP;

  RETURN NEW;
END;
$$;

-- Counts ACTIVE users in an organization that hold the ORG_ADMIN system role,
-- optionally excluding one user. VOLATILE so each invocation executed after an
-- advisory lock gets a fresh READ COMMITTED snapshot.
CREATE FUNCTION public."count_active_org_admins"(
  p_organization_id uuid,
  p_exclude_user_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
VOLATILE
SET search_path = pg_catalog, public
AS $$
  SELECT count(*)::integer
  FROM public."AppUser" u
  WHERE u."organizationId" = p_organization_id
    AND u."status" = 'ACTIVE'
    AND (p_exclude_user_id IS NULL OR u."id" <> p_exclude_user_id)
    AND EXISTS (
      SELECT 1
      FROM public."UserRole" ur
      JOIN public."Role" r
        ON r."organizationId" = ur."organizationId"
       AND r."id" = ur."roleId"
      WHERE ur."organizationId" = p_organization_id
        AND ur."userId" = u."id"
        AND r."code" = 'ORG_ADMIN'
        AND r."isSystemRole" = true
    );
$$;

-- The last ACTIVE ORG_ADMIN of an organization cannot be deactivated,
-- suspended, deleted, or moved to another organization.
CREATE FUNCTION public."enforce_last_org_admin_on_user"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  remaining integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" <> 'ACTIVE' THEN
      RETURN NEW;
    END IF;
    IF NEW."status" = 'ACTIVE' AND NEW."organizationId" = OLD."organizationId" THEN
      RETURN NEW;
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'ACTIVE' THEN
      RETURN OLD;
    END IF;
  ELSE
    RETURN NEW;
  END IF;

  -- Serialize ORG_ADMIN membership changes for this organization.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('org_admin:' || OLD."organizationId"::text, 0)
  );

  IF NOT EXISTS (
    SELECT 1
    FROM public."UserRole" ur
    JOIN public."Role" r
      ON r."organizationId" = ur."organizationId"
     AND r."id" = ur."roleId"
    WHERE ur."organizationId" = OLD."organizationId"
      AND ur."userId" = OLD."id"
      AND r."code" = 'ORG_ADMIN'
      AND r."isSystemRole" = true
  ) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  remaining := public."count_active_org_admins"(OLD."organizationId", OLD."id");
  IF remaining = 0 THEN
    RAISE EXCEPTION 'Cannot deactivate, suspend, delete, or move the last active ORG_ADMIN of organization %', OLD."organizationId"
      USING ERRCODE = '23514', CONSTRAINT = 'org_admin_must_remain_active';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- The ORG_ADMIN role cannot be removed (or reassigned) from the last ACTIVE
-- ORG_ADMIN user. INSERT also takes the per-organization lock so concurrent
-- admin grants and removals/deactivations are serialized.
CREATE FUNCTION public."enforce_last_org_admin_on_user_role"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  remaining integer;
  old_is_org_admin boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('org_admin:' || NEW."organizationId"::text, 0)
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW."organizationId" = OLD."organizationId"
     AND NEW."userId" = OLD."userId"
     AND NEW."roleId" = OLD."roleId" THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('org_admin:' || OLD."organizationId"::text, 0)
  );

  SELECT EXISTS (
    SELECT 1
    FROM public."Role" r
    WHERE r."organizationId" = OLD."organizationId"
      AND r."id" = OLD."roleId"
      AND r."code" = 'ORG_ADMIN'
      AND r."isSystemRole" = true
  ) INTO old_is_org_admin;

  IF NOT old_is_org_admin THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."AppUser" u
    WHERE u."organizationId" = OLD."organizationId"
      AND u."id" = OLD."userId"
      AND u."status" = 'ACTIVE'
  ) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  remaining := public."count_active_org_admins"(OLD."organizationId", OLD."userId");
  IF remaining = 0 THEN
    RAISE EXCEPTION 'Cannot remove the ORG_ADMIN role from the last active ORG_ADMIN of organization %', OLD."organizationId"
      USING ERRCODE = '23514', CONSTRAINT = 'org_admin_must_remain_active';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- CHECK constraints
-- ----------------------------------------------------------------------------

ALTER TABLE "Organization"
  ADD CONSTRAINT "Organization_slug_canonical_check"
    CHECK ("slug" ~ '^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$'),
  ADD CONSTRAINT "Organization_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "OrganizationSettings"
  ADD CONSTRAINT "OrganizationSettings_currency_code_check"
    CHECK ("currencyCode" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "OrganizationSettings_locale_check"
    CHECK ("locale" IN ('en', 'fr', 'ar')),
  ADD CONSTRAINT "OrganizationSettings_timezone_not_blank_check"
    CHECK (char_length(btrim("timezone")) > 0);

ALTER TABLE "Site"
  ADD CONSTRAINT "Site_code_canonical_check"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]*$'),
  ADD CONSTRAINT "Site_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "Department"
  ADD CONSTRAINT "Department_no_self_parent_check"
    CHECK ("parentDepartmentId" IS NULL OR "parentDepartmentId" <> "id"),
  ADD CONSTRAINT "Department_code_canonical_check"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]*$'),
  ADD CONSTRAINT "Department_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0);

ALTER TABLE "AppUser"
  ADD CONSTRAINT "AppUser_email_canonical_check"
    CHECK ("email" = lower("email") AND "email" = btrim("email")),
  ADD CONSTRAINT "AppUser_email_format_check"
    CHECK ("email" ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  ADD CONSTRAINT "AppUser_display_name_not_blank_check"
    CHECK (char_length(btrim("displayName")) > 0),
  ADD CONSTRAINT "AppUser_failed_login_attempts_check"
    CHECK ("failedLoginAttempts" >= 0),
  ADD CONSTRAINT "AppUser_password_hash_format_check"
    CHECK ("passwordHash" IS NULL OR ("passwordHash" LIKE '$argon2id$%' AND char_length("passwordHash") <= 512)),
  ADD CONSTRAINT "AppUser_invited_has_no_password_check"
    CHECK ("status" <> 'INVITED' OR "passwordHash" IS NULL),
  ADD CONSTRAINT "AppUser_active_requires_password_check"
    CHECK ("status" <> 'ACTIVE' OR "passwordHash" IS NOT NULL);

ALTER TABLE "Role"
  ADD CONSTRAINT "Role_code_canonical_check"
    CHECK ("code" ~ '^[A-Z][A-Z0-9_]*$'),
  ADD CONSTRAINT "Role_name_not_blank_check"
    CHECK (char_length(btrim("name")) > 0),
  ADD CONSTRAINT "Role_org_admin_is_system_check"
    CHECK ("code" <> 'ORG_ADMIN' OR "isSystemRole" = true);

ALTER TABLE "Permission"
  ADD CONSTRAINT "Permission_code_format_check"
    CHECK ("code" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  ADD CONSTRAINT "Permission_module_matches_code_check"
    CHECK ("module" = split_part("code", '.', 1)),
  ADD CONSTRAINT "Permission_description_not_blank_check"
    CHECK (char_length(btrim("description")) > 0);

ALTER TABLE "PlatformAdmin"
  ADD CONSTRAINT "PlatformAdmin_email_canonical_check"
    CHECK ("email" = lower("email") AND "email" = btrim("email")),
  ADD CONSTRAINT "PlatformAdmin_email_format_check"
    CHECK ("email" ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  ADD CONSTRAINT "PlatformAdmin_display_name_not_blank_check"
    CHECK (char_length(btrim("displayName")) > 0),
  ADD CONSTRAINT "PlatformAdmin_failed_login_attempts_check"
    CHECK ("failedLoginAttempts" >= 0),
  ADD CONSTRAINT "PlatformAdmin_password_hash_format_check"
    CHECK ("passwordHash" LIKE '$argon2id$%' AND char_length("passwordHash") <= 512);

ALTER TABLE "AuditLog"
  ADD CONSTRAINT "AuditLog_actor_consistency_check"
    CHECK (
      ("actorType" = 'USER'
        AND "organizationId" IS NOT NULL
        AND "actorUserId" IS NOT NULL
        AND "actorPlatformAdminId" IS NULL)
      OR ("actorType" = 'PLATFORM_ADMIN'
        AND "actorUserId" IS NULL
        AND "actorPlatformAdminId" IS NOT NULL)
      OR ("actorType" = 'SYSTEM'
        AND "actorUserId" IS NULL
        AND "actorPlatformAdminId" IS NULL)
    ),
  ADD CONSTRAINT "AuditLog_action_not_blank_check"
    CHECK (char_length(btrim("action")) > 0),
  ADD CONSTRAINT "AuditLog_target_type_not_blank_check"
    CHECK (char_length(btrim("targetType")) > 0),
  ADD CONSTRAINT "AuditLog_metadata_valid_check"
    CHECK (public."audit_metadata_is_valid"("metadata"));

-- ----------------------------------------------------------------------------
-- Triggers
-- ----------------------------------------------------------------------------

CREATE TRIGGER "AuditLog_prevent_update_delete"
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION public."prevent_audit_log_mutation"();

CREATE TRIGGER "AuditLog_prevent_truncate"
BEFORE TRUNCATE ON "AuditLog"
FOR EACH STATEMENT EXECUTE FUNCTION public."prevent_audit_log_mutation"();

CREATE TRIGGER "Permission_grant_org_admin"
AFTER INSERT ON "Permission"
FOR EACH ROW EXECUTE FUNCTION public."grant_permission_to_org_admin"();

CREATE TRIGGER "Role_grant_all_permissions_to_org_admin"
AFTER INSERT ON "Role"
FOR EACH ROW EXECUTE FUNCTION public."grant_all_permissions_to_org_admin"();

CREATE TRIGGER "Role_protect_system_role"
BEFORE UPDATE OR DELETE ON "Role"
FOR EACH ROW EXECUTE FUNCTION public."protect_system_role"();

CREATE TRIGGER "RolePermission_protect_org_admin_grants"
BEFORE UPDATE OR DELETE ON "RolePermission"
FOR EACH ROW EXECUTE FUNCTION public."protect_org_admin_grants"();

CREATE TRIGGER "Department_prevent_cycle"
BEFORE INSERT OR UPDATE OF "id", "organizationId", "siteId", "parentDepartmentId"
ON "Department"
FOR EACH ROW EXECUTE FUNCTION public."prevent_department_cycle"();

CREATE TRIGGER "AppUser_enforce_last_org_admin"
BEFORE UPDATE OR DELETE ON "AppUser"
FOR EACH ROW EXECUTE FUNCTION public."enforce_last_org_admin_on_user"();

CREATE TRIGGER "UserRole_enforce_last_org_admin"
BEFORE INSERT OR UPDATE OR DELETE ON "UserRole"
FOR EACH ROW EXECUTE FUNCTION public."enforce_last_org_admin_on_user_role"();

-- ----------------------------------------------------------------------------
-- Seeded permission catalog (DB-1 access-management permissions only)
-- ----------------------------------------------------------------------------

INSERT INTO "Permission" ("code", "module", "description")
VALUES
  ('organization.read', 'organization', 'View organization profile and settings'),
  ('organization.manage_settings', 'organization', 'Update organization settings'),
  ('sites.read', 'sites', 'View sites'),
  ('sites.manage', 'sites', 'Create, update, and delete sites'),
  ('departments.read', 'departments', 'View departments'),
  ('departments.manage', 'departments', 'Create, update, and delete departments'),
  ('users.read', 'users', 'View organization users'),
  ('users.manage', 'users', 'Create, update, and offboard organization users'),
  ('roles.read', 'roles', 'View roles and permission grants'),
  ('roles.manage', 'roles', 'Create, update, and delete custom roles and manage their grants'),
  ('audit.read', 'audit', 'View audit log entries')
ON CONFLICT ("code") DO NOTHING;

-- ----------------------------------------------------------------------------
-- Runtime role privileges
-- The role is created by `pnpm db:bootstrap-roles` before migrations run.
-- ----------------------------------------------------------------------------

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM stockflow_runtime;
GRANT USAGE ON SCHEMA public TO stockflow_runtime;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM stockflow_runtime;
REVOKE ALL ON TABLE "_prisma_migrations" FROM stockflow_runtime;

-- Global catalog: read-only for the runtime role.
GRANT SELECT ON TABLE "Permission" TO stockflow_runtime;

-- Tenant/account tables with no runtime DELETE privilege.
GRANT SELECT, INSERT, UPDATE ON TABLE
  "Organization",
  "OrganizationSettings",
  "AppUser",
  "PlatformAdmin"
TO stockflow_runtime;

-- Mutable configuration/access tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "Site",
  "Department",
  "Role"
TO stockflow_runtime;

-- Association tables: no UPDATE privilege (delete + insert to replace).
GRANT SELECT, INSERT, DELETE ON TABLE
  "UserRole",
  "RolePermission"
TO stockflow_runtime;

-- Append-only audit table: no UPDATE, DELETE, or TRUNCATE privilege.
GRANT SELECT, INSERT ON TABLE "AuditLog" TO stockflow_runtime;

GRANT EXECUTE ON FUNCTION public."audit_metadata_is_valid"(jsonb) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."count_active_org_admins"(uuid, uuid) TO stockflow_runtime;
