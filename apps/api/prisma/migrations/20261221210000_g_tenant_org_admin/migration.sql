-- Slice G: tenant-scoped org admin (additive).
-- Users/invitations/activation/roles/permission grants/role assignment/audit reads.
-- Platform-wide org creation remains BLOCKED (no platform auth).

DO $$ BEGIN
  CREATE TYPE public."UserInvitationStatus" AS ENUM ('PENDING','ACCEPTED','REVOKED','EXPIRED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public."UserInvitation" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "displayName" VARCHAR(160) NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "status" public."UserInvitationStatus" NOT NULL DEFAULT 'PENDING',
  "invitedByUserId" UUID NOT NULL,
  "acceptedByUserId" UUID,
  "expiresAt" TIMESTAMPTZ(6) NOT NULL,
  "acceptedAt" TIMESTAMPTZ(6),
  "revokedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserInvitation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UserInvitation_org_id_uniq" UNIQUE ("organizationId","id"),
  CONSTRAINT "UserInvitation_org_fkey" FOREIGN KEY ("organizationId") REFERENCES public."Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "UserInvitation_invited_by_fkey" FOREIGN KEY ("organizationId","invitedByUserId") REFERENCES public."AppUser"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "UserInvitation_accepted_by_fkey" FOREIGN KEY ("organizationId","acceptedByUserId") REFERENCES public."AppUser"("organizationId","id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX IF NOT EXISTS "UserInvitation_tokenHash_uniq" ON public."UserInvitation"("tokenHash");
CREATE INDEX IF NOT EXISTS "UserInvitation_org_status_idx" ON public."UserInvitation"("organizationId","status");
CREATE INDEX IF NOT EXISTS "UserInvitation_org_email_idx" ON public."UserInvitation"("organizationId","email");

-- Extend idempotency ops
ALTER TABLE public."IdempotencyRecord" DROP CONSTRAINT IF EXISTS "IdempotencyRecord_operation_check";
ALTER TABLE public."IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_operation_check" CHECK ((operation = ANY (ARRAY[
  'post_movement'::text,'post_production'::text,'reverse_movement'::text,'reverse_transfer_group'::text,
  'create_reservation'::text,'consume_reservation'::text,'release_reservation'::text,'expire_reservations'::text,
  'adjustment.create'::text,'adjustment.submit'::text,'adjustment.approve'::text,'adjustment.reject'::text,'adjustment.post'::text,
  'count.create'::text,'count.add_line'::text,'count.record'::text,'count.submit'::text,'count.approve'::text,'count.post'::text,
  'discrepancy.create'::text,'discrepancy.decide'::text,'discrepancy.cancel'::text,'discrepancy.resolve'::text,
  'create_supplier'::text,'update_supplier'::text,'create_purchase_order'::text,'add_purchase_order_line'::text,
  'submit_purchase_order'::text,'approve_purchase_order'::text,'reject_purchase_order'::text,'cancel_purchase_order'::text,
  'create_goods_receipt'::text,'record_goods_receipt_line'::text,'submit_goods_receipt'::text,'post_goods_receipt'::text,'reverse_goods_receipt'::text,
  'create_customer'::text,'update_customer'::text,'create_sales_order'::text,'submit_sales_order'::text,'approve_sales_order'::text,'reject_sales_order'::text,'cancel_sales_order'::text,
  'create_sales_shipment'::text,'record_shipment_line'::text,'submit_sales_shipment'::text,'post_sales_shipment'::text,'reverse_sales_shipment'::text,
  'create_customer_return'::text,'record_customer_return_line'::text,'submit_customer_return'::text,'post_customer_return'::text,'reverse_customer_return'::text,
  'create_supplier_return'::text,'record_supplier_return_line'::text,'submit_supplier_return'::text,'post_supplier_return'::text,'reverse_supplier_return'::text,
  'create_bill_of_material'::text,'add_bill_of_material_line'::text,'activate_bill_of_material'::text,'archive_bill_of_material'::text,
  'create_production_order'::text,'record_production_component'::text,'post_production_order'::text,'reverse_production_order'::text,
  'create_unit'::text,'create_category'::text,'create_product'::text,'create_warehouse'::text,'create_location'::text,
  'update_unit'::text,'update_category'::text,'update_product'::text,'archive_product'::text,'update_warehouse'::text,'archive_warehouse'::text,'create_zone'::text,'update_zone'::text,'update_location'::text,'archive_location'::text,
  'create_transfer_order'::text,'add_transfer_order_line'::text,'approve_transfer_order'::text,'dispatch_transfer_order'::text,'receive_transfer_order'::text,'cancel_transfer_order'::text,
  'admin.invite_user'::text,'admin.revoke_invitation'::text,'admin.accept_invitation'::text,'admin.deactivate_user'::text,'admin.reactivate_user'::text,
  'admin.create_role'::text,'admin.update_role'::text,'admin.delete_role'::text,'admin.grant_permission'::text,'admin.revoke_permission'::text,'admin.assign_role'::text,'admin.remove_role'::text
])));

-- Helper: assert permission (reuses existing inventory_assert_permission? no, that's inventory-specific name; create admin one)
CREATE OR REPLACE FUNCTION public."admin_assert_permission"(p_org_id uuid, p_actor_user_id uuid, p_permission text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_ok boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM "AppUser" u
    JOIN "Organization" o ON o."id" = u."organizationId"
    JOIN "UserRole" ur ON ur."organizationId" = u."organizationId" AND ur."userId" = u."id"
    JOIN "RolePermission" rp ON rp."organizationId" = ur."organizationId" AND rp."roleId" = ur."roleId"
    WHERE u."organizationId" = p_org_id AND u."id" = p_actor_user_id AND u."status" = 'ACTIVE' AND o."status" = 'ACTIVE'
      AND rp."permissionCode" = p_permission
  ) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501', CONSTRAINT='forbidden';
  END IF;
END;
$function$;

-- Last ORG_ADMIN protection
CREATE OR REPLACE FUNCTION public."admin_assert_not_last_org_admin"(p_org_id uuid, p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_is_admin boolean; v_other_admins int;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM "UserRole" ur JOIN "Role" r ON r."organizationId"=ur."organizationId" AND r."id"=ur."roleId"
    WHERE ur."organizationId"=p_org_id AND ur."userId"=p_user_id AND r."code"='ORG_ADMIN'
  ) INTO v_is_admin;
  IF NOT v_is_admin THEN RETURN; END IF;
  SELECT COUNT(*) INTO v_other_admins
  FROM "UserRole" ur
  JOIN "Role" r ON r."organizationId"=ur."organizationId" AND r."id"=ur."roleId"
  JOIN "AppUser" u ON u."organizationId"=ur."organizationId" AND u."id"=ur."userId"
  WHERE ur."organizationId"=p_org_id AND r."code"='ORG_ADMIN' AND u."status"='ACTIVE' AND ur."userId" <> p_user_id;
  IF v_other_admins < 1 THEN
    RAISE EXCEPTION 'Cannot remove or deactivate last active ORG_ADMIN' USING ERRCODE='55000', CONSTRAINT='last_org_admin';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_invite_user"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_email text, p_display_name text, p_token_hash text, p_expires_at timestamptz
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
  INSERT INTO public."UserInvitation"("organizationId","email","displayName","tokenHash","status","invitedByUserId","expiresAt")
  VALUES (p_org_id, lower(btrim(p_email)), btrim(p_display_name), p_token_hash, 'PENDING', p_actor_user_id, p_expires_at)
  RETURNING "id" INTO v_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.user.invited', 'UserInvitation', v_id::text,
    jsonb_build_object('operation', p_operation, 'userId', NULL));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'UserInvitation', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_revoke_invitation"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_invitation_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_row public."UserInvitation"%ROWTYPE;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'users.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_row FROM public."UserInvitation" i WHERE i."organizationId"=p_org_id AND i."id"=p_invitation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invitation not found' USING ERRCODE='23514', CONSTRAINT='invitation_not_found'; END IF;
  IF v_row."status" <> 'PENDING' THEN RAISE EXCEPTION 'Invalid invitation state transition' USING ERRCODE='55000', CONSTRAINT='invitation_invalid_state'; END IF;
  UPDATE public."UserInvitation" SET "status"='REVOKED', "revokedAt"=clock_timestamp(), "updatedAt"=clock_timestamp() WHERE "organizationId"=p_org_id AND "id"=p_invitation_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.invitation.revoked', 'UserInvitation', p_invitation_id::text, jsonb_build_object('operation', p_operation));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'UserInvitation', p_invitation_id::text);
  RETURN p_invitation_id;
END;
$function$;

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
  INSERT INTO public."AppUser"("organizationId","email","passwordHash","displayName","status")
  VALUES (p_org_id, lower(v_inv."email"), p_password_hash, v_inv."displayName", 'ACTIVE')
  RETURNING "id" INTO v_user_id;
  UPDATE public."UserInvitation" SET "status"='ACCEPTED', "acceptedByUserId"=v_user_id, "acceptedAt"=clock_timestamp(), "updatedAt"=clock_timestamp()
    WHERE "id"=v_inv."id";
  PERFORM public."append_inventory_audit"(p_org_id, v_user_id, 'admin.invitation.accepted', 'UserInvitation', v_inv."id"::text, jsonb_build_object('operation', p_operation, 'userId', v_user_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'AppUser', v_user_id::text);
  RETURN v_user_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_deactivate_user"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_user_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_user public."AppUser"%ROWTYPE;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'users.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_user FROM public."AppUser" u WHERE u."organizationId"=p_org_id AND u."id"=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found' USING ERRCODE='23514', CONSTRAINT='user_not_found'; END IF;
  IF v_user."status" = 'DEACTIVATED' THEN RAISE EXCEPTION 'Invalid user state transition' USING ERRCODE='55000', CONSTRAINT='user_invalid_state'; END IF;
  PERFORM public."admin_assert_not_last_org_admin"(p_org_id, p_user_id);
  UPDATE public."AppUser" SET "status"='DEACTIVATED', "updatedAt"=clock_timestamp() WHERE "organizationId"=p_org_id AND "id"=p_user_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.user.deactivated', 'AppUser', p_user_id::text, jsonb_build_object('operation', p_operation, 'userId', p_user_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'AppUser', p_user_id::text);
  RETURN p_user_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_reactivate_user"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_user_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_user public."AppUser"%ROWTYPE;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'users.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_user FROM public."AppUser" u WHERE u."organizationId"=p_org_id AND u."id"=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found' USING ERRCODE='23514', CONSTRAINT='user_not_found'; END IF;
  IF v_user."status" = 'ACTIVE' THEN RAISE EXCEPTION 'Invalid user state transition' USING ERRCODE='55000', CONSTRAINT='user_invalid_state'; END IF;
  UPDATE public."AppUser" SET "status"='ACTIVE', "updatedAt"=clock_timestamp() WHERE "organizationId"=p_org_id AND "id"=p_user_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.user.reactivated', 'AppUser', p_user_id::text, jsonb_build_object('operation', p_operation, 'userId', p_user_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'AppUser', p_user_id::text);
  RETURN p_user_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_create_role"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_code text, p_name text, p_description text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_id uuid;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'roles.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  INSERT INTO public."Role"("organizationId","code","name","description","isSystemRole")
  VALUES (p_org_id, btrim(p_code), btrim(p_name), p_description, false)
  RETURNING "id" INTO v_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.role.created', 'Role', v_id::text, jsonb_build_object('operation', p_operation, 'roleId', v_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Role', v_id::text);
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_update_role"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_role_id uuid, p_name text, p_description text DEFAULT NULL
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
  IF v_role."isSystemRole" THEN RAISE EXCEPTION 'System role cannot be modified' USING ERRCODE='55000', CONSTRAINT='system_role_immutable'; END IF;
  UPDATE public."Role" SET "name"=btrim(p_name), "description"=p_description, "updatedAt"=clock_timestamp() WHERE "organizationId"=p_org_id AND "id"=p_role_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.role.updated', 'Role', p_role_id::text, jsonb_build_object('operation', p_operation, 'roleId', p_role_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Role', p_role_id::text);
  RETURN p_role_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_delete_role"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_role_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_role public."Role"%ROWTYPE; v_assigned int;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'roles.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_role FROM public."Role" r WHERE r."organizationId"=p_org_id AND r."id"=p_role_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE='23514', CONSTRAINT='role_not_found'; END IF;
  IF v_role."isSystemRole" THEN RAISE EXCEPTION 'System role cannot be deleted' USING ERRCODE='55000', CONSTRAINT='system_role_immutable'; END IF;
  SELECT COUNT(*) INTO v_assigned FROM public."UserRole" ur WHERE ur."organizationId"=p_org_id AND ur."roleId"=p_role_id;
  IF v_assigned > 0 THEN RAISE EXCEPTION 'Role is assigned to users' USING ERRCODE='55000', CONSTRAINT='role_in_use'; END IF;
  DELETE FROM public."RolePermission" rp WHERE rp."organizationId"=p_org_id AND rp."roleId"=p_role_id;
  DELETE FROM public."Role" r WHERE r."organizationId"=p_org_id AND r."id"=p_role_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.role.deleted', 'Role', p_role_id::text, jsonb_build_object('operation', p_operation, 'roleId', p_role_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Role', p_role_id::text);
  RETURN p_role_id;
