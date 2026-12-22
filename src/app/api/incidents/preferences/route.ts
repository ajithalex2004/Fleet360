export const dynamic = 'force-dynamic';

/**
 * GET /api/incidents/preferences
 * PUT /api/incidents/preferences { defaultPage?, timeZone? }
 *
 * The signed-in user's own Incidents settings: default page and time zone
 * (src/lib/incidents/user-settings.ts). Keyed by the session's user id, so
 * one user can't read or change another's. Defaults until migration
 * 20261227090000_incident_attachments_settings has run.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withTenantRls } from '@/lib/rls';
import { prisma } from '@/lib/prisma';
import { requireAuthorizedTenant, stripTenantOwnershipFields } from '@/lib/tenant-context';
import { DEFAULT_PAGES, getUserSettings, parseUserSettings, saveUserSettings } from '@/lib/incidents/user-settings';

export async function GET(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const { settings, editable } = await getUserSettings(tx, tenantId, userId);
      return NextResponse.json({ ...settings, editable, pages: DEFAULT_PAGES });
    } catch (err) {
      console.error('[incident preferences GET]', err);
      return NextResponse.json({ error: 'Failed to load your settings' }, { status: 500 });
    }
  });
}

export async function PUT(req: NextRequest) {
  const authz = requireAuthorizedTenant({ headers: req.headers, nextUrl: req.nextUrl });
  if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  const { tenantId, userId } = authz;
  if (!userId) return NextResponse.json({ error: 'Settings need a signed-in user' }, { status: 401 });
  const body = stripTenantOwnershipFields(await req.json().catch(() => ({}))) as Record<string, unknown>;

  return withTenantRls(prisma, tenantId, async (tx) => {
    try {
      const { settings, editable } = await getUserSettings(tx, tenantId, userId);
      if (!editable) {
        return NextResponse.json({ error: 'Settings need migration 20261227090000_incident_attachments_settings to be applied' }, { status: 503 });
      }
      const parsed = parseUserSettings(body, settings);
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
      await saveUserSettings(tx, tenantId, userId, parsed.value);
      return NextResponse.json({ success: true, ...parsed.value });
    } catch (err) {
      console.error('[incident preferences PUT]', err);
      return NextResponse.json({ error: 'Failed to save your settings' }, { status: 500 });
    }
  });
}
