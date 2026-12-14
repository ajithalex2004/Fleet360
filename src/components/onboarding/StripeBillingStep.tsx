'use client';

import React from 'react';
import { Check, CreditCard, ShieldCheck } from 'lucide-react';
import {
  ONBOARDING_BILLING_PLANS,
  ONBOARDING_EDITION_BY_ID,
  formatPlanPrice,
  type BillingCurrency,
  type OnboardingEditionId,
  type OnboardingPlanCode,
} from '@/lib/onboarding/templates';

export interface StripeAvailability {
  configured: boolean;
  prices: Record<'STANDARD' | 'PROFESSIONAL' | 'ENTERPRISE', { aed: boolean; usd: boolean }>;
}

interface StripeBillingStepProps {
  companyName: string;
  domain: string;
  trn: string;
  editionId: OnboardingEditionId;
  selectedModulesCount: number;
  departmentsCount: number;
  sitesCount: number;
  staffInvitesCount: number;
  customerInvitesCount: number;
  preVerified: boolean;
  contactEmail: string;
  plan: OnboardingPlanCode;
  currency: BillingCurrency;
  stripeAvailability: StripeAvailability | null;
  onChangePlan: (plan: OnboardingPlanCode) => void;
  onChangeCurrency: (currency: BillingCurrency) => void;
}

export default function StripeBillingStep({
  companyName,
  domain,
  trn,
  editionId,
  selectedModulesCount,
  departmentsCount,
  sitesCount,
  staffInvitesCount,
  customerInvitesCount,
  preVerified,
  contactEmail,
  plan,
  currency,
  stripeAvailability,
  onChangePlan,
  onChangeCurrency,
}: StripeBillingStepProps) {
  const edition = ONBOARDING_EDITION_BY_ID[editionId];
  const isPaidPlan = plan !== 'TRIAL';
  const liveStripeReady =
    isPaidPlan &&
    Boolean(stripeAvailability?.configured) &&
    Boolean(stripeAvailability?.prices?.[plan]?.[currency]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-emerald-400" />
            <h2 className="text-2xl font-bold text-white">Subscription &amp; Stripe Checkout</h2>
          </div>
          <p className="text-slate-400 mt-1 text-sm">
            Start with a 14-day free trial or activate your paid subscription immediately via Stripe Checkout in AED or USD (with UAE 5% VAT automatically calculated).
          </p>
        </div>

        {/* AED / USD Currency Toggle */}
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-800 border border-white/10">
          {(['aed', 'usd'] as const).map((cur) => (
            <button
              key={cur}
              type="button"
              onClick={() => onChangeCurrency(cur)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold uppercase transition ${
                currency === cur
                  ? 'bg-emerald-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {cur === 'aed' ? '🇦🇪 AED' : '🇺🇸 USD'}
            </button>
          ))}
        </div>
      </div>

      {/* 4 Plan Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {ONBOARDING_BILLING_PLANS.map((p) => {
          const active = plan === p.code;
          return (
            <button
              key={p.code}
              type="button"
              onClick={() => onChangePlan(p.code)}
              className={`relative p-4 rounded-2xl border text-left transition flex flex-col justify-between gap-3 ${
                active
                  ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-400/40'
                  : 'border-white/10 bg-slate-800/70 hover:border-white/25'
              }`}
            >
              {p.highlight && (
                <span className="absolute -top-2.5 right-3 px-2 py-0.5 rounded-full bg-emerald-600 text-[10px] font-bold text-white uppercase tracking-wider">
                  Most Popular
                </span>
              )}
              <div className="space-y-1.5">
                <div className="text-sm font-bold text-white">{p.label}</div>
                <div className="text-lg font-extrabold text-emerald-300">
                  {formatPlanPrice(p, currency)}
                </div>
                <p className="text-[11px] text-slate-400 leading-snug">{p.blurb}</p>
              </div>
              <ul className="space-y-1.5 pt-2 border-t border-white/10">
                {p.bullets.map((b) => (
                  <li key={b} className="flex items-start gap-1.5 text-[11px] text-slate-300">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </button>
          );
        })}
      </div>

      {/* Launch Readiness Summary */}
      <div className="rounded-2xl border border-white/10 bg-slate-800/60 p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-bold text-white uppercase tracking-wider text-[11px]">
            Workspace Launch Summary
          </span>
          <span className="px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30 font-semibold">
            {edition.shortName}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-slate-300">
          <div className="p-2.5 rounded-xl bg-slate-900/70 border border-white/5">
            <div className="text-[10px] text-slate-500 uppercase">Organisation</div>
            <div className="font-semibold text-white truncate">{companyName || '—'}</div>
            <div className="text-[10px] text-slate-400 font-mono truncate">{domain || '—'}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-900/70 border border-white/5">
            <div className="text-[10px] text-slate-500 uppercase">UAE TRN &amp; Modules</div>
            <div className="font-semibold text-white font-mono truncate">{trn || 'Add in Settings'}</div>
            <div className="text-[10px] text-slate-400">{selectedModulesCount} edition modules enabled</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-900/70 border border-white/5 col-span-2 sm:col-span-1">
            <div className="text-[10px] text-slate-500 uppercase">CSV &amp; Invites Queued</div>
            <div className="font-semibold text-white">
              {departmentsCount} Depts · {sitesCount} Sites
            </div>
            <div className="text-[10px] text-slate-400">
              {staffInvitesCount} Staff · {customerInvitesCount} Customers
            </div>
          </div>
        </div>

        {/* Stripe / Trial Mode Notice */}
        <div
          className={`p-3 rounded-xl border flex items-start gap-2.5 ${
            liveStripeReady
              ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
              : 'bg-slate-900/80 border-white/10 text-slate-300'
          }`}
        >
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            {plan === 'TRIAL' ? (
              <span>
                Your workspace will start immediately on a <strong>14-day full-access trial</strong> ({currency.toUpperCase()} billing profile). No credit card required today.
              </span>
            ) : liveStripeReady ? (
              <span>
                After creating your workspace, you will be redirected directly to <strong>Stripe Hosted Checkout ({currency.toUpperCase()})</strong> with automatic UAE 5% VAT and TRN collection enabled.
              </span>
            ) : (
              <span>
                Your workspace will provision immediately on a <strong>14-day free trial</strong> ({currency.toUpperCase()}). Complete Stripe subscription payment anytime from <strong>Admin → Subscription → Upgrade</strong>.
              </span>
            )}
          </div>
        </div>

        {/* Domain verification status */}
        {preVerified ? (
          <div className="text-emerald-300 flex items-center gap-2">
            <span>✅</span>
            <span>Domain <strong>{domain}</strong> is pre-verified — full immediate activation.</span>
          </div>
        ) : (
          <div className="text-slate-400">
            Domain verification email will be sent to <strong className="text-white">{contactEmail || 'your work email'}</strong> after launch.
          </div>
        )}
      </div>
    </div>
  );
}
