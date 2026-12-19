-- P0-A: session revocation store for API auth tokens.
-- Additive only. No DB-0..DB-6 historical migrations modified.

CREATE SCHEMA IF NOT EXISTS api;

CREATE TABLE api."session_revocation" (
  "jti" uuid PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES public."AppUser"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  "org_id" uuid NOT NULL REFERENCES public."Organization"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  "revoked_at" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "expires_at" timestamptz(6) NOT NULL,
  CONSTRAINT "session_revocation_expires_after_revoke_chk"
    CHECK ("expires_at" >= "revoked_at")
);

CREATE INDEX "session_revocation_expires_at_idx" ON api."session_revocation" ("expires_at");
CREATE INDEX "session_revocation_user_id_idx" ON api."session_revocation" ("user_id");
CREATE INDEX "session_revocation_org_id_idx" ON api."session_revocation" ("org_id");

REVOKE ALL ON TABLE api."session_revocation" FROM PUBLIC;
REVOKE ALL ON TABLE api."session_revocation" FROM stockflow_runtime;
GRANT USAGE ON SCHEMA api TO stockflow_runtime;

CREATE OR REPLACE FUNCTION api."revoke_session"(
  p_jti uuid,
  p_user_id uuid,
  p_org_id uuid,
  p_expires_at timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, api, public
AS $function$
DECLARE
  v_max_ttl_seconds integer := 28800; -- must match MAX_AUTH_TOKEN_TTL_SECONDS in apps/api/src/config/env.ts
BEGIN
  IF p_jti IS NULL OR p_user_id IS NULL OR p_org_id IS NULL OR p_expires_at IS NULL THEN
    RAISE EXCEPTION 'session revocation parameters are required'
      USING ERRCODE = '23514', CONSTRAINT = 'session_revocation_params_required';
  END IF;

  IF p_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'session revocation expiry must be in the future'
      USING ERRCODE = '22023', CONSTRAINT = 'session_revocation_expiry_past';
  END IF;

  IF p_expires_at > clock_timestamp() + make_interval(secs => v_max_ttl_seconds) THEN
    RAISE EXCEPTION 'session revocation expiry exceeds maximum token TTL'
      USING ERRCODE = '22023', CONSTRAINT = 'session_revocation_expiry_too_far';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."AppUser" u
    WHERE u."id" = p_user_id
      AND u."organizationId" = p_org_id
  ) THEN
    RAISE EXCEPTION 'session revocation user/org mismatch'
      USING ERRCODE = '23503', CONSTRAINT = 'session_revocation_user_org_mismatch';
  END IF;

  INSERT INTO api."session_revocation" ("jti", "user_id", "org_id", "expires_at")
  VALUES (p_jti, p_user_id, p_org_id, p_expires_at)
  ON CONFLICT ("jti") DO NOTHING;
END;
$function$;

CREATE OR REPLACE FUNCTION api."is_session_revoked"(p_jti uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, api, public
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM api."session_revocation" sr
    WHERE sr."jti" = p_jti
  );
$function$;

CREATE OR REPLACE FUNCTION api."cleanup_expired_session_revocations"(p_before timestamptz DEFAULT clock_timestamp())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, api, public
AS $function$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM api."session_revocation"
  WHERE "expires_at" < p_before;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION api."revoke_session"(uuid, uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION api."is_session_revoked"(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION api."cleanup_expired_session_revocations"(timestamptz) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION api."revoke_session"(uuid, uuid, uuid, timestamptz) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION api."is_session_revoked"(uuid) TO stockflow_runtime;
GRANT EXECUTE ON FUNCTION api."cleanup_expired_session_revocations"(timestamptz) TO stockflow_runtime;
