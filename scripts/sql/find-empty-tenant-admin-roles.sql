-- Companies whose own TENANT_ADMIN role grants nothing. READ ONLY.
--
-- Sign-up used to create this role without permissions. A company-owned role
-- also overrides the platform TENANT_ADMIN role, so every admin of a listed
-- company is refused in all modules, including admins assigned the platform
-- role. The first sign-up session worked; later logins do not.
--
-- admins_assigned_company_role   active members holding the empty role itself
-- admins_assigned_platform_role  active members whose platform role it overrides
--
-- Run it in one go: the setting that lets it see every company lasts only for
-- this transaction, which ends in ROLLBACK.
BEGIN TRANSACTION READ ONLY;

SELECT set_config('app.tenant_id', '*', true);

SELECT t.id          AS tenant_id,
       t.name        AS company,
       t.plan,
       t.is_active,
       t.created_at,
       r.id          AS empty_role_id,
       count(ut.id) FILTER (WHERE ut.role_id::text = r.id::text) AS admins_assigned_company_role,
       count(ut.id) FILTER (WHERE pr.id IS NOT NULL)             AS admins_assigned_platform_role
  FROM public.roles r
  JOIN public.tenants t
    ON t.id::text = r.tenant_id::text
  LEFT JOIN public.user_tenants ut
    ON ut.tenant_id::text = r.tenant_id::text
   AND ut.is_active
  LEFT JOIN public.roles pr
    ON pr.id::text = ut.role_id::text
   AND pr.tenant_id IS NULL
   AND pr.code = 'TENANT_ADMIN'
 WHERE r.code = 'TENANT_ADMIN'
   AND r.tenant_id IS NOT NULL
   AND NOT EXISTS (
         SELECT 1 FROM public.role_permissions rp WHERE rp.role_id::text = r.id::text
       )
 GROUP BY t.id, t.name, t.plan, t.is_active, t.created_at, r.id
 ORDER BY t.is_active DESC, admins_assigned_company_role DESC, t.created_at;

ROLLBACK;
