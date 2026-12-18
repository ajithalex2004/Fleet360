'use client';

import React, { useRef, useState } from 'react';
import { Building, Plus, Trash2, Upload, UserPlus, Users } from 'lucide-react';
import {
  ONBOARDING_EDITION_BY_ID,
  parseStaffInvitesCsv,
  type OnboardingCustomerInviteRow,
  type OnboardingDepartmentRow,
  type OnboardingEditionId,
  type OnboardingSiteRow,
  type OnboardingStaffInviteRow,
} from '@/lib/onboarding/templates';

interface InviteTeamCustomersStepProps {
  editionId: OnboardingEditionId;
  companyDomain: string;
  departments: OnboardingDepartmentRow[];
  sites: OnboardingSiteRow[];
  staffInvites: OnboardingStaffInviteRow[];
  customerInvites: OnboardingCustomerInviteRow[];
  onChangeStaffInvites: (rows: OnboardingStaffInviteRow[]) => void;
  onChangeCustomerInvites: (rows: OnboardingCustomerInviteRow[]) => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function InviteTeamCustomersStep({
  editionId,
  companyDomain,
  departments,
  sites,
  staffInvites,
  customerInvites,
  onChangeStaffInvites,
  onChangeCustomerInvites,
}: InviteTeamCustomersStepProps) {
  const staffCsvRef = useRef<HTMLInputElement | null>(null);
  const template = ONBOARDING_EDITION_BY_ID[editionId];

  const [staffEmail, setStaffEmail] = useState('');
  const [staffFirst, setStaffFirst] = useState('');
  const [staffLast, setStaffLast] = useState('');
  const [staffRole, setStaffRole] = useState(template.suggestedStaffRoles[0]?.code ?? 'OPERATIONS_MANAGER');
  const [staffDept, setStaffDept] = useState(departments[0]?.name ?? '');
  const [staffNotice, setStaffNotice] = useState<string | null>(null);

  const uniqueSiteCustomers = Array.from(new Set(sites.map((s) => s.customerName).filter(Boolean)));
  const [custCompany, setCustCompany] = useState(uniqueSiteCustomers[0] ?? '');
  const [custEmail, setCustEmail] = useState('');
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custScope, setCustScope] = useState<'FSM' | 'TRANSPORT' | 'BOTH'>(template.defaultPortalScope);
  const [custNotice, setCustNotice] = useState<string | null>(null);

