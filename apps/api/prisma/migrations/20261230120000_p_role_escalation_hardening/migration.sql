-- Harden workspace role administration against privilege escalation.
-- Enforced in database functions (authoritative), local/test migration only.
--
-- Rules:
-- 1. An actor may only assign/invite-with a role whose permissions are a
--    subset of the actor's own effective permissions.
-- 2. An actor may only grant a permission they themselves effectively hold.
-- 3. An actor cannot assign a role to themselves.
-- 4. An actor cannot grant permissions to a role they hold.
-- ORG_ADMIN keeps working because it holds the complete permission catalog, and
-- the existing last-active-ORG_ADMIN protections remain untouched.

-- Optional role carried by an invitation. Nullable to preserve existing
-- invite-without-role behaviour; role is assigned when the invitation is accepted.
ALTER TABLE public."UserInvitation" ADD COLUMN IF NOT EXISTS "roleId" UUID;

DO $$ BEGIN
  ALTER TABLE public."UserInvitation"
    ADD CONSTRAINT "UserInvitation_role_fkey"
    FOREIGN KEY ("organizationId","roleId")
    REFERENCES public."Role"("organizationId","id")
    ON DELETE SET NULL ("roleId") ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "UserInvitation_org_role_idx"
  ON public."UserInvitation"("organizationId","roleId");

-- Helper: every permission on the target role must be in the actor's effective
-- permission set (same resolution as AccessService.getEffectivePermissions).
CREATE OR REPLACE FUNCTION public."admin_assert_role_within_actor_permissions"(
  p_org_id uuid, p_actor_user_id uuid, p_role_id uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_exceeds boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public."RolePermission" rp
    WHERE rp."organizationId" = p_org_id
      AND rp."roleId" = p_role_id
      AND NOT EXISTS (
        SELECT 1
        FROM public."AppUser" u
        JOIN public."Organization" o
          ON o."id" = u."organizationId"
        JOIN public."UserRole" ur
          ON ur."organizationId" = u."organizationId"
         AND ur."userId" = u."id"
        JOIN public."Role" r
          ON r."organizationId" = ur."organizationId"
         AND r."id" = ur."roleId"
        JOIN public."RolePermission" arp
          ON arp."organizationId" = r."organizationId"
         AND arp."roleId" = r."id"
        WHERE u."organizationId" = p_org_id
          AND u."id" = p_actor_user_id
          AND u."status" = 'ACTIVE'
          AND o."status" = 'ACTIVE'
          AND arp."permissionCode" = rp."permissionCode"
      )
  ) INTO v_exceeds;
  IF v_exceeds THEN
    RAISE EXCEPTION 'Role permissions exceed actor permissions'
      USING ERRCODE='42501', CONSTRAINT='role_exceeds_actor_permissions';
  END IF;
END;
$function$;

-- Invite flow: optional p_role_id is validated against the actor's permission
-- ceiling and stored on the invitation; the old 9-arg overload is removed so it
-- cannot bypass the role ceiling.
DROP FUNCTION IF EXISTS public."admin_invite_user"(uuid,uuid,text,text,text,text,text,text,timestamptz);

CREATE OR REPLACE FUNCTION public."admin_invite_user"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_email text, p_display_name text, p_token_hash text, p_expires_at timestamptz, p_role_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_id uuid; v_existing uuid;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'users.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT u."id" INTO v_existing FROM public."AppUser" u WHERE u."organizationId"=p_org_id AND lower(u."email")=lower(btrim(p_email));
  IF FOUND THEN RAISE EXCEPTION 'User already exists' USING ERRCODE='23505', CONSTRAINT='user_email_exists'; END IF;
  IF p_role_id IS NOT NULL THEN
    PERFORM 1 FROM public."Role" r WHERE r."organizationId"=p_org_id AND r."id"=p_role_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE='23514', CONSTRAINT='role_not_found'; END IF;
    PERFORM public."admin_assert_role_within_actor_permissions"(p_org_id, p_actor_user_id, p_role_id);
  END IF;
  INSERT INTO public."UserInvitation"("organizationId","email","displayName","tokenHash","status","invitedByUserId","expiresAt","roleId")
  VALUES (p_org_id, lower(btrim(p_email)), btrim(p_display_name), p_token_hash, 'PENDING', p_actor_user_id, p_expires_at, p_role_id)
  RETURNING "id" INTO v_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.user.invited', 'UserInvitation', v_id::text,
    jsonb_build_object('operation', p_operation, 'userId', NULL, 'roleId', p_role_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'UserInvitation', v_id::text);
  RETURN v_id;
END;
$function$;

