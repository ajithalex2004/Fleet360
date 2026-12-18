'use client';

import { useState, useCallback, useEffect, useRef, type CSSProperties } from 'react';
import PasswordInput from '@/components/ui/PasswordInput';
import { Sparkles, Upload, FileText, Loader2, CheckCircle2, AlertTriangle, CreditCard } from 'lucide-react';
import EditionSelectionStep from '@/components/onboarding/EditionSelectionStep';
import DepartmentsSitesCsvStep from '@/components/onboarding/DepartmentsSitesCsvStep';
import InviteTeamCustomersStep from '@/components/onboarding/InviteTeamCustomersStep';
import StripeBillingStep, { type StripeAvailability } from '@/components/onboarding/StripeBillingStep';
import {
  ONBOARDING_EDITION_BY_ID,
  defaultCurrencyForCountry,
  isFreeEmailDomain,
  isValidCompanyDomain,
  normalizeCompanyDomain,
  type BillingCurrency,
  type OnboardingCustomerInviteRow,
  type OnboardingDepartmentRow,
  type OnboardingEditionId,
  type OnboardingPlanCode,
  type OnboardingSiteRow,
  type OnboardingStaffInviteRow,
} from '@/lib/onboarding/templates';

// Scope dark input tokens to the dark-themed /onboarding shell so globals.css
// light-mode --input-bg/#ffffff overrides don't wash out inputs inside the wizard.
const ONBOARDING_DARK_TOKENS = {
  '--input-bg': '#1e293b',
  '--input-text': '#f8fafc',
  '--input-border': 'rgba(255, 255, 255, 0.14)',
  '--bg-surface': '#0f172a',
  '--text-main': '#f8fafc',
  '--text-faint': '#64748b',
} as CSSProperties;

// ── Types ─────────────────────────────────────────────────────────────────────

interface OnboardingAttachmentPayload {
  docType: 'TRADE_LICENSE' | 'VAT_CERTIFICATE' | 'CORPORATE_TAX_CERTIFICATE' | 'OTHER';
  fileName: string;
  mimeType: string;
  base64: string;
  documentNumber?: string | null;
  expiryDate?: string | null;
}

interface SetupSummaryResponse {
  departmentsCreated: number;
  customersCreated: number;
  sitesCreated: number;
  staffInvited: number;
  staffInviteLinks: Array<{ email: string; acceptUrl: string }>;
  customersInvited: number;
  customerInviteLinks: Array<{ email: string; customerName: string; acceptUrl: string }>;
  warnings: string[];
}

interface FormData {
  // Step 1 — Company
  companyName: string;
  arabicName: string;
  domain: string;
  country: string;
  emirate: string;
  emirateCode: string;
  tradeLicenseNo: string;
  tradeLicenseAuthority: string;
  corporateTaxTrn: string;
  streetName: string;
  additionalStreetName: string;
  postalZone: string;
  address: string;
  contactPhone: string;
  trn: string;
  plan: OnboardingPlanCode;
  // Step 2 — Admin account
  adminFirstName: string;
  adminLastName: string;
  contactEmail: string;
  adminPassword: string;
  confirmPassword: string;
  // Step 3 — Edition & Modules
  editionId: OnboardingEditionId;
  selectedModules: string[];
  // Step 6 — Stripe Billing Currency
  billingCurrency: BillingCurrency;
}

const DEFAULT_EDITION_ID: OnboardingEditionId = 'edition-c-mobility';

// ── Password strength ─────────────────────────────────────────────────────────