END;
$function$;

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
  INSERT INTO public."RolePermission"("organizationId","roleId","permissionCode") VALUES (p_org_id, p_role_id, p_permission_code)
  ON CONFLICT ("organizationId","roleId","permissionCode") DO NOTHING;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.role.permission_granted', 'Role', p_role_id::text, jsonb_build_object('operation', p_operation, 'roleId', p_role_id, 'permissionCode', p_permission_code));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Role', p_role_id::text);
  RETURN p_role_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_revoke_permission"(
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
  DELETE FROM public."RolePermission" rp WHERE rp."organizationId"=p_org_id AND rp."roleId"=p_role_id AND rp."permissionCode"=p_permission_code;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.role.permission_revoked', 'Role', p_role_id::text, jsonb_build_object('operation', p_operation, 'roleId', p_role_id, 'permissionCode', p_permission_code));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'Role', p_role_id::text);
  RETURN p_role_id;
END;
$function$;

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
  INSERT INTO public."UserRole"("organizationId","userId","roleId") VALUES (p_org_id, p_user_id, p_role_id)
  ON CONFLICT ("organizationId","userId","roleId") DO NOTHING;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.user.role_assigned', 'AppUser', p_user_id::text, jsonb_build_object('operation', p_operation, 'userId', p_user_id, 'roleId', p_role_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'AppUser', p_user_id::text);
  RETURN p_user_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public."admin_remove_role"(
  p_org_id uuid, p_actor_user_id uuid, p_operation text, p_idempotency_key text, p_payload_hash text,
  p_user_id uuid, p_role_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE v_claim jsonb; v_role public."Role"%ROWTYPE;
BEGIN
  PERFORM public."admin_assert_permission"(p_org_id, p_actor_user_id, 'users.manage');
  v_claim := public."inventory_idempotency_claim"(p_org_id, p_operation, p_idempotency_key, p_payload_hash, p_actor_user_id);
  IF (v_claim->>'claimed')::boolean IS NOT TRUE THEN RETURN (v_claim->>'responseId')::uuid; END IF;
  SELECT * INTO v_role FROM public."Role" r WHERE r."organizationId"=p_org_id AND r."id"=p_role_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Role not found' USING ERRCODE='23514', CONSTRAINT='role_not_found'; END IF;
  IF v_role."code" = 'ORG_ADMIN' THEN
    PERFORM public."admin_assert_not_last_org_admin"(p_org_id, p_user_id);
  END IF;
  DELETE FROM public."UserRole" ur WHERE ur."organizationId"=p_org_id AND ur."userId"=p_user_id AND ur."roleId"=p_role_id;
  PERFORM public."append_inventory_audit"(p_org_id, p_actor_user_id, 'admin.user.role_removed', 'AppUser', p_user_id::text, jsonb_build_object('operation', p_operation, 'userId', p_user_id, 'roleId', p_role_id));
  PERFORM public."inventory_idempotency_complete"(p_org_id, p_operation, p_idempotency_key, 'AppUser', p_user_id::text);
  RETURN p_user_id;
END;
$function$;

GRANT SELECT ON TABLE public."UserInvitation" TO stockflow_runtime;

REVOKE ALL ON FUNCTION public."admin_assert_permission"(uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_assert_not_last_org_admin"(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_invite_user"(uuid,uuid,text,text,text,text,text,text,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_revoke_invitation"(uuid,uuid,text,text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_accept_invitation"(uuid,uuid,text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_deactivate_user"(uuid,uuid,text,text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_reactivate_user"(uuid,uuid,text,text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_create_role"(uuid,uuid,text,text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_update_role"(uuid,uuid,text,text,text,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_delete_role"(uuid,uuid,text,text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_grant_permission"(uuid,uuid,text,text,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_revoke_permission"(uuid,uuid,text,text,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_assign_role"(uuid,uuid,text,text,text,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public."admin_remove_role"(uuid,uuid,text,text,text,uuid,uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public."admin_assert_permission"(uuid,uuid,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_assert_not_last_org_admin"(uuid,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_invite_user"(uuid,uuid,text,text,text,text,text,text,timestamptz) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_revoke_invitation"(uuid,uuid,text,text,text,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_accept_invitation"(uuid,uuid,text,text,text,text,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_deactivate_user"(uuid,uuid,text,text,text,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_reactivate_user"(uuid,uuid,text,text,text,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_create_role"(uuid,uuid,text,text,text,text,text,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_update_role"(uuid,uuid,text,text,text,uuid,text,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_delete_role"(uuid,uuid,text,text,text,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_grant_permission"(uuid,uuid,text,text,text,uuid,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_revoke_permission"(uuid,uuid,text,text,text,uuid,text) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_assign_role"(uuid,uuid,text,text,text,uuid,uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION public."admin_remove_role"(uuid,uuid,text,text,text,uuid,uuid) TO stockflow_runtime;


