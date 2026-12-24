-- Split Ambulance Management out of Incident & Emergency Response as a standalone module
-- --------------------------------------------------------------------------------------
-- Strictly additive & idempotent (zero DROP TABLE / DROP COLUMN / TRUNCATE).
-- Ensures zero disruption when `ambulance` is promoted to a first-class ModuleKey
-- and `LEGACY_MODULE_ALIASES.ambulance` is removed:
--   1. Copies `tenant_modules` entitlement from 'incidents' -> 'ambulance' for every existing tenant
--   2. Seeds canonical 'ambulance' permissions (view, create, edit, delete, approve, export)
--   3. Copies role grants from `incidents:<action>:*` -> `ambulance:<action>:*` in both
--      `public.role_permissions` and `public.custom_role_permissions`

-- 1. Backfill tenant_modules so every tenant with 'incidents' retains 'ambulance'
INSERT INTO public.tenant_modules (id, tenant_id, module, is_enabled)
SELECT
  gen_random_uuid()::text,
  tm.tenant_id,
  'ambulance',
  tm.is_enabled
FROM public.tenant_modules tm
WHERE tm.module = 'incidents'
ON CONFLICT (tenant_id, module) DO NOTHING;

-- 2. Seed canonical ambulance permission rows
INSERT INTO public.permissions (id, module, action, resource, label)
VALUES
  (gen_random_uuid()::text, 'ambulance', 'view',    '*', 'View Ambulance Management'),
  (gen_random_uuid()::text, 'ambulance', 'create',  '*', 'Create Ambulance Calls & Units'),
  (gen_random_uuid()::text, 'ambulance', 'edit',    '*', 'Edit Ambulance Calls & Readiness'),
  (gen_random_uuid()::text, 'ambulance', 'delete',  '*', 'Delete Ambulance Records'),
  (gen_random_uuid()::text, 'ambulance', 'approve', '*', 'Approve Ambulance Dispatches & Dispositions'),
  (gen_random_uuid()::text, 'ambulance', 'export',  '*', 'Export Ambulance & EMS Reports')
ON CONFLICT (module, action, resource) DO NOTHING;

-- 3. Copy system-role grants from incidents -> ambulance
INSERT INTO public.role_permissions (id, role_id, permission_id)
SELECT
  gen_random_uuid()::text,
  rp.role_id,
  amb_p.id
FROM public.role_permissions rp
JOIN public.permissions inc_p
  ON inc_p.id = rp.permission_id
 AND inc_p.module = 'incidents'
 AND COALESCE(inc_p.resource, '*') = '*'
JOIN public.permissions amb_p
  ON amb_p.module = 'ambulance'
 AND amb_p.action = inc_p.action
 AND COALESCE(amb_p.resource, '*') = '*'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- 4. Copy tenant custom-role grants from incidents -> ambulance
INSERT INTO public.custom_role_permissions (id, role_id, permission_id)
SELECT
  gen_random_uuid(),
  crp.role_id,
  amb_p.id
FROM public.custom_role_permissions crp
JOIN public.permissions inc_p
  ON inc_p.id = crp.permission_id
 AND inc_p.module = 'incidents'
 AND COALESCE(inc_p.resource, '*') = '*'
JOIN public.permissions amb_p
  ON amb_p.module = 'ambulance'
 AND amb_p.action = inc_p.action
 AND COALESCE(amb_p.resource, '*') = '*'
ON CONFLICT (role_id, permission_id) DO NOTHING;