function getPasswordStrength(pw: string): { score: number; label: string; color: string } {
  let score = 0;
  if (pw.length >= 8)  score++;
  if (pw.length >= 12) score++;
  if (/[A-Z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;

  if (score <= 1) return { score, label: 'Weak',   color: 'bg-red-500' };
  if (score <= 2) return { score, label: 'Fair',   color: 'bg-yellow-500' };
  if (score <= 3) return { score, label: 'Good',   color: 'bg-blue-500' };
  return                { score, label: 'Strong', color: 'bg-green-500' };
}

// ── Main component ────────────────────────────────────────────────────────────

export default function OnboardingPage() {
  // 0: Verify Domain · 1: Company + TRN · 2: Admin · 3: Edition (A/B/C) · 4: Depts & Sites CSV · 5: Invite Team/Customers · 6: Stripe AED/USD
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [checkoutRedirecting, setCheckoutRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [provisionData, setProvisionData] = useState<{
    tenantId?: string;
    verificationToken?: string;
    emailSent?: boolean;
    domainVerified?: boolean;
    setupSummary?: SetupSummaryResponse | null;
    checkoutFallbackNote?: string | null;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // ── Step 0 — domain verification state ───────────────────────────────────

  const [domainInput, setDomainInput]       = useState('');
  const [domainInitializing, setDomainInitializing] = useState(false);
  const [domainInitError, setDomainInitError] = useState<string | null>(null);
  const [preVerifyId, setPreVerifyId]       = useState<string | null>(null);
  const [preVerified, setPreVerified]       = useState(false);

  // Email OTP state
  const [otpEmail, setOtpEmail]         = useState('');
  const [otpSent, setOtpSent]           = useState(false);
  const [otpSending, setOtpSending]     = useState(false);
  const [otpCode, setOtpCode]           = useState('');
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpError, setOtpError]         = useState<string | null>(null);

  const [form, setForm] = useState<FormData>({
    companyName:           '',
    arabicName:            '',
    domain:                '',
    country:               'UAE',
    emirate:               'Dubai',
    emirateCode:           'AE-DU',
    tradeLicenseNo:        '',
    tradeLicenseAuthority: '',
    corporateTaxTrn:       '',
    streetName:            '',
    additionalStreetName:  '',
    postalZone:            '',
    address:               '',
    contactPhone:          '',
    trn:                   '',
    plan:                  'TRIAL',
    adminFirstName:        '',
    adminLastName:         '',
    contactEmail:          '',
    adminPassword:         '',
    confirmPassword:       '',
    editionId:             DEFAULT_EDITION_ID,
    selectedModules:       [...ONBOARDING_EDITION_BY_ID[DEFAULT_EDITION_ID].defaultModules],
    billingCurrency:       'aed',
  });

  // ── Steps 4 & 5 — Departments/Sites CSV & Staff/Customer Invites ─────────
  const [departments, setDepartments] = useState<OnboardingDepartmentRow[]>([
    ...ONBOARDING_EDITION_BY_ID[DEFAULT_EDITION_ID].starterDepartments,
  ]);
  const [departmentsCustomized, setDepartmentsCustomized] = useState(false);
  const [sites, setSites] = useState<OnboardingSiteRow[]>([]);
  const [staffInvites, setStaffInvites] = useState<OnboardingStaffInviteRow[]>([]);
  const [customerInvites, setCustomerInvites] = useState<OnboardingCustomerInviteRow[]>([]);

  // ── Step 1 — Trade License & VAT Certificate AI Autofill State ───────────
  const tradeLicenseInputRef = useRef<HTMLInputElement | null>(null);
  const vatCertInputRef = useRef<HTMLInputElement | null>(null);
  const [scanningDoc, setScanningDoc] = useState<'TRADE_LICENSE' | 'VAT_CERTIFICATE' | null>(null);
  const [tradeLicenseDoc, setTradeLicenseDoc] = useState<OnboardingAttachmentPayload | null>(null);
  const [vatCertDoc, setVatCertDoc] = useState<OnboardingAttachmentPayload | null>(null);
  const [tradeScanSuccess, setTradeScanSuccess] = useState<string | null>(null);
  const [tradeScanError, setTradeScanError] = useState<string | null>(null);
  const [vatScanSuccess, setVatScanSuccess] = useState<string | null>(null);
  const [vatScanError, setVatScanError] = useState<string | null>(null);

  const [emailError, setEmailError] = useState<string | null>(null);

  // ── Stripe availability (fetched from /api/platform/plans) ───────────────
  const [stripeAvailability, setStripeAvailability] = useState<StripeAvailability | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/platform/plans')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (cancelled || !data) return;
        if (data.stripe) setStripeAvailability(data.stripe as StripeAvailability);
      })
      .catch(() => { /* keep defaults */ });
    return () => { cancelled = true; };
  }, []);

  const update = useCallback((field: keyof FormData, value: string | string[]) => {
    setForm(prev => {
      const next = { ...prev, [field]: value } as FormData;
      if (field === 'country' && typeof value === 'string') {
        next.billingCurrency = defaultCurrencyForCountry(value);
      }
      return next;
    });
  }, []);

  const handleSelectEdition = useCallback((editionId: OnboardingEditionId) => {
    const tpl = ONBOARDING_EDITION_BY_ID[editionId];
    setForm(prev => ({
      ...prev,
      editionId,
      selectedModules: [...tpl.defaultModules],
    }));
    if (!departmentsCustomized) {
      setDepartments([...tpl.starterDepartments]);
    }
  }, [departmentsCustomized]);

  // ── Step 1 AI Document Upload & Autofill (Trade License & VAT Certificate) ──

  const handleOnboardingDocUpload = async (
    file: File,
    docType: 'TRADE_LICENSE' | 'VAT_CERTIFICATE',
  ) => {
    if (!file) return;
    setScanningDoc(docType);
    if (docType === 'TRADE_LICENSE') {
      setTradeScanSuccess(null);
      setTradeScanError(null);
    } else {
      setVatScanSuccess(null);
      setVatScanError(null);
    }

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(String(e.target?.result ?? ''));
        reader.onerror = () => reject(new Error('Could not read selected file'));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      const mimeType = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');

      const res = await fetch('/api/tenants/pre-verify-domain?action=autofill-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base64,
          mimeType,
          fileName: file.name,
          docType,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to analyze document');
      }

      const attachmentPayload: OnboardingAttachmentPayload = {
        docType,
        fileName: file.name,
        mimeType,
        base64,
        documentNumber: data.documentNumber || (docType === 'VAT_CERTIFICATE' ? data.trn : data.tradeLicenseNo) || null,
        expiryDate: data.expiryDate || null,
      };
      if (docType === 'TRADE_LICENSE') setTradeLicenseDoc(attachmentPayload);
      else setVatCertDoc(attachmentPayload);

      if (data.status === 'unavailable' || data.status === 'error') {
        const msg = data.message || 'Document attached. Enter company details manually below.';
        if (docType === 'TRADE_LICENSE') setTradeScanError(msg);
        else setVatScanError(msg);
        return;
      }

      const populated: string[] = [];
      if (data.companyName) populated.push(`Name: ${data.companyName}`);
      if (data.arabicName) populated.push(`Arabic: ${data.arabicName}`);
      if (data.tradeLicenseNo) populated.push(`License: ${data.tradeLicenseNo}`);
      if (data.tradeLicenseAuthority) populated.push(`Authority: ${data.tradeLicenseAuthority}`);
      if (data.trn) populated.push(`TRN: ${data.trn}`);
      if (data.emirate) populated.push(`Emirate: ${data.emirate}`);
      if (data.address) populated.push('Address');
      if (data.contactPhone) populated.push(`Phone: ${data.contactPhone}`);

      setForm(prev => {
        const next = { ...prev };
        if (data.companyName) next.companyName = data.companyName;
        if (data.arabicName) next.arabicName = data.arabicName;
        if (data.tradeLicenseNo) next.tradeLicenseNo = data.tradeLicenseNo;
        if (data.tradeLicenseAuthority) next.tradeLicenseAuthority = data.tradeLicenseAuthority;
        if (data.trn) next.trn = data.trn;
        if (data.corporateTaxTrn) next.corporateTaxTrn = data.corporateTaxTrn;
        if (data.emirate) next.emirate = data.emirate;
        if (data.emirateCode) next.emirateCode = data.emirateCode;
        if (data.streetName) next.streetName = data.streetName;
        if (data.additionalStreetName) next.additionalStreetName = data.additionalStreetName;
        if (data.postalZone) next.postalZone = data.postalZone;
        if (data.address) next.address = data.address;
        if (data.contactPhone && !next.contactPhone) next.contactPhone = data.contactPhone;
        return next;
      });

      const confPct = Math.round((data.confidence || 0.92) * 100);
      const label = docType === 'TRADE_LICENSE' ? 'Trade License' : 'VAT Certificate';
      const msg = `✓ ${label} scanned: ${populated.length} fields autofilled (${confPct}% confidence) — ${populated.slice(0, 3).join(' · ')}`;
      if (docType === 'TRADE_LICENSE') setTradeScanSuccess(msg);
      else setVatScanSuccess(msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not scan document';
      if (docType === 'TRADE_LICENSE') setTradeScanError(msg);
      else setVatScanError(msg);
    } finally {
      setScanningDoc(null);
    }
  };

  // Combined: init domain verification then immediately send OTP
  const sendOtpWithDomainInit = async () => {
    const domain = normalizeCompanyDomain(domainInput);
    if (!domain) { setDomainInitError('Please enter your company domain'); return; }
    if (!isValidCompanyDomain(domain)) {
      setDomainInitError('Please enter a valid domain (e.g. acmetransport.com)');
      return;
    }
    if (isFreeEmailDomain(domain)) {
      setDomainInitError('Please use your company domain rather than a personal or free email provider (e.g. gmail.com, yahoo.com).');
      return;
    }
    if (!otpEmail.trim()) { setOtpError('Please enter your work email'); return; }
    const emailDomain = normalizeCompanyDomain(otpEmail.split('@')[1] ?? '');
    if (isFreeEmailDomain(emailDomain)) {
      setOtpError('Please use a work email at your company domain rather than a personal or free email provider.');
      return;
    }

    setDomainInitializing(true);
    setOtpSending(true);
    setDomainInitError(null);
    setOtpError(null);

    try {
      let id = preVerifyId;
      if (!id) {
        const initRes = await fetch('/api/tenants/pre-verify-domain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ domain }),
        });
        const initData = await initRes.json();
        if (!initRes.ok) {
          setDomainInitError(initData.error ?? 'Failed to start verification');
          return;
        }
        id = initData.id as string;
        setPreVerifyId(id);
        if (initData.verified) {
          setPreVerified(true);
          update('domain', domain);
          return;
        }
      }

      const otpRes = await fetch('/api/tenants/pre-verify-domain?action=send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, email: otpEmail }),
      });
      const otpData = await otpRes.json();
      if (!otpRes.ok) {
        setOtpError(otpData.error ?? 'Failed to send verification code');
        return;
      }
      setOtpSent(true);
    } catch {
      setOtpError('Network error. Please try again.');
    } finally {
      setDomainInitializing(false);
      setOtpSending(false);
    }
  };

  const verifyOtp = async () => {
    if (!preVerifyId || !otpCode) return;
    setOtpVerifying(true);
    setOtpError(null);
    try {
      const res = await fetch('/api/tenants/pre-verify-domain?action=verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: preVerifyId, otp: otpCode }),
      });
      const data = await res.json();
      if (!res.ok) {
        setOtpError(data.error ?? 'Incorrect code');
        return;
      }
      if (data.verified) {
        setPreVerified(true);
        update('domain', domainInput.trim().toLowerCase().replace(/^www\./, ''));
      }
    } catch {
      setOtpError('Network error verifying code');
    } finally {
      setOtpVerifying(false);
    }
  };

  // ── Validation ───────────────────────────────────────────────────────────

  const validateStep1 = (): string | null => {
    if (!form.companyName.trim()) return 'Company name is required';
    if (!form.domain.trim()) return 'Business domain is required';
    return null;
  };

  const validateStep2 = (): string | null => {
    if (!form.adminFirstName.trim()) return 'First name is required';
    if (!form.adminLastName.trim())  return 'Last name is required';
    if (!form.contactEmail.trim())   return 'Work email is required';

    const emailDomain = form.contactEmail.split('@')[1]?.toLowerCase();
    const companyDomain = form.domain.replace(/^www\./, '').toLowerCase().trim();
    if (emailDomain !== companyDomain) {
      return `Email domain (${emailDomain}) must match your company domain (${companyDomain})`;
    }

    if (form.adminPassword.length < 8) return 'Password must be at least 8 characters';
    if (form.adminPassword !== form.confirmPassword) return 'Passwords do not match';
    return null;
  };

  // ── Navigation ────────────────────────────────────────────────────────────

  const TOTAL_STEPS = 7; // 0..6

  const goNext = () => {
    setError(null);
    if (step === 1) {
      const err = validateStep1();
      if (err) { setError(err); return; }
    }
    if (step === 2) {
      const err = validateStep2();
      if (err) { setError(err); return; }
    }
    setStep(s => Math.min(TOTAL_STEPS - 1, s + 1));
  };

  const goBack = () => {
    setError(null);
    setStep(s => Math.max(0, s - 1));
  };

  // ── Email blur validation ─────────────────────────────────────────────────

  const validateEmail = () => {
    if (!form.contactEmail) return;
    const emailDomain = form.contactEmail.split('@')[1]?.toLowerCase() ?? '';
    const companyDomain = form.domain.replace(/^www\./, '').toLowerCase().trim();
    if (companyDomain && emailDomain !== companyDomain) {
      setEmailError(`Must match your domain: @${companyDomain}`);
    } else {
      setEmailError(null);
    }
  };

  // ── Submit (Provision + Optional Stripe AED/USD Checkout) ─────────────────

  const handleSubmit = async () => {
    setError(null);
    const err1 = validateStep1();
    if (err1) { setError(err1); setStep(1); return; }
    const err2 = validateStep2();
    if (err2) { setError(err2); setStep(2); return; }

    setLoading(true);
    try {
      const attachments = [tradeLicenseDoc, vatCertDoc].filter(
        (a): a is OnboardingAttachmentPayload => Boolean(a),
      );

      const res = await fetch('/api/tenants/provision', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName:           form.companyName,
          arabicName:            form.arabicName || undefined,
          domain:                form.domain,
          contactEmail:          form.contactEmail,
          contactName:           `${form.adminFirstName} ${form.adminLastName}`,
          contactPhone:          form.contactPhone || undefined,
          country:               form.country || undefined,
          emirate:               form.emirate || undefined,
          emirateCode:           form.emirateCode || undefined,
          tradeLicenseNo:        form.tradeLicenseNo || undefined,
          tradeLicenseAuthority: form.tradeLicenseAuthority || undefined,
          corporateTaxTrn:       form.corporateTaxTrn || undefined,
          streetName:            form.streetName || undefined,
          additionalStreetName:  form.additionalStreetName || undefined,
          postalZone:            form.postalZone || undefined,
          address:               form.address || undefined,
          plan:                  form.plan,
          editionId:             form.editionId,
          billingCurrency:       form.billingCurrency,
          selectedModules:       form.selectedModules,
          departments:           departments.length > 0 ? departments : undefined,
          sites:                 sites.length > 0 ? sites : undefined,
          staffInvites:          staffInvites.length > 0 ? staffInvites : undefined,
          customerInvites:       customerInvites.length > 0 ? customerInvites : undefined,
          adminFirstName:        form.adminFirstName,
          adminLastName:         form.adminLastName,
          adminPassword:         form.adminPassword,
          trn:                   form.trn || undefined,
          attachments:           attachments.length > 0 ? attachments : undefined,
          preVerificationId:     preVerifyId || undefined,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        const errMsg = data.detail ?? data.message ?? data.error ?? 'Registration failed. Please try again.';
        setError(errMsg);
        return;
      }

      // If user chose a paid plan and Stripe is configured for this currency, launch Stripe Checkout right away!
      let checkoutFallbackNote: string | null = null;
      if (form.plan !== 'TRIAL') {
        if (data.billing?.checkoutAvailable) {
          setCheckoutRedirecting(true);
          try {
            const checkoutRes = await fetch('/api/admin/billing/checkout', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                plan: form.plan,
                currency: form.billingCurrency,
                editionId: form.editionId,
                successPath: '/platform?onboarding=complete&upgrade=success',
                cancelPath: '/admin/subscription/upgrade?canceled=1',
              }),
            });
            const checkoutData = await checkoutRes.json();
            if (checkoutRes.ok && checkoutData?.url) {
              window.location.href = checkoutData.url;
              return;
            }
            checkoutFallbackNote = checkoutData?.error || 'Stripe checkout unavailable right now — started on a 14-day free trial instead.';
          } catch {
            checkoutFallbackNote = 'Could not reach Stripe Checkout — your workspace is active on a 14-day free trial.';
          } finally {
            setCheckoutRedirecting(false);
          }
        } else {
          checkoutFallbackNote = `Stripe price for ${form.plan} (${form.billingCurrency.toUpperCase()}) is not active on this environment yet — your workspace is ready on a 14-day free trial.`;
        }
      }

      setProvisionData({
        tenantId:             data.tenantId,
        verificationToken:    data.verificationToken,
        emailSent:            !data.verificationToken,
        domainVerified:       data.domainVerified ?? false,
        setupSummary:         data.setupSummary ?? null,
        checkoutFallbackNote,
      });

      const hasInviteLinks = Boolean(
        data.setupSummary?.staffInviteLinks?.length ||
        data.setupSummary?.customerInviteLinks?.length ||
        checkoutFallbackNote,
      );

      if (data.domainVerified && !hasInviteLinks) {
        window.location.href = '/platform?onboarding=complete';
        return;
      }

      setSuccess(true);
    } catch {
      setError('Network error. Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  // ── Inline token verify (fallback for dev with no SMTP) ──────────────────

  const verifyWithToken = async () => {
    if (!provisionData?.verificationToken || !provisionData?.tenantId) return;
    setVerifying(true);
    setVerifyError(null);
    try {
      const res = await fetch(
        `/api/tenants/verify-domain?token=${provisionData.verificationToken}&tenantId=${provisionData.tenantId}`,
      );
      const data = await res.json();
      if (res.ok) {
        setVerified(true);
      } else {
        setVerifyError(data.message ?? 'Verification failed');
      }
    } catch {
      setVerifyError('Network error during verification');
    } finally {
      setVerifying(false);
    }
  };

  // ── Render: success screen ────────────────────────────────────────────────

  if (success) {
    const domainAlreadyVerified = provisionData?.domainVerified || preVerified;
    const token = provisionData?.verificationToken;
    const summary = provisionData?.setupSummary;

    return (
      <div className="min-h-screen bg-[#0c1a3e] flex items-center justify-center p-4">
        <div className="w-full max-w-xl space-y-5">
          <div className="text-center space-y-2">
            <div className="text-5xl">{domainAlreadyVerified || verified ? '✅' : '🎉'}</div>
            <h1 className="text-3xl font-bold text-white">
              {domainAlreadyVerified || verified ? 'Workspace Ready!' : 'Organisation Created!'}
            </h1>
            <p className="text-slate-400 text-sm">
              {domainAlreadyVerified || verified
                ? 'Your Fleet360 organisation, edition modules, and workspace setup are live.'
                : <>Account registered for <span className="text-white font-medium">{form.contactEmail}</span></>
              }
            </p>
          </div>

          {provisionData?.checkoutFallbackNote && (
            <div className="bg-amber-950/40 border border-amber-500/30 rounded-xl p-4 text-xs text-amber-200 flex items-start gap-2.5">
              <CreditCard className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>{provisionData.checkoutFallbackNote}</span>
            </div>
          )}

          {summary && (
            <div className="bg-slate-900 border border-white/10 rounded-xl p-4 space-y-3 text-xs">
              <div className="font-semibold text-white uppercase tracking-wider text-[11px]">
                Workspace Bootstrap Summary
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                <div className="p-2.5 rounded-lg bg-slate-800/80 border border-white/5">
                  <div className="text-lg font-bold text-blue-300">{summary.departmentsCreated}</div>
                  <div className="text-[10px] text-slate-400">Departments</div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-800/80 border border-white/5">
                  <div className="text-lg font-bold text-emerald-300">{summary.sitesCreated}</div>
                  <div className="text-[10px] text-slate-400">Customer Sites</div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-800/80 border border-white/5">
                  <div className="text-lg font-bold text-violet-300">{summary.staffInvited}</div>
                  <div className="text-[10px] text-slate-400">Staff Invited</div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-800/80 border border-white/5">
                  <div className="text-lg font-bold text-amber-300">{summary.customersInvited}</div>
                  <div className="text-[10px] text-slate-400">Portal Invites</div>
                </div>
              </div>

              {(summary.staffInviteLinks.length > 0 || summary.customerInviteLinks.length > 0) && (
                <div className="space-y-1.5 pt-2 border-t border-white/10">
                  <div className="text-[11px] font-semibold text-slate-300">Direct Invite Links (copy &amp; share):</div>
                  {[...summary.staffInviteLinks, ...summary.customerInviteLinks].map((link) => (
                    <div key={link.email} className="flex items-center justify-between gap-2 bg-slate-950 rounded-lg px-2.5 py-1.5">
                      <span className="text-slate-300 truncate">{link.email}</span>
                      <button
                        type="button"
                        onClick={() => navigator.clipboard.writeText(link.acceptUrl)}
                        className="text-[11px] text-blue-400 hover:text-blue-300 font-semibold shrink-0"
                      >
                        Copy Link
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {domainAlreadyVerified && (
            <div className="bg-emerald-950/40 border border-emerald-500/30 rounded-xl p-4 flex items-center gap-3">
              <span className="text-2xl">🔒</span>
              <div>
                <p className="text-emerald-300 font-medium text-sm">Domain ownership verified</p>
                <p className="text-slate-400 text-xs mt-0.5">
                  <span className="text-white">{form.domain}</span> was verified before registration — no further action needed.
                </p>
              </div>
            </div>
          )}

          {!domainAlreadyVerified && !verified && (
            <>
              {token && (
                <div className="bg-amber-950/40 border border-amber-500/30 rounded-xl p-4 space-y-3">
                  <p className="text-amber-300 font-medium text-sm flex items-center gap-2">
                    <span>⚠️</span> Email not configured — verify directly below
                  </p>
                  <p className="text-slate-400 text-xs">
                    SMTP is not yet configured on this server. Use the button below to verify instantly.
                  </p>
                  <div className="bg-slate-900 rounded-lg p-2 flex items-center gap-2">
                    <code className="text-xs text-green-400 flex-1 break-all select-all">{token}</code>
                    <button
                      onClick={() => navigator.clipboard.writeText(token)}
                      className="text-xs text-slate-400 hover:text-white px-2 py-1 rounded border border-white/10 shrink-0"
                    >Copy</button>
                  </div>
                  {verifyError && <p className="text-red-400 text-xs">{verifyError}</p>}
                  <button
                    onClick={verifyWithToken}
                    disabled={verifying}
                    className="w-full py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-sm font-semibold rounded-lg transition-colors"
                  >
                    {verifying ? 'Verifying…' : 'Verify Domain Now'}
                  </button>
                </div>
              )}
              {!token && (
                <div className="bg-slate-900 border border-white/10 rounded-xl p-4 text-sm text-slate-400 space-y-2">
                  <p className="font-medium text-white">Verification email sent to {form.contactEmail}</p>
                  <p>Click the link in the email to verify your domain. Also check your spam folder.</p>
                </div>
              )}
            </>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              onClick={() => { window.location.href = '/platform'; }}
              className="w-full py-3 px-6 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl transition-colors"
            >
              Go to Platform →
            </button>
            <button
              onClick={() => { window.location.href = '/admin/subscription/upgrade'; }}
              className="w-full py-3 px-6 bg-slate-800 hover:bg-slate-700 border border-white/10 text-emerald-300 font-semibold rounded-xl transition-colors"
            >
              Manage Billing (AED/USD)
            </button>
          </div>
          {!domainAlreadyVerified && !verified && (
            <p className="text-center text-xs text-slate-500">
              You can also verify your domain later from Admin → Tenant Settings.
            </p>
          )}
        </div>
      </div>
    );
  }

  // ── Render: wizard ────────────────────────────────────────────────────────

  const pwStrength = getPasswordStrength(form.adminPassword);
  const STEP_LABELS = [
    'Verify Domain',
    'Company & TRN',
    'Admin Account',
    'Edition (A/B/C)',
    'Depts & Sites',
    'Invite Team',
    'Stripe Billing',
  ];

  return (
    <div
      style={ONBOARDING_DARK_TOKENS}
      className="min-h-screen bg-[#0c1a3e] text-white flex flex-col"
    >
      {/* Header */}
      <div className="border-b border-white/10 px-4 sm:px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center text-sm font-bold">F3</div>
          <span className="font-semibold text-white">Fleet360</span>
          <span className="hidden sm:inline-block px-2 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            15-Min Self-Service Setup
          </span>
        </div>
        <span className="text-slate-400 text-xs sm:text-sm">Create your organisation</span>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-4xl">

          {/* Mobile compact stepper (<640px) — prevents edge clipping */}
          <div className="sm:hidden mb-5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">
                Step {step + 1} of {STEP_LABELS.length}:{' '}
                <span className="text-blue-300">{STEP_LABELS[step]}</span>
              </span>
              <span className="text-slate-400 font-mono">
                {Math.round(((step + 1) / STEP_LABELS.length) * 100)}%
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-500 rounded-full transition-all duration-300"
                style={{ width: `${((step + 1) / STEP_LABELS.length) * 100}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-1 pt-0.5">
              {[0, 1, 2, 3, 4, 5, 6].map(s => (
                <button
                  key={s}
                  type="button"
                  disabled={s > step}
                  onClick={() => s < step && setStep(s)}
                  aria-label={STEP_LABELS[s]}
                  className={`h-7 flex-1 rounded-md text-[11px] font-semibold transition-all ${
                    s === step
                      ? 'bg-blue-600 text-white ring-1 ring-blue-400/50'
                      : s < step
                      ? 'bg-emerald-600/80 text-white hover:bg-emerald-500 cursor-pointer'
                      : 'bg-slate-800/90 text-slate-500 cursor-default'
                  }`}
                >
                  {s < step ? '✓' : s + 1}
                </button>
              ))}
            </div>
          </div>

          {/* Desktop 7-step progress indicator (>=640px) */}
          <div className="hidden sm:flex items-center justify-center gap-2 mb-5">
            {[0, 1, 2, 3, 4, 5, 6].map(s => (
              <div key={s} className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={s > step}
                  onClick={() => s < step && setStep(s)}
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold transition-all ${
                    s === step
                      ? 'bg-blue-600 text-white ring-2 ring-blue-400/40'
                      : s < step
                      ? 'bg-green-600 text-white hover:bg-green-500 cursor-pointer'
                      : 'bg-slate-800 text-slate-500 cursor-default'
                  }`}
                >
                  {s < step ? '✓' : s === 0 ? '🔒' : s}
                </button>
                {s < 6 && (
                  <div className={`w-10 h-px transition-colors ${s < step ? 'bg-green-600' : 'bg-slate-700'}`} />
                )}
              </div>
            ))}
          </div>

          {/* Desktop step labels (>=640px) */}
          <div className="hidden sm:grid grid-cols-7 text-center text-[11px] text-slate-500 mb-7 gap-1">
            {STEP_LABELS.map((label, i) => (
              <span key={i} className={i === step ? 'text-white font-semibold' : i < step ? 'text-emerald-400' : ''}>
                {label}
              </span>
            ))}
          </div>

          {/* Card */}
          <div className="bg-slate-900 border border-white/10 rounded-2xl p-5 sm:p-8">
            {error && (
              <div className="mb-6 p-4 bg-red-950 border border-red-500/30 rounded-xl text-red-300 text-sm">
                {error}
              </div>
            )}

            {/* ── Step 0: Domain Verification (Email OTP) ──────────────── */}
            {step === 0 && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-2xl font-bold text-white">Verify Your Domain</h2>
                  <p className="text-slate-400 mt-1 text-sm">
                    Enter your company domain and a work email address. We&apos;ll send you a
                    6-digit code to confirm you own the domain.
                  </p>
                </div>

                {/* ── Phase A: Domain + email entry ─────────────────────────── */}
                {!preVerified && !otpSent && (
                  <div className="space-y-4">
                    {(domainInitError || otpError) && (
                      <div className="p-3 bg-red-950/60 border border-red-500/30 rounded-xl text-red-300 text-sm flex items-start gap-2">
                        <span className="shrink-0 mt-0.5">⚠️</span>
                        <span>{domainInitError || otpError}</span>
                      </div>
                    )}

                    <div>
                      <label className="block text-sm font-medium text-slate-300 mb-1.5">
                        Company Domain <span className="text-red-400">*</span>
                      </label>
                      <input
                        type="text"
                        value={domainInput}
                        onChange={e => { setDomainInput(e.target.value.toLowerCase().trim()); setDomainInitError(null); setOtpError(null); }}
                        onKeyDown={e => e.key === 'Enter' && document.getElementById('otp-email-input')?.focus()}
                        placeholder="exlsolutions.ae"
                        className={`w-full px-4 py-2.5 bg-slate-800 border rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors ${domainInitError ? 'border-red-500/60' : 'border-white/10'}`}
                      />
                      <p className="mt-1.5 text-xs text-slate-500">
                        Your company domain — not gmail, yahoo, or other free providers.
                      </p>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-300 mb-1.5">
                        Your Work Email <span className="text-red-400">*</span>
                      </label>
                      <input
                        id="otp-email-input"
                        type="email"
                        value={otpEmail}
                        onChange={e => { setOtpEmail(e.target.value); setOtpError(null); setDomainInitError(null); }}
                        onKeyDown={e => e.key === 'Enter' && sendOtpWithDomainInit()}
                        placeholder={domainInput ? `admin@${domainInput.replace(/^www\./, '')}` : 'admin@yourcompany.com'}
                        className={`w-full px-4 py-2.5 bg-slate-800 border rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors ${otpError ? 'border-red-500/60' : 'border-white/10'}`}
                      />
                      <p className="mt-1.5 text-xs text-slate-500">
                        Must be an email at your company domain (e.g. you@{domainInput || 'yourcompany.com'}).
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={sendOtpWithDomainInit}
                      disabled={domainInitializing || otpSending || !domainInput.trim() || !otpEmail.trim()}
                      className="w-full py-3 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold rounded-xl transition-colors flex items-center justify-center gap-2"
                    >
                      {(domainInitializing || otpSending) ? (
                        <>
                          <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                          </svg>
                          Sending Code…
                        </>
                      ) : (
                        <>📧 Send Verification Code</>
                      )}
                    </button>
                  </div>
                )}

                {/* ── Phase B: OTP entry ─────────────────────────────────────── */}
                {!preVerified && otpSent && (
                  <div className="space-y-5">
                    <div className="bg-blue-950/40 border border-blue-500/30 rounded-xl p-4 flex items-start gap-3">
                      <span className="text-2xl">📧</span>
                      <div>
                        <p className="text-blue-200 font-medium text-sm">Code sent!</p>
                        <p className="text-slate-400 text-sm mt-0.5">
                          We sent a 6-digit code to <strong className="text-white">{otpEmail}</strong>.
                          Check your inbox and spam folder.
                        </p>
                      </div>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-300 mb-3 text-center">
                        Enter the 6-digit code
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={otpCode}
                        onChange={e => { setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setOtpError(null); }}
                        onKeyDown={e => e.key === 'Enter' && otpCode.length === 6 && verifyOtp()}
                        placeholder="000000"
                        maxLength={6}
                        autoFocus
                        className="w-full px-4 py-4 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:border-blue-500 transition-colors text-center text-3xl font-mono tracking-[0.5em]"
                      />
                      {otpError && <p className="mt-2 text-sm text-red-400 text-center">{otpError}</p>}
                    </div>

                    <button
                      type="button"
                      onClick={verifyOtp}
                      disabled={otpVerifying || otpCode.length !== 6}
                      className="w-full py-3 bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-semibold rounded-xl transition-colors flex items-center justify-center gap-2"
                    >
                      {otpVerifying ? (
                        <>
                          <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                          </svg>
                          Verifying…
                        </>
                      ) : '✓ Verify Code'}
                    </button>

                    <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                      <button
                        onClick={() => { setOtpSent(false); setOtpCode(''); setOtpError(null); }}
                        className="hover:text-white transition-colors"
                      >
                        ← Change email or domain
                      </button>
                      <button
                        onClick={sendOtpWithDomainInit}
                        disabled={otpSending}
                        className="hover:text-white transition-colors disabled:opacity-50"
                      >
                        Resend code
                      </button>
                    </div>
                  </div>
                )}

                {/* ── Phase C: Verified ──────────────────────────────────────── */}
                {preVerified && (
                  <div className="space-y-4">
                    <div className="bg-emerald-950/40 border border-emerald-500/30 rounded-xl p-5 flex items-center gap-4">
                      <span className="text-4xl">✅</span>
                      <div>
                        <p className="text-emerald-300 font-semibold text-lg">Domain verified!</p>
                        <p className="text-slate-400 text-sm mt-0.5">
                          <span className="text-white font-medium">{domainInput.replace(/^www\./, '').toLowerCase()}</span>{' '}
                          ownership confirmed via <span className="text-white">{otpEmail}</span>.
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => { update('domain', domainInput.replace(/^www\./, '').toLowerCase()); setStep(1); }}
                      className="w-full py-3 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl transition-colors"
                    >
                      Continue to Company Details →
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* ── Step 1: Company Details + AI Document Autofill ──────────── */}
            {step === 1 && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-2xl font-bold text-white">Company Details</h2>
                  <p className="text-slate-400 mt-1 text-sm">
                    Attach your UAE Trade License and VAT Certificate to autofill your company registration via AI, or enter details manually.
                  </p>
                </div>

                {/* ── AI Document Upload Cards (Trade License & VAT Certificate) ── */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Card 1: Trade License */}
                  <div className="bg-gradient-to-br from-orange-500/10 via-amber-500/5 to-slate-800/80 border-2 border-dashed border-orange-500/30 hover:border-orange-500/60 transition-all rounded-2xl p-4 flex flex-col justify-between">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-orange-400 uppercase tracking-wider flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5" /> Attach Trade License
                        </span>
                        <span className="text-[10px] font-semibold bg-orange-500/20 text-orange-300 px-2 py-0.5 rounded-full border border-orange-500/30">
                          AI Autofill
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Upload UAE Trade License (PDF or image). AI extracts Company Name (EN/AR), License No, Authority, Emirate &amp; Address.
                      </p>
                    </div>

                    {tradeScanSuccess && (
                      <div className="my-2 p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" />
                        <span className="leading-snug">{tradeScanSuccess}</span>
                      </div>
                    )}

                    {tradeScanError && (
                      <div className="my-2 p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                        <span className="leading-snug">{tradeScanError}</span>
                      </div>
                    )}

                    <div className="mt-3">
                      <input
                        ref={tradeLicenseInputRef}
                        type="file"
                        accept="application/pdf,image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={e => {
                          const file = e.target.files?.[0];
                          if (file) handleOnboardingDocUpload(file, 'TRADE_LICENSE');
                          e.target.value = '';
                        }}
                      />

                      {tradeLicenseDoc ? (
                        <div className="p-2.5 rounded-xl bg-slate-900 border border-white/10 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 overflow-hidden">
                            <FileText className="w-4 h-4 text-orange-400 shrink-0" />
                            <span className="text-xs font-medium text-white truncate font-mono">
                              {tradeLicenseDoc.fileName}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => tradeLicenseInputRef.current?.click()}
                            disabled={scanningDoc !== null}
                            className="text-xs font-semibold text-orange-400 hover:text-orange-300 shrink-0"
                          >
                            Replace
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => tradeLicenseInputRef.current?.click()}
                          disabled={scanningDoc !== null}
                          className="w-full py-2.5 bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/30 text-orange-300 rounded-xl font-semibold text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                        >
                          {scanningDoc === 'TRADE_LICENSE' ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin text-orange-400" />
                              <span>Reading Trade License with AI…</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-4 h-4" />
                              <span>Upload Trade License</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Card 2: VAT Certificate */}
                  <div className="bg-gradient-to-br from-blue-500/10 via-indigo-500/5 to-slate-800/80 border-2 border-dashed border-blue-500/30 hover:border-blue-500/60 transition-all rounded-2xl p-4 flex flex-col justify-between">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-blue-400 uppercase tracking-wider flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5" /> Attach VAT Certificate
                        </span>
                        <span className="text-[10px] font-semibold bg-blue-500/20 text-blue-300 px-2 py-0.5 rounded-full border border-blue-500/30">
                          AI Autofill
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Upload UAE FTA VAT Registration Certificate. AI extracts your 15-digit Tax Registration Number (TRN) &amp; legal entity details.
                      </p>
                    </div>

                    {vatScanSuccess && (
                      <div className="my-2 p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" />
                        <span className="leading-snug">{vatScanSuccess}</span>
                      </div>
                    )}

                    {vatScanError && (
                      <div className="my-2 p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                        <span className="leading-snug">{vatScanError}</span>
                      </div>
                    )}

                    <div className="mt-3">
                      <input
                        ref={vatCertInputRef}
                        type="file"
                        accept="application/pdf,image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={e => {
                          const file = e.target.files?.[0];
                          if (file) handleOnboardingDocUpload(file, 'VAT_CERTIFICATE');
                          e.target.value = '';
                        }}
                      />

                      {vatCertDoc ? (
                        <div className="p-2.5 rounded-xl bg-slate-900 border border-white/10 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 overflow-hidden">
                            <FileText className="w-4 h-4 text-blue-400 shrink-0" />
                            <span className="text-xs font-medium text-white truncate font-mono">
                              {vatCertDoc.fileName}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => vatCertInputRef.current?.click()}
                            disabled={scanningDoc !== null}
                            className="text-xs font-semibold text-blue-400 hover:text-blue-300 shrink-0"
                          >
                            Replace
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => vatCertInputRef.current?.click()}
                          disabled={scanningDoc !== null}
                          className="w-full py-2.5 bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-blue-300 rounded-xl font-semibold text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                        >
                          {scanningDoc === 'VAT_CERTIFICATE' ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                              <span>Reading VAT Certificate with AI…</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-4 h-4" />
                              <span>Upload VAT Certificate</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Company Name (English) <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      value={form.companyName}
                      onChange={e => update('companyName', e.target.value)}
                      placeholder="Acme Transport LLC"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Company Name (Arabic / الاسم التجاري)
                    </label>
                    <input
                      type="text"
                      dir="rtl"
                      value={form.arabicName}
                      onChange={e => update('arabicName', e.target.value)}
                      placeholder="شركة أكمي للنقل ذ.م.م"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  {/* Domain — locked if pre-verified */}
                  <div className="md:col-span-2">
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Business Domain <span className="text-red-400">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        value={form.domain}
                        onChange={e => !preVerified && update('domain', e.target.value.toLowerCase().trim())}
                        readOnly={preVerified}
                        placeholder="acmetransport.com"
                        className={`w-full px-4 py-2.5 border rounded-xl text-white placeholder-slate-500 focus:outline-none transition-colors ${
                          preVerified
                            ? 'bg-emerald-950/30 border-emerald-500/40 cursor-default'
                            : 'bg-slate-800 border-white/10 focus:border-blue-500'
                        }`}
                      />
                      {preVerified && (
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs bg-emerald-600 text-white px-2 py-0.5 rounded-full font-medium">
                          ✓ Verified
                        </span>
                      )}
                    </div>
                    {!preVerified && (
                      <p className="mt-1.5 text-xs text-slate-500">Use your company&apos;s domain, not gmail/yahoo</p>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Trade License Number (CRN)
                    </label>
                    <input
                      type="text"
                      value={form.tradeLicenseNo}
                      onChange={e => update('tradeLicenseNo', e.target.value)}
                      placeholder="CN-1234567"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Issuing Authority
                    </label>
                    <input
                      type="text"
                      value={form.tradeLicenseAuthority}
                      onChange={e => update('tradeLicenseAuthority', e.target.value)}
                      placeholder="DED Dubai / ADDED Abu Dhabi / DMCC"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Tax Registration Number (TRN — 15 digits)
                    </label>
                    <input
                      type="text"
                      value={form.trn}
                      onChange={e => update('trn', e.target.value)}
                      placeholder="100123456700003"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white font-mono placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">Contact Phone</label>
                    <input
                      type="tel"
                      value={form.contactPhone}
                      onChange={e => update('contactPhone', e.target.value)}
                      placeholder="+971 50 000 0000"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">Country</label>
                    <select
                      value={form.country}
                      onChange={e => update('country', e.target.value)}
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white focus:outline-none focus:border-blue-500 transition-colors"
                    >
                      <option value="UAE">United Arab Emirates</option>
                      <option value="SAU">Saudi Arabia</option>
                      <option value="QAT">Qatar</option>
                      <option value="KWT">Kuwait</option>
                      <option value="BHR">Bahrain</option>
                      <option value="OMN">Oman</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">Emirate / City</label>
                    <input
                      type="text"
                      value={form.emirate}
                      onChange={e => update('emirate', e.target.value)}
                      placeholder="Dubai"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Registered Address
                    </label>
                    <input
                      type="text"
                      value={form.address}
                      onChange={e => update('address', e.target.value)}
                      placeholder="Sheikh Zayed Road, Business Bay, Dubai"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* ── Step 2: Admin Account ────────────────────────────────────── */}
            {step === 2 && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-2xl font-bold text-white">Admin Account</h2>
                  <p className="text-slate-400 mt-1 text-sm">This account will have full administrative access</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      First Name <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      value={form.adminFirstName}
                      onChange={e => update('adminFirstName', e.target.value)}
                      placeholder="John"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Last Name <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      value={form.adminLastName}
                      onChange={e => update('adminLastName', e.target.value)}
                      placeholder="Smith"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Work Email <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="email"
                      value={form.contactEmail}
                      onChange={e => { update('contactEmail', e.target.value); setEmailError(null); }}
                      onBlur={validateEmail}
                      placeholder={form.domain ? `admin@${form.domain}` : 'admin@yourcompany.com'}
                      className={`w-full px-4 py-2.5 bg-slate-800 border rounded-xl text-white placeholder-slate-500 focus:outline-none transition-colors ${
                        emailError ? 'border-red-500' : 'border-white/10 focus:border-blue-500'
                      }`}
                    />
                    {emailError && <p className="mt-1.5 text-xs text-red-400">{emailError}</p>}
                    {form.domain && !emailError && (
                      <p className="mt-1.5 text-xs text-slate-500">Must use your domain: @{form.domain}</p>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Password <span className="text-red-400">*</span>
                    </label>
                    <PasswordInput
                      value={form.adminPassword}
                      onChange={e => update('adminPassword', e.target.value)}
                      placeholder="Min. 8 characters"
                      className="w-full px-4 py-2.5 bg-slate-800 border border-white/10 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors"
                    />
                    {form.adminPassword && (
                      <div className="mt-2 flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-slate-700 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${pwStrength.color}`}
                            style={{ width: `${(pwStrength.score / 5) * 100}%` }}
                          />
                        </div>
                        <span className="text-xs text-slate-400">{pwStrength.label}</span>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-300 mb-1.5">
                      Confirm Password <span className="text-red-400">*</span>
                    </label>
                    <PasswordInput
                      value={form.confirmPassword}
                      onChange={e => update('confirmPassword', e.target.value)}
                      placeholder="Repeat password"
                      className={`w-full px-4 py-2.5 bg-slate-800 border rounded-xl text-white placeholder-slate-500 focus:outline-none transition-colors ${
                        form.confirmPassword && form.adminPassword !== form.confirmPassword
                          ? 'border-red-500'
                          : 'border-white/10 focus:border-blue-500'
                      }`}
                    />
                    {form.confirmPassword && form.adminPassword !== form.confirmPassword && (
                      <p className="mt-1.5 text-xs text-red-400">Passwords do not match</p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ── Step 3: Edition Selection (A / B / C / All-in-One) ──────── */}
            {step === 3 && (
              <EditionSelectionStep
                editionId={form.editionId}
                selectedModules={form.selectedModules}
                onSelectEdition={handleSelectEdition}
                onChangeModules={(mods) => update('selectedModules', mods)}
              />
            )}

            {/* ── Step 4: Departments & Sites CSV Import ──────────────────── */}
            {step === 4 && (
              <DepartmentsSitesCsvStep
                editionId={form.editionId}
                departments={departments}
                sites={sites}
                onChangeDepartments={(rows) => {
                  setDepartmentsCustomized(true);
                  setDepartments(rows);
                }}
                onChangeSites={setSites}
              />
            )}

            {/* ── Step 5: Invite Staff & Customers ────────────────────────── */}
            {step === 5 && (
              <InviteTeamCustomersStep
                editionId={form.editionId}
                companyDomain={form.domain}
                departments={departments}
                sites={sites}
                staffInvites={staffInvites}
                customerInvites={customerInvites}
                onChangeStaffInvites={setStaffInvites}
                onChangeCustomerInvites={setCustomerInvites}
              />
            )}

            {/* ── Step 6: Stripe AED / USD Subscription Checkout ──────────── */}
            {step === 6 && (
              <StripeBillingStep
                companyName={form.companyName}
                domain={form.domain}
                trn={form.trn}
                editionId={form.editionId}
                selectedModulesCount={form.selectedModules.length}
                departmentsCount={departments.length}
                sitesCount={sites.length}
                staffInvitesCount={staffInvites.length}
                customerInvitesCount={customerInvites.length}
                preVerified={preVerified}
                contactEmail={form.contactEmail}
                plan={form.plan}
                currency={form.billingCurrency}
                stripeAvailability={stripeAvailability}
                onChangePlan={(plan) => update('plan', plan)}
                onChangeCurrency={(cur) => update('billingCurrency', cur)}
              />
            )}

            {/* Navigation buttons */}
            {step > 0 && (
              <div className="flex items-center justify-between mt-8 pt-6 border-t border-white/10">
                <button
                  type="button"
                  onClick={goBack}
                  className="px-6 py-2.5 text-slate-400 hover:text-white transition-colors"
                >
                  Back
                </button>

                <div className="flex items-center gap-2">
                  {step < 6 ? (
                    <button
                      type="button"
                      onClick={goNext}
                      className="px-8 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl transition-colors"
                    >
                      {step === 4 || step === 5 ? 'Continue →' : 'Next'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSubmit}
                      disabled={loading || checkoutRedirecting}
                      className="px-8 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold rounded-xl transition-colors flex items-center gap-2"
                    >
                      {loading || checkoutRedirecting ? (
                        <>
                          <Loader2 className="animate-spin w-4 h-4" />
                          {checkoutRedirecting
                            ? `Redirecting to Stripe (${form.billingCurrency.toUpperCase()})…`
                            : 'Provisioning Workspace…'}
                        </>
                      ) : form.plan !== 'TRIAL' &&
                        stripeAvailability?.configured &&
                        stripeAvailability.prices?.[form.plan]?.[form.billingCurrency] ? (
                        <>
                          <CreditCard className="w-4 h-4" />
                          Launch &amp; Pay with Stripe ({form.billingCurrency.toUpperCase()})
                        </>
                      ) : (
                        'Launch 14-Day Free Trial →'
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