-- Accept invitation: assign the invitation role (if any) to the new user.
CREATE OR REPLACE FUNCTION public."admin_accept_invitation"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_token_hash text, p_password_hash text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_inv public."UserInvitation"%ROWTYPE; v_user_id uuid;
BEGIN
  -- Public endpoint: no authenticated actor. Locate invitation first (tenant-scoped, locked),
  -- then use invitedByUserId as idempotency actor to satisfy NOT NULL actor binding.
  SELECT * INTO v_inv FROM public."UserInvitation" i WHERE i."organizationId"=p_org_id AND i."tokenHash"=p_token_hash FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invitation not found' USING ERRCODE='23514', CONSTRAINT='invitation_not_found'; END IF;
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, v_inv."invitedByUserId");
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  IF v_inv."status" <> 'PENDING' THEN RAISE EXCEPTION 'Invalid invitation state transition' USING ERRCODE='55000', CONSTRAINT='invitation_invalid_state'; END IF;
  IF v_inv."expiresAt" < clock_timestamp() THEN
    UPDATE public."UserInvitation" SET "status"='EXPIRED', "updatedAt"=clock_timestamp() WHERE "id"=v_inv."id";
    RAISE EXCEPTION 'Invitation expired' USING ERRCODE='55000', CONSTRAINT='invitation_expired';
  END IF;
  IF v_inv."roleId" IS NOT NULL THEN
    PERFORM 1 FROM public."Role" r WHERE r."organizationId"=p_org_id AND r."id"=v_inv."roleId" FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE='23514', CONSTRAINT='role_not_found'; END IF;
  END IF;
  INSERT INTO public."AppUser"("organizationId","email","passwordHash","displayName","status")
  VALUES (p_org_id, lower(v_inv."email"), p_password_hash, v_inv."displayName", 'ACTIVE')
  RETURNING "id" INTO v_user_id;
  IF v_inv."roleId" IS NOT NULL THEN
    INSERT INTO public."UserRole"("organizationId","userId","roleId")
    VALUES (p_org_id, v_user_id, v_inv."roleId")
    ON CONFLICT ("organizationId","userId","roleId") DO NOTHING;
  END IF;
  UPDATE public."UserInvitation" SET "status"='ACCEPTED', "acceptedByUserId"=v_user_id, "acceptedAt"=clock_timestamp(), "updatedAt"=clock_timestamp()
    WHERE "id"=v_inv."id";
  PERFORM public."append_inventory_audit"(p_org_id, v_user_id, 'admin.invitation.accepted', 'UserInvitation', v_inv."id"::text, jsonb_build_object('operation', p_operation, 'userId', v_user_id, 'roleId', v_inv."roleId"));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'AppUser', v_user_id::text);
  RETURN v_user_id;
END;
$function$;

-- Grant permission: actor must hold the permission and cannot target a role
-- they hold themselves.
CREATE OR REPLACE FUNCTION public."admin_grant_permission"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_role_id uuid, p_permission_code text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_role public."Role"%ROWTYPE;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'roles.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_role FROM public."Role" r WHERE r."organizationId"=p_org_id AND r."id"=p_role_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE='23514', CONSTRAINT='role_not_found'; END IF;
  IF v_role."isSystemRole" THEN RAISE EXCEPTION 'System role permissions cannot be modified' USING ERRCODE='55000', CONSTRAINT='system_role_immutable'; END IF;
  PERFORM 1 FROM public."Permission" p WHERE p."code" = p_permission_code;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permission not found' USING ERRCODE='23514', CONSTRAINT='permission_not_found'; END IF;
  IF EXISTS (
    SELECT 1 FROM public."UserRole" ur
    WHERE ur."organizationId"=p_org_id AND ur."userId"=p_actor_user_id AND ur."roleId"=p_role_id
  ) THEN
    RAISE EXCEPTION 'Cannot grant permissions to a role held by the actor'
      USING ERRCODE='42501', CONSTRAINT='role_held_by_actor';
  END IF;
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, p_permission_code);
  INSERT INTO public."RolePermission"("organizationId","roleId","permissionCode") VALUES (p_org_id, p_role_id, p_permission_code)
  ON CONFLICT ("organizationId","roleId","permissionCode") DO NOTHING;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.role.permission_granted', 'Role', p_role_id::text, jsonb_build_object('operation', p_operation, 'roleId', p_role_id, 'permissionCode', p_permission_code));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Role', p_role_id::text);
  RETURN p_role_id;
END;
$function$;

-- Assign role: forbid self-assignment and enforce the actor permission ceiling.
CREATE OR REPLACE FUNCTION public."admin_assign_role"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_user_id uuid, p_role_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'users.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  PERFORM 1 FROM public."AppUser" u WHERE u."organizationId"=p_org_id AND u."id"=p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found' USING ERRCODE='23514', CONSTRAINT='user_not_found'; END IF;
  PERFORM 1 FROM public."Role" r WHERE r."organizationId"=p_org_id AND r."id"=p_role_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE='23514', CONSTRAINT='role_not_found'; END IF;
  IF p_user_id = p_actor_user_id THEN
    RAISE EXCEPTION 'Cannot assign a role to self'
      USING ERRCODE='42501', CONSTRAINT='self_role_assignment_forbidden';
  END IF;
  PERFORM public."admin_assert_role_within_actor_permissions"(p_org_id, p_actor_user_id, p_role_id);
  INSERT INTO public."UserRole"("organizationId","userId","roleId") VALUES (p_org_id, p_user_id, p_role_id)
  ON CONFLICT ("organizationId","userId","roleId") DO NOTHING;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.user.role_assigned', 'AppUser', p_user_id::text, jsonb_build_object('operation', p_operation, 'userId', p_user_id, 'roleId', p_role_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'AppUser', p_user_id::text);
  RETURN p_user_id;
END;
$function$;

-- Re-affirm function ACLs (new invite overload and helper default to PUBLIC
-- EXECUTE unless explicitly restricted).
REVOKE ALL ON FUNCTION public."admin_assert_role_within_actor_permissions"(uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_invite_user"(uuid,uuid,text,text,text,text,text,text,timestamptz,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_accept_invitation"(uuid,uuid,text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_grant_permission"(uuid,uuid,text,text,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_assign_role"(uuid,uuid,text,text,text,uuid,uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public."admin_assert_role_within_actor_permissions"(uuid,uuid,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_invite_user"(uuid,uuid,text,text,text,text,text,text,timestamptz,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_accept_invitation"(uuid,uuid,text,text,text,text,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_grant_permission"(uuid,uuid,text,text,text,uuid,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_assign_role"(uuid,uuid,text,text,text,uuid,uuid) TO stockflow_runtime;
