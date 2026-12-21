-- Reports read permission (Slice J). Additive.

INSERT INTO public."Permission" ("code", "module", "description")
VALUES ('reports.read', 'reports', 'Read tenant-scoped operational reports and KPIs')
ON CONFLICT ("code") DO NOTHING;

-- Grant to ORG_ADMIN by default (preserve existing automatic grants pattern).
INSERT INTO public."RolePermission" ("organizationId", "roleId", "permissionCode")
SELECT r."organizationId", r."id", 'reports.read'
FROM public."Role" r
WHERE r."code" = 'ORG_ADMIN'
ON CONFLICT ("organizationId", "roleId", "permissionCode") DO NOTHING;
