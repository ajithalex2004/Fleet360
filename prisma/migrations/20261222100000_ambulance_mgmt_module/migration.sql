-- Ambulance Management becomes its own module ('ambulance-mgmt'), split out
-- of the Incident & Emergency Response System module ('incidents').
--
-- Nobody loses ambulance access:
--   1. every tenant with 'incidents' enabled gets an enabled 'ambulance-mgmt'
--      tenant_modules row;
--   2. the six ambulance-mgmt permissions are added to the catalogue
--      (labels as in ALL_PERMISSIONS, src/lib/permissions.ts);
--   3. every role (role_permissions and custom_role_permissions) holding an
--      'incidents' permission gets the ambulance-mgmt permission with the
--      same action and resource;
--   4. the platform_settings marker 'module_split.ambulance_mgmt' is written.
--      Until it exists, tenantModulesFor() treats 'incidents' as also
--      granting 'ambulance-mgmt' (src/lib/ambulance-split.ts), so the code is
--      safe to deploy before this runs. After it, the stored rows decide and
--      tenant admins can switch either module off on its own.
--
-- Run steps 1-3 before step 4 (as written). Idempotent: ON CONFLICT DO
-- NOTHING everywhere, so re-running is a no-op. One statement per line, so
-- the Neon SQL Editor runs it as written.

-- Rows of every tenant are read and written below.
SELECT set_config('app.tenant_id', '*', false);

-- 1. Tenant entitlements
INSERT INTO tenant_modules (id, tenant_id, module, is_enabled) SELECT gen_random_uuid()::text, tm.tenant_id, 'ambulance-mgmt', TRUE FROM tenant_modules tm WHERE tm.module = 'incidents' AND COALESCE(tm.is_enabled, TRUE) ON CONFLICT (tenant_id, module) DO NOTHING;

-- 2. Permission catalogue
INSERT INTO permissions (id, module, action, resource, label) VALUES (gen_random_uuid()::text, 'ambulance-mgmt', 'view', '*', 'View Ambulance Management'), (gen_random_uuid()::text, 'ambulance-mgmt', 'create', '*', 'Log Emergency Calls & Dispatch Ambulances'), (gen_random_uuid()::text, 'ambulance-mgmt', 'edit', '*', 'Update Emergency Calls'), (gen_random_uuid()::text, 'ambulance-mgmt', 'delete', '*', 'Delete Emergency Calls'), (gen_random_uuid()::text, 'ambulance-mgmt', 'approve', '*', 'Approve Ambulance Management Actions'), (gen_random_uuid()::text, 'ambulance-mgmt', 'export', '*', 'Export Ambulance Management Data') ON CONFLICT (module, action, resource) DO NOTHING;

-- 3. Role grants: incidents:<action>:<resource> -> ambulance-mgmt:<action>:<resource>
INSERT INTO role_permissions (id, role_id, permission_id) SELECT gen_random_uuid()::text, rp.role_id, pa.id FROM role_permissions rp JOIN permissions pi ON pi.id = rp.permission_id AND pi.module = 'incidents' JOIN permissions pa ON pa.module = 'ambulance-mgmt' AND pa.action = pi.action AND COALESCE(pa.resource, '*') = COALESCE(pi.resource, '*') ON CONFLICT (role_id, permission_id) DO NOTHING;
INSERT INTO custom_role_permissions (role_id, permission_id) SELECT crp.role_id, pa.id FROM custom_role_permissions crp JOIN permissions pi ON pi.id = crp.permission_id AND pi.module = 'incidents' JOIN permissions pa ON pa.module = 'ambulance-mgmt' AND pa.action = pi.action AND COALESCE(pa.resource, '*') = COALESCE(pi.resource, '*') ON CONFLICT (role_id, permission_id) DO NOTHING;

-- 4. Marker: entitlements copied; the grandfather rule stops.
INSERT INTO platform_settings (key, value) VALUES ('module_split.ambulance_mgmt', '2026-12-22') ON CONFLICT (key) DO NOTHING;

SELECT set_config('app.tenant_id', '', false);
