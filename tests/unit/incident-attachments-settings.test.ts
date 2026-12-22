/**
 * tests/unit/incident-attachments-settings.test.ts
 *
 * Incident attachments and per-user Incidents settings (IMS guide 1.2 and
 * the Setting(s) menu), with the database and storage mocked:
 *  - files are checked by content and size; one bad file stores nothing;
 *    nothing is stored for an incident outside the tenant or before the
 *    migration; rows are recorded after the upload
 *  - removing marks the row deleted; reads are allowed only for a staff
 *    caller of the same tenant whose row exists and isn't removed
 *  - settings: validation, defaults before the migration, and every read and
 *    write keyed by the session's own user id
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/server', async () => await import('next/server.js'));

const db = vi.hoisted(() => ({
  tablesPresent: true,
  incidents: new Set<string>(['inc-1']),
  attachments: [] as Array<Record<string, unknown>>,
  userSettings: new Map<string, { default_page: string | null; time_zone: string | null }>(),
  notes: [] as Array<{ content: string }>,
  uploads: [] as Array<{ prefix: string; originalName: string }>,
  rlsTenants: [] as string[],
  session: { userId: 'user-1' as string | null },
}));

vi.mock('@/lib/incidents/coordinates', async () => {
  const actual = await vi.importActual<typeof import('@/lib/incidents/coordinates')>('@/lib/incidents/coordinates');
  return { ...actual, hasColumns: async () => db.tablesPresent };
});
vi.mock('@/lib/storage', async () => {
  const actual = await vi.importActual<typeof import('@/lib/storage')>('@/lib/storage');
  return {
    ...actual,
    getStorage: () => ({
      upload: async (a: { buffer: Buffer; originalName: string; mimeType: string; prefix: string }) => {
        db.uploads.push({ prefix: a.prefix, originalName: a.originalName });
        return { url: `/uploads/${a.prefix}/${db.uploads.length}-${a.originalName}`, size: a.buffer.length, mimeType: a.mimeType, key: '' };
      },
    }),
  };
});
vi.mock('@/lib/prisma', () => ({ prisma: {} }));

function makeTx(tenantId: string) {
  return {
    $queryRawUnsafe: async (sql: string, ...a: unknown[]) => {
      if (/FROM operations\.incidents WHERE/.test(sql)) return db.incidents.has(String(a[1])) && a[0] === 'tenant-a' ? [{ id: a[1] }] : [];
      if (/INSERT INTO operations\.incident_attachments/.test(sql)) {
        const row = { id: `att-${db.attachments.length + 1}`, tenant_id: a[0], incident_id: a[1], file_name: a[2], url: a[3], size_bytes: a[4], mime_type: a[5], description: a[6], uploaded_by: a[7], uploaded_at: new Date('2026-12-22T09:00:00Z'), deleted_at: null };
        db.attachments.push(row);
        return [{ id: row.id, uploaded_at: row.uploaded_at }];
      }
      if (/UPDATE operations\.incident_attachments SET deleted_at/.test(sql)) {
        const r = db.attachments.find((x) => x.tenant_id === a[0] && x.incident_id === a[1] && x.id === a[2] && !x.deleted_at);
        if (!r) return [];
        r.deleted_at = new Date();
        return [{ file_name: r.file_name }];
      }
      if (/FROM operations\.incident_attachments\s+WHERE tenant_id = \$1 AND incident_id = \$2 AND url = \$3/.test(sql)) {
        return db.attachments.filter((x) => x.tenant_id === tenantId && x.tenant_id === a[0] && x.incident_id === a[1] && x.url === a[2] && !x.deleted_at).map((x) => ({ id: x.id }));
      }
      if (/FROM operations\.incident_attachments/.test(sql)) {
        return db.attachments.filter((x) => x.tenant_id === a[0] && x.incident_id === a[1] && !x.deleted_at);
      }
      if (/FROM operations\.incident_user_settings/.test(sql)) {
        const r = db.userSettings.get(`${a[0]}|${a[1]}`);
        return r ? [r] : [];
      }
      return [];
    },
    $executeRawUnsafe: async (sql: string, ...a: unknown[]) => {
      if (/INSERT INTO incident_notes/.test(sql)) db.notes.push({ content: String(a[2]) });
      if (/INSERT INTO operations\.incident_user_settings/.test(sql)) db.userSettings.set(`${a[0]}|${a[1]}`, { default_page: a[2] as string, time_zone: a[3] as string | null });
      return 1;
    },
  };
}
vi.mock('@/lib/rls', () => ({
  withTenantRls: <T>(_p: unknown, tenantId: string, fn: (t: unknown) => Promise<T>) => { db.rlsTenants.push(tenantId); return fn(makeTx(tenantId)); },
}));
vi.mock('@/lib/tenant-context', () => ({
  requireAuthorizedTenant: () => ({ ok: true, tenantId: 'tenant-a', userId: db.session.userId, role: null }),
  stripTenantOwnershipFields: <T>(b: T) => b,
}));

import { NextRequest } from 'next/server';
import { attachmentProblem, cleanFileName } from '@/lib/incidents/attachments';
import { isValidTimeZone, pageHref, parseUserSettings, DEFAULT_USER_SETTINGS } from '@/lib/incidents/user-settings';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj');
const HTML = new TextEncoder().encode('<html><script>alert(1)</script></html>');

const post = async (incidentId: string, files: Array<[Uint8Array, string, string?]>, description?: string) => {
  const fd = new FormData();
  for (const [bytes, name, type] of files) fd.append('file', new File([bytes], name, { type: type ?? 'application/octet-stream' }));
  if (description) fd.append('description', description);
  const { POST } = await import('@/app/api/incidents/[id]/attachments/route');
  return POST(new NextRequest(`http://x/api/incidents/${incidentId}/attachments`, { method: 'POST', body: fd }), { params: Promise.resolve({ id: incidentId }) });
};

beforeEach(() => {
  db.tablesPresent = true; db.incidents = new Set(['inc-1']); db.attachments = []; db.userSettings = new Map();
  db.notes = []; db.uploads = []; db.rlsTenants = []; db.session = { userId: 'user-1' };
});

describe('attachment checks', () => {
  it('cleans file names', () => {
    expect(cleanFileName('C:\\fakepath\\scene photo.jpg')).toBe('scene photo.jpg');
    expect(cleanFileName('../../etc/passwd')).toBe('passwd');
    expect(cleanFileName('a\u0000b\nc.txt')).toBe('abc.txt');
    expect(cleanFileName('')).toBe('file');
  });

  it('accepts photos, PDFs and text by content; refuses mismatches, markup, empty and huge files', () => {
    expect(attachmentProblem('scene.png', PNG.length, PNG)).toBeNull();
    expect(attachmentProblem('report.pdf', PDF.length, PDF)).toBeNull();
    expect(attachmentProblem('scene.pdf', PNG.length, PNG)).toMatch(/match its extension/);
    expect(attachmentProblem('notes.txt', HTML.length, HTML)).toMatch(/not accepted/);
    expect(attachmentProblem('empty.png', 0, new Uint8Array())).toMatch(/empty/);
    expect(attachmentProblem('big.png', 11 * 1024 * 1024, PNG)).toMatch(/10 MB/);
  });
});

describe('POST /api/incidents/[id]/attachments', () => {
  it('stores the files under the incident and records them, with a note', async () => {
    const res = await post('inc-1', [[PNG, 'scene.png', 'image/png'], [PDF, 'police report.pdf', 'application/pdf']], 'At the scene');
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.attachments.map((a: { fileName: string }) => a.fileName)).toEqual(['scene.png', 'police report.pdf']);
    expect(db.uploads.every((u) => u.prefix === 'incidents/tenant-a/inc-1')).toBe(true);
    expect(db.attachments[0]).toMatchObject({ tenant_id: 'tenant-a', incident_id: 'inc-1', description: 'At the scene' });
    expect(db.notes[0].content).toBe('Attached scene.png, police report.pdf');
  });

  it('stores nothing when any file fails the checks', async () => {
    const res = await post('inc-1', [[PNG, 'ok.png'], [HTML, 'page.txt']]);
    expect(res.status).toBe(400);
    expect(db.uploads).toEqual([]);
    expect(db.attachments).toEqual([]);
  });

  it('stores nothing for an incident outside the tenant', async () => {
    const res = await post('inc-other', [[PNG, 'scene.png']]);
    expect(res.status).toBe(404);
    expect(db.uploads).toEqual([]);
  });

  it('refuses before the migration, without storing', async () => {
    db.tablesPresent = false;
    expect((await post('inc-1', [[PNG, 'scene.png']])).status).toBe(503);
    expect(db.uploads).toEqual([]);
  });

  it('limits the number of files', async () => {
    const res = await post('inc-1', Array.from({ length: 7 }, (_, i) => [PNG, `p${i}.png`] as [Uint8Array, string]));
    expect(res.status).toBe(400);
  });
});

describe('listing, removing and reading attachments', () => {
  it('lists, removes, and stops serving a removed file', async () => {
    await post('inc-1', [[PNG, 'scene.png', 'image/png']]);
    const url = String(db.attachments[0].url);
    const key = url.replace('/uploads/', '');
    const { authorizeFileAccess } = await import('@/lib/storage/file-access');
    const staff = { kind: 'staff' as const, tenantId: 'tenant-a', userId: 'u' };

    const { GET } = await import('@/app/api/incidents/[id]/attachments/route');
    const list = await (await GET(new NextRequest('http://x'), { params: Promise.resolve({ id: 'inc-1' }) })).json();
    expect(list.attachments).toHaveLength(1);

    expect(await authorizeFileAccess(key, staff)).toMatchObject({ allowed: true, category: 'incident-attachment', imageOnly: false });
    // Another tenant's staff, a portal user, a wrong incident in the key: refused.
    expect((await authorizeFileAccess(key, { ...staff, tenantId: 'tenant-b' })).allowed).toBe(false);
    expect((await authorizeFileAccess(key, { kind: 'customer-portal', tenantId: 'tenant-a', customerId: 'c', userId: 'u' })).allowed).toBe(false);
    expect((await authorizeFileAccess(key.replace('/inc-1/', '/inc-2/'), staff)).allowed).toBe(false);

    const { DELETE } = await import('@/app/api/incidents/[id]/attachments/[attachmentId]/route');
    const del = await DELETE(new NextRequest('http://x', { method: 'DELETE' }), { params: Promise.resolve({ id: 'inc-1', attachmentId: 'att-1' }) });
    expect(del.status).toBe(200);
    expect(db.notes.at(-1)?.content).toBe('Removed attachment scene.png');
    expect((await authorizeFileAccess(key, staff)).allowed).toBe(false);

    const again = await DELETE(new NextRequest('http://x', { method: 'DELETE' }), { params: Promise.resolve({ id: 'inc-1', attachmentId: 'att-1' }) });
    expect(again.status).toBe(404);
  });
});

describe('user settings', () => {
  it('validates the default page and time zone', () => {
    expect(isValidTimeZone('Asia/Dubai')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(parseUserSettings({ defaultPage: 'monitor', timeZone: 'Asia/Riyadh' })).toEqual({ ok: true, value: { defaultPage: 'monitor', timeZone: 'Asia/Riyadh' } });
    expect(parseUserSettings({ timeZone: '' }, { defaultPage: 'map', timeZone: 'UTC' })).toEqual({ ok: true, value: { defaultPage: 'map', timeZone: null } });
    expect(parseUserSettings({ defaultPage: 'admin' })).toMatchObject({ ok: false });
    expect(parseUserSettings({ timeZone: 'Nowhere/Land' })).toMatchObject({ ok: false });
    expect(pageHref('monitor')).toBe('/incidents/monitor');
    expect(pageHref('bogus')).toBe('/incidents');
  });

  it('reads and writes only the session user’s own row', async () => {
    const { GET, PUT } = await import('@/app/api/incidents/preferences/route');
    const put = (body: unknown) => PUT(new NextRequest('http://x/api/incidents/preferences', { method: 'PUT', body: JSON.stringify(body) }));

    expect((await (await GET(new NextRequest('http://x'))).json())).toMatchObject({ ...DEFAULT_USER_SETTINGS, editable: true });
    // A user id in the body is ignored: the row is keyed by the session.
    expect((await put({ defaultPage: 'monitor', timeZone: 'Asia/Dubai', userId: 'user-2' })).status).toBe(200);
    expect([...db.userSettings.keys()]).toEqual(['tenant-a|user-1']);
    expect((await (await GET(new NextRequest('http://x'))).json())).toMatchObject({ defaultPage: 'monitor', timeZone: 'Asia/Dubai' });

    db.session.userId = 'user-2';
    expect((await (await GET(new NextRequest('http://x'))).json())).toMatchObject({ defaultPage: 'dashboard', timeZone: null });

    expect((await put({ defaultPage: 'nope' })).status).toBe(400);
    db.session.userId = null;
    expect((await put({ defaultPage: 'map' })).status).toBe(401);
  });

  it('uses defaults and refuses saving before the migration', async () => {
    db.tablesPresent = false;
    const { GET, PUT } = await import('@/app/api/incidents/preferences/route');
    expect((await (await GET(new NextRequest('http://x'))).json())).toMatchObject({ defaultPage: 'dashboard', editable: false });
    expect((await PUT(new NextRequest('http://x', { method: 'PUT', body: '{"defaultPage":"map"}' }))).status).toBe(503);
  });
});