  const addStaffInvite = () => {
    const email = staffEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      setStaffNotice('Enter a valid work email address.');
      return;
    }
    if (staffInvites.some((r) => r.email.toLowerCase() === email)) {
      setStaffNotice(`${email} is already queued.`);
      return;
    }
    onChangeStaffInvites([
      ...staffInvites,
      {
        email,
        firstName: staffFirst.trim(),
        lastName: staffLast.trim(),
        roleCode: staffRole,
        departmentName: staffDept,
      },
    ]);
    setStaffEmail('');
    setStaffFirst('');
    setStaffLast('');
    setStaffNotice(null);
  };

  const handleStaffCsvUpload = async (file: File) => {
    const text = await file.text();
    const { rows, errors } = parseStaffInvitesCsv(text);
    const merged = [...staffInvites];
    const seen = new Set(merged.map((r) => r.email.toLowerCase()));
    let added = 0;
    for (const r of rows) {
      if (!seen.has(r.email)) {
        seen.add(r.email);
        merged.push(r);
        added++;
      }
    }
    onChangeStaffInvites(merged);
    setStaffNotice(
      `Imported ${added} staff invite${added === 1 ? '' : 's'} from ${file.name}` +
        (errors.length ? ` (${errors.length} invalid skipped)` : '.'),
    );
  };

  const addCustomerInvite = () => {
    const email = custEmail.trim().toLowerCase();
    const customerName = custCompany.trim();
    if (!customerName) {
      setCustNotice('Enter the customer company name.');
      return;
    }
    if (!EMAIL_RE.test(email)) {
      setCustNotice('Enter a valid customer contact email.');
      return;
    }
    if (customerInvites.some((r) => r.email.toLowerCase() === email)) {
      setCustNotice(`${email} is already queued.`);
      return;
    }
    onChangeCustomerInvites([
      ...customerInvites,
      {
        customerName,
        email,
        fullName: custName.trim() || customerName,
        phone: custPhone.trim(),
        portalScope: custScope,
      },
    ]);
    setCustEmail('');
    setCustName('');
    setCustPhone('');
    setCustNotice(null);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-white">Invite Staff &amp; Customers</h2>
        <p className="text-slate-400 mt-1 text-sm">
          Queue initial team invitations (with role &amp; department) and customer portal onboarding invites. Invitations dispatch automatically once your workspace is created. (Optional.)
        </p>
      </div>

      {/* Panel 1: Staff / Team Invites */}
      <div className="rounded-2xl border border-white/10 bg-slate-800/50 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-400" />
            <h3 className="text-sm font-bold text-white">Staff Invitations ({staffInvites.length})</h3>
          </div>
          <div>
            <input
              ref={staffCsvRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleStaffCsvUpload(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => staffCsvRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-700 border border-white/10 text-[11px] text-slate-300"
            >
              <Upload className="w-3 h-3" /> Import Staff CSV
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
          <input
            type="email"
            value={staffEmail}
            onChange={(e) => { setStaffEmail(e.target.value); setStaffNotice(null); }}
            placeholder={companyDomain ? `ops@${companyDomain}` : 'teammate@company.ae'}
            className="sm:col-span-2 px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
          />
          <input
            type="text"
            value={staffFirst}
            onChange={(e) => setStaffFirst(e.target.value)}
            placeholder="First name"
            className="sm:col-span-1 px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
          />
          <input
            type="text"
            value={staffLast}
            onChange={(e) => setStaffLast(e.target.value)}
            placeholder="Last name"
            className="sm:col-span-1 px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
          />
          <select
            value={staffRole}
            onChange={(e) => setStaffRole(e.target.value)}
            className="sm:col-span-1 px-2.5 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white"
          >
            {template.suggestedStaffRoles.map((r) => (
              <option key={r.code} value={r.code}>{r.label}</option>
            ))}
            <option value="VIEWER">Read-Only Viewer</option>
          </select>
          <button
            type="button"
            onClick={addStaffInvite}
            className="sm:col-span-1 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
          >
            <UserPlus className="w-3.5 h-3.5" /> Queue
          </button>
        </div>

        {departments.length > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">Assign Department:</span>
            <select
              value={staffDept}
              onChange={(e) => setStaffDept(e.target.value)}
              className="px-2.5 py-1 bg-slate-900 border border-white/10 rounded-lg text-xs text-white"
            >
              <option value="">No specific department</option>
              {departments.map((d) => (
                <option key={d.name} value={d.name}>{d.name}</option>
              ))}
            </select>
          </div>
        )}

        {staffNotice && <p className="text-xs text-amber-300">{staffNotice}</p>}

        {staffInvites.length > 0 && (
          <div className="rounded-xl border border-white/10 divide-y divide-white/5 bg-slate-950/40 max-h-36 overflow-y-auto">
            {staffInvites.map((inv, idx) => (
              <div key={inv.email} className="px-3.5 py-2 flex items-center justify-between text-xs">
                <div className="min-w-0">
                  <span className="text-white font-medium">{inv.email}</span>
                  {(inv.firstName || inv.lastName) && (
                    <span className="text-slate-400 ml-2">({[inv.firstName, inv.lastName].filter(Boolean).join(' ')})</span>
                  )}
                  <span className="ml-2 px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 text-[10px] font-mono">
                    {inv.roleCode}
                  </span>
                  {inv.departmentName && (
                    <span className="ml-1.5 text-[11px] text-slate-400">· {inv.departmentName}</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onChangeStaffInvites(staffInvites.filter((_, i) => i !== idx))}
                  className="text-slate-500 hover:text-rose-400 p-1"
                  aria-label={`Remove ${inv.email}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Panel 2: Customer Portal Invites */}
      <div className="rounded-2xl border border-white/10 bg-slate-800/50 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Building className="w-4 h-4 text-emerald-400" />
          <h3 className="text-sm font-bold text-white">Customer Portal Invitations ({customerInvites.length})</h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
          <input
            type="text"
            list="onboarding-site-customers"
            value={custCompany}
            onChange={(e) => { setCustCompany(e.target.value); setCustNotice(null); }}
            placeholder="Customer company *"
            className="sm:col-span-2 px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
          />
          <datalist id="onboarding-site-customers">
            {uniqueSiteCustomers.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <input
            type="email"
            value={custEmail}
            onChange={(e) => { setCustEmail(e.target.value); setCustNotice(null); }}
            placeholder="client.contact@client.ae *"
            className="sm:col-span-2 px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
          />
          <select
            value={custScope}
            onChange={(e) => setCustScope(e.target.value as 'FSM' | 'TRANSPORT' | 'BOTH')}
            className="sm:col-span-1 px-2.5 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white"
          >
            <option value="FSM">FSM Portal</option>
            <option value="TRANSPORT">Transport Portal</option>
            <option value="BOTH">Both Portals</option>
          </select>
          <button
            type="button"
            onClick={addCustomerInvite}
            className="sm:col-span-1 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
          >
            <Plus className="w-3.5 h-3.5" /> Queue
          </button>
          <input
            type="text"
            value={custName}
            onChange={(e) => setCustName(e.target.value)}
            placeholder="Contact full name (optional)"
            className="sm:col-span-3 px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
          />
          <input
            type="tel"
            value={custPhone}
            onChange={(e) => setCustPhone(e.target.value)}
            placeholder="Mobile (+971 50...)"
            className="sm:col-span-3 px-3 py-2 bg-slate-900 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500"
          />
        </div>

        {custNotice && <p className="text-xs text-amber-300">{custNotice}</p>}

        {customerInvites.length > 0 && (
          <div className="rounded-xl border border-white/10 divide-y divide-white/5 bg-slate-950/40 max-h-36 overflow-y-auto">
            {customerInvites.map((ci, idx) => (
              <div key={ci.email} className="px-3.5 py-2 flex items-center justify-between text-xs">
                <div className="min-w-0">
                  <span className="text-emerald-300 font-semibold">{ci.customerName}</span>
                  <span className="text-slate-500 mx-1.5">·</span>
                  <span className="text-white">{ci.email}</span>
                  <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-mono">
                    {ci.portalScope}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeCustomerInvites(customerInvites.filter((_, i) => i !== idx))}
                  className="text-slate-500 hover:text-rose-400 p-1"
                  aria-label={`Remove ${ci.email}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
