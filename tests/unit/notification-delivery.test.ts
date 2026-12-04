/**
 * Rule-based notifications are delivered across ALL supported channels
 * (EMAIL, WHATSAPP, SMS, PUSH, IN_APP), never parked as 'Pending'.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const st = vi.hoisted(() => ({
  emailsSent: [] as string[],
  whatsappsSent: [] as Array<{ to: string; body: string }>,
  smsSent: [] as Array<{ to: string; body: string }>,
  pushesSent: [] as Array<{ tenantId: string; userIds: string[]; title: string }>,
  logged: [] as Array<{ recipient: string; type: string; status: string }>,
  roleQueries: [] as Array<[string, string]>,
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    notificationLog: {
      create: async ({ data }: { data: { recipient: string; type: string; status: string } }) => {
        st.logged.push({ recipient: data.recipient, type: data.type, status: data.status });
        return data;
      },
    },
  },
}));

vi.mock('@/lib/notifications', () => ({
  sendServerEmail: async (to: string) => {
    st.emailsSent.push(to);
    return !to.startsWith('bounce');
  },
}));

vi.mock('@/lib/whatsapp', () => ({
  sendWhatsApp: async ({ to, body }: { to: string; body: string }) => {
    st.whatsappsSent.push({ to, body });
    if (to.includes('000000')) return { sent: false, reason: 'twilio_error' };
    return { sent: true, sid: 'SM_TEST' };
  },
}));

vi.mock('@/lib/sms', () => ({
  sendSms: async ({ to, body }: { to: string; body: string }) => {
    st.smsSent.push({ to, body });
    return { sent: true, sid: 'SM_SMS_TEST' };
  },
}));

vi.mock('@/lib/push/unified-dispatcher', () => ({
  sendPushToUsers: async (tenantId: string, userIds: string[], payload: { title: string }) => {
    st.pushesSent.push({ tenantId, userIds, title: payload.title });
    return { attempted: userIds.length, sent: userIds.length, failed: 0, prunedIds: [], deviceIds: userIds };
  },
}));

vi.mock('@/lib/workflow-db', () => ({
  getRoleHolders: async (tenantId: string, role: string) => {
    st.roleQueries.push([tenantId, role]);
    return role === 'TENANT_ADMIN' ? [{ email: 'ann@t.example' }, { email: 'bob@t.example' }] : [];
  },
  getRoleHoldersWithContacts: async (tenantId: string, role: string) => {
    st.roleQueries.push([tenantId, role]);
    return role === 'TENANT_ADMIN'
      ? [
          { userId: 'u-ann', email: 'ann@t.example', mobileNumber: '+971501112222', name: 'Ann' },
          { userId: 'u-bob', email: 'bob@t.example', mobileNumber: '+971503334444', name: 'Bob' },
        ]
      : [];
  },
  getMemberEmailById: async (tenantId: string, userId: string) =>
    tenantId === 'tenant-a' && userId === 'user-0000001' ? 'carol@t.example' : null,
  getMemberContactById: async (tenantId: string, userId: string) =>
    tenantId === 'tenant-a' && userId === 'user-0000001'
      ? { userId: 'user-0000001', email: 'carol@t.example', mobileNumber: '+971559998888', name: 'Carol' }
      : null,
}));

import { deliverNotification } from '@/lib/notification-delivery';

const base = { tenantId: 'tenant-a', subject: 'S', body: 'B', triggerReason: 'R' };

beforeEach(() => {
  st.emailsSent.length = 0;
  st.whatsappsSent.length = 0;
  st.smsSent.length = 0;
  st.pushesSent.length = 0;
  st.logged.length = 0;
  st.roleQueries.length = 0;
});

describe('deliverNotification', () => {
  it('emails an address directly', async () => {
    expect(await deliverNotification({ ...base, channel: 'EMAIL', recipient: 'Ops@X.example' })).toEqual(['Sent']);
    expect(st.emailsSent).toEqual(['ops@x.example']);
  });

  it('resolves a role to the users holding it in the event’s tenant', async () => {
    expect(await deliverNotification({ ...base, channel: 'Email', recipient: 'ADMIN' })).toEqual(['Sent', 'Sent']);
    expect(st.roleQueries).toEqual([['tenant-a', 'TENANT_ADMIN']]);
    expect(st.emailsSent).toEqual(['ann@t.example', 'bob@t.example']);
  });

  it('reads a CUSTOM {"email": …} recipient', async () => {
    await deliverNotification({ ...base, channel: 'EMAIL', recipient: '{"email":"c@x.example"}' });
    expect(st.emailsSent).toEqual(['c@x.example']);
  });

  it('delivers WHATSAPP to resolved role mobile numbers', async () => {
    expect(await deliverNotification({ ...base, channel: 'WHATSAPP', recipient: 'ADMIN' })).toEqual(['Sent', 'Sent']);
    expect(st.whatsappsSent.map((w) => w.to)).toEqual(['+971501112222', '+971503334444']);
  });

  it('delivers SMS to resolved role mobile numbers', async () => {
    expect(await deliverNotification({ ...base, channel: 'SMS', recipient: 'ADMIN' })).toEqual(['Sent', 'Sent']);
    expect(st.smsSent.map((s) => s.to)).toEqual(['+971501112222', '+971503334444']);
  });

  it('delivers PUSH to resolved tenant role user IDs', async () => {
    expect(await deliverNotification({ ...base, channel: 'PUSH', recipient: 'ADMIN' })).toEqual(['Sent']);
    expect(st.pushesSent).toEqual([{ tenantId: 'tenant-a', userIds: ['u-ann', 'u-bob'], title: 'S' }]);
  });

  it('records IN_APP as Sent', async () => {
    expect(await deliverNotification({ ...base, channel: 'IN_APP', recipient: 'ADMIN' })).toEqual(['Sent']);
    expect(st.logged).toEqual([{ recipient: 'ADMIN', type: 'IN_APP', status: 'Sent' }]);
  });

  it('records a recipient that resolves to nobody as Undeliverable, not Pending', async () => {
    expect(await deliverNotification({ ...base, channel: 'EMAIL', recipient: 'FLEET_MANAGER' })).toEqual(['Undeliverable']);
    expect(st.logged).toEqual([{ recipient: 'FLEET_MANAGER', type: 'EMAIL', status: 'Undeliverable' }]);
    expect(st.emailsSent).toEqual([]);
  });

  it('records a truly unknown channel as Unsupported, not Pending', async () => {
    expect(await deliverNotification({ ...base, channel: 'FAX', recipient: 'ADMIN' })).toEqual(['Unsupported']);
    expect(st.logged).toEqual([{ recipient: 'ADMIN', type: 'FAX', status: 'Unsupported' }]);
  });

  it('reports a failed send without throwing', async () => {
    expect(await deliverNotification({ ...base, channel: 'EMAIL', recipient: 'bounce@x.example' })).toEqual(['Failed']);
  });

  it('never writes a Pending row across any channel', async () => {
    for (const recipient of ['ops@x.example', 'ADMIN', 'FLEET_MANAGER', 'nonsense']) {
      for (const channel of ['EMAIL', 'SMS', 'WHATSAPP', 'PUSH', 'IN_APP', 'FAX']) {
        await deliverNotification({ ...base, channel, recipient });
      }
    }
    expect(st.logged.some((l) => l.status === 'Pending')).toBe(false);
  });

  it('resolves a specific-recipient user id to that member of the event’s tenant across EMAIL and PUSH', async () => {
    expect(await deliverNotification({ ...base, channel: 'EMAIL', recipient: 'user-0000001' })).toEqual(['Sent']);
    expect(await deliverNotification({ ...base, channel: 'PUSH', recipient: 'user-0000001' })).toEqual(['Sent']);
    expect(st.emailsSent).toEqual(['carol@t.example']);
    expect(st.pushesSent).toEqual([{ tenantId: 'tenant-a', userIds: ['user-0000001'], title: 'S' }]);
  });

  it('records an unknown or other-tenant user id as Undeliverable', async () => {
    expect(await deliverNotification({ ...base, tenantId: 'tenant-b', channel: 'EMAIL', recipient: 'user-0000001' })).toEqual(['Undeliverable']);
    expect(await deliverNotification({ ...base, tenantId: 'tenant-b', channel: 'PUSH', recipient: 'user-0000001' })).toEqual(['Undeliverable']);
    expect(st.emailsSent).toEqual([]);
    expect(st.pushesSent).toEqual([]);
  });
});
