'use client';

/**
 * src/components/auth/MobileAppLoginView.tsx
 *
 * Dedicated native-feeling Mobile Sign-In screen rendered on `/login` whenever
 * the caller arrives from the Field Technician App (`/login?next=%2Ftechnician-app`)
 * or Driver App (`/login?next=%2Fdriver-app`) — eliminating desktop web chrome
 * ("Fleet Management Platform", SSO, org creation) and providing first-class
 * 1-tap Biometric Login (Android BiometricPrompt / WebAuthn Face ID & Touch ID).
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Loader2,
  ShieldCheck,
  Truck,
  Wrench,
} from 'lucide-react';
import { setClientSession, setClientSessionSnapshot } from '@/lib/client-session';
import { resolveSafePostLoginPath } from '@/lib/auth/post-login-redirect';
import { triggerAutoEnableMobilePushOnce } from '@/lib/push/auto-enable';
import {
  authenticateWithBiometric,
  detectBiometricCapability,
  getLocalBiometricHint,
  getRememberedEmail,
  saveRememberedEmail,
  type BiometricAuthUserPayload,
  type BiometricCapability,
  type BiometricSurface,
  type LocalBiometricHint,
} from '@/lib/auth/biometric-client';

type TechLang = 'en' | 'ar' | 'ur';
type DriverLang = 'en' | 'ar' | 'hi';
type MobileLang = TechLang | DriverLang;

interface CopySet {
  title: string;
  subtitle: string;
  badge: string;
  emailLabel: string;
  emailPlaceholder: string;
  passwordLabel: string;
  signInBtn: string;
  signingIn: string;
  biometricHeroBtn: string;
  biometricAltBtn: string;
  biometricVerifying: string;
  biometricSub: string;
  orDivider: string;
  mfaTitle: string;
  mfaHint: string;
  recoveryHint: string;
  verifyBtn: string;
  useRecovery: string;
  useAuthenticator: string;
  backBtn: string;
  forgotPw: string;
  footer: string;
}

const TECH_COPY: Record<TechLang, CopySet> = {
  en: {
    title: 'Field Technician',
    subtitle: 'Offline-first mobile work orders, checklists & e-Sign FSR',
    badge: 'Field Service Mobile',
    emailLabel: 'Technician Email or ID',
    emailPlaceholder: 'alex@exlsolutions.ae',
    passwordLabel: 'Password',
    signInBtn: 'Sign In',
    signingIn: 'Signing in…',
    biometricHeroBtn: 'Sign In with Fingerprint / Face ID',
    biometricAltBtn: 'Use Fingerprint / Face ID',
    biometricVerifying: 'Verifying biometric…',
    biometricSub: 'Quick hardware-verified unlock',
    orDivider: 'or sign in with password',
    mfaTitle: 'Two-Factor Verification',
    mfaHint: 'Enter the 6-digit code from your authenticator app.',
    recoveryHint: 'Enter one of your backup recovery codes.',
    verifyBtn: 'Verify & Continue',
    useRecovery: 'Use recovery code',
    useAuthenticator: 'Use authenticator app',
    backBtn: 'Back',
    forgotPw: 'Forgot password?',
    footer: 'Fleet360 Field Service · Secure Mobile Access',
  },
  ar: {
    title: 'فني الصيانة الميداني',
    subtitle: 'أوامر العمل وقوائم الفحص وتقارير الخدمة الميدانية',
    badge: 'تطبيق الفني الميداني',
    emailLabel: 'البريد الإلكتروني أو رقم الموظف',
    emailPlaceholder: 'alex@exlsolutions.ae',
    passwordLabel: 'كلمة المرور',
    signInBtn: 'تسجيل الدخول',
    signingIn: 'جارٍ تسجيل الدخول…',
    biometricHeroBtn: 'الدخول بالبصمة أو الوجه',
    biometricAltBtn: 'استخدام البصمة / الوجه',
    biometricVerifying: 'جارٍ التحقق من البصمة…',
    biometricSub: 'فتح سريع وآمن عبر بصمة الجهاز',
    orDivider: 'أو الدخول بكلمة المرور',
    mfaTitle: 'التحقق الثنائي',
    mfaHint: 'أدخل الرمز المكون من 6 أرقام من تطبيق المصادقة.',
    recoveryHint: 'أدخل أحد رموز الاسترداد الاحتياطية.',
    verifyBtn: 'تحقق ومتابعة',
    useRecovery: 'استخدام رمز الاسترداد',
    useAuthenticator: 'استخدام تطبيق المصادقة',
    backBtn: 'رجوع',
    forgotPw: 'نسيت كلمة المرور؟',
    footer: 'Fleet360 للخدمات الميدانية · دخول آمن',
  },
  ur: {
    title: 'فیلڈ ٹیکنیشن',
    subtitle: 'ورک آرڈرز، چیک لسٹ اور فیلڈ سروس رپورٹس',
    badge: 'فیلڈ سروس موبائل',
    emailLabel: 'ٹیکنیشن ای میل یا آئی ڈی',
    emailPlaceholder: 'alex@exlsolutions.ae',
    passwordLabel: 'پاس ورڈ',
    signInBtn: 'سائن ان کریں',
    signingIn: 'سائن ان ہو رہا ہے…',
    biometricHeroBtn: 'فنگر پرنٹ / فیس آئی ڈی سے لاگ ان',
    biometricAltBtn: 'فنگر پرنٹ / فیس آئی ڈی استعمال کریں',
    biometricVerifying: 'بایومیٹرک تصدیق ہو رہی ہے…',
    biometricSub: 'محفوظ اور تیز ڈیوائس ان لاک',
    orDivider: 'یا پاس ورڈ سے سائن ان کریں',
    mfaTitle: 'دو مرحلہ تصدیق',
    mfaHint: 'اپنی آتھنٹیکیٹر ایپ سے 6 ہندسوں کا کوڈ درج کریں۔',
    recoveryHint: 'اپنا ریکوری کوڈ درج کریں۔',
    verifyBtn: 'تصدیق کریں اور جاری رکھیں',
    useRecovery: 'ریکوری کوڈ استعمال کریں',
    useAuthenticator: 'آتھنٹیکیٹر کوڈ استعمال کریں',
    backBtn: 'واپس',
    forgotPw: 'پاس ورڈ بھول گئے؟',
    footer: 'Fleet360 فیلڈ سروس · محفوظ موبائل رسائی',
  },
};

const DRIVER_COPY: Record<DriverLang, CopySet> = {
  en: {
    title: 'Fleet360 Driver',
    subtitle: 'LogiXL-Connect port drayage, GPS & shift dispatch',
    badge: 'Driver Mobile App',
    emailLabel: 'Driver Email or Employee ID',
    emailPlaceholder: 'driver@company.ae',
    passwordLabel: 'Password',
    signInBtn: 'Sign In',
    signingIn: 'Signing in…',
    biometricHeroBtn: 'Sign In with Fingerprint / Face ID',
    biometricAltBtn: 'Use Fingerprint / Face ID',
    biometricVerifying: 'Verifying biometric…',
    biometricSub: 'Quick hardware-verified unlock',
    orDivider: 'or sign in with password',
    mfaTitle: 'Two-Factor Verification',
    mfaHint: 'Enter the 6-digit code from your authenticator app.',
    recoveryHint: 'Enter one of your backup recovery codes.',
    verifyBtn: 'Verify & Continue',
    useRecovery: 'Use recovery code',
    useAuthenticator: 'Use authenticator app',
    backBtn: 'Back',
    forgotPw: 'Forgot password?',
    footer: 'Fleet360 Driver · Secure Mobile Access',
  },
  ar: {
    title: 'سائق Fleet360',
    subtitle: 'نقل الحاويات والموانئ والتتبع المباشر',
    badge: 'تطبيق السائق',
    emailLabel: 'البريد الإلكتروني أو رقم السائق',
    emailPlaceholder: 'driver@company.ae',
    passwordLabel: 'كلمة المرور',
    signInBtn: 'تسجيل الدخول',
    signingIn: 'جارٍ تسجيل الدخول…',
    biometricHeroBtn: 'الدخول بالبصمة أو الوجه',
    biometricAltBtn: 'استخدام البصمة / الوجه',
    biometricVerifying: 'جارٍ التحقق من البصمة…',
    biometricSub: 'فتح سريع وآمن عبر بصمة الجهاز',
    orDivider: 'أو الدخول بكلمة المرور',
    mfaTitle: 'التحقق الثنائي',
    mfaHint: 'أدخل الرمز المكون من 6 أرقام من تطبيق المصادقة.',
    recoveryHint: 'أدخل أحد رموز الاسترداد الاحتياطية.',
    verifyBtn: 'تحقق ومتابعة',
    useRecovery: 'استخدام رمز الاسترداد',
    useAuthenticator: 'استخدام تطبيق المصادقة',
    backBtn: 'رجوع',
    forgotPw: 'نسيت كلمة المرور؟',
    footer: 'Fleet360 للسائقين · دخول آمن',
  },
  hi: {
    title: 'Fleet360 ड्राइवर',
    subtitle: 'कंटेनर ड्रेएज, लाइव GPS और शिफ्ट डिस्पैच',
    badge: 'ड्राइवर मोबाइल ऐप',
    emailLabel: 'ड्राइवर ईमेल या आईडी',
    emailPlaceholder: 'driver@company.ae',
    passwordLabel: 'पासवर्ड',
    signInBtn: 'साइन इन करें',
    signingIn: 'साइन इन हो रहा है…',
    biometricHeroBtn: 'फिंगरप्रिंट / फेस आईडी से साइन इन',
    biometricAltBtn: 'फिंगरप्रिंट / फेस आईडी उपयोग करें',
    biometricVerifying: 'बायोमेट्रिक सत्यापन हो रहा है…',
    biometricSub: 'सुरक्षित डिवाइस अनलॉक',
    orDivider: 'या पासवर्ड से साइन इन करें',
    mfaTitle: 'टू-फैक्टर सत्यापन',
    mfaHint: 'अपने ऑथेंटिकेटर ऐप से 6 अंकों का कोड दर्ज करें।',
    recoveryHint: 'अपना रिकवरी कोड दर्ज करें।',
    verifyBtn: 'सत्यापित करें और जारी रखें',
    useRecovery: 'रिकवरी कोड उपयोग करें',
    useAuthenticator: 'ऑथेंटिकेटर कोड उपयोग करें',
    backBtn: 'वापस',
    forgotPw: 'पासवर्ड भूल गए?',
    footer: 'Fleet360 ड्राइवर · सुरक्षित मोबाइल एक्सेस',
  },
};

export interface MobileAppLoginViewProps {
  surface: BiometricSurface;
  nextPath: string | null;
  initialError?: string | null;
}

export default function MobileAppLoginView({
  surface,
  nextPath,
  initialError = null,
}: MobileAppLoginViewProps) {
  const isTech = surface === 'technician';

  const [lang, setLang] = useState<MobileLang>('en');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [bioLoading, setBioLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const [mfaStep, setMfaStep] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);

  const [bioCap, setBioCap] = useState<BiometricCapability>({
    available: false,
    mode: 'none',
    label: '',
  });
  const [bioHint, setBioHint] = useState<LocalBiometricHint | null>(null);

  useEffect(() => {
    if (initialError) setError(initialError);
  }, [initialError]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem('fleet360_app_mode', surface);
      const savedLang = localStorage.getItem(
        isTech ? 'fleet360_tech_lang' : 'fleet360_mobile_lang',
      );
      if (isTech && (savedLang === 'en' || savedLang === 'ar' || savedLang === 'ur')) {
        setLang(savedLang);
      } else if (!isTech && (savedLang === 'en' || savedLang === 'ar' || savedLang === 'hi')) {
        setLang(savedLang);
      }
      const remembered = getRememberedEmail(surface);
      if (remembered) setEmail(remembered);
      const hint = getLocalBiometricHint(surface);
      if (hint) setBioHint(hint);
    } catch {
      // ignore storage errors
    }

    let cancelled = false;
    void detectBiometricCapability().then((cap) => {
      if (!cancelled) setBioCap(cap);
    });
    return () => {
      cancelled = true;
    };
  }, [surface, isTech]);

  const changeLang = (nextLang: MobileLang) => {
    setLang(nextLang);
    try {
      localStorage.setItem(isTech ? 'fleet360_tech_lang' : 'fleet360_mobile_lang', nextLang);
    } catch {
      // ignore
    }
  };

  const completeLoginSession = useCallback(
    async (data: BiometricAuthUserPayload | Record<string, unknown>, enteredEmail: string) => {
      const payload = data as BiometricAuthUserPayload;
      if (payload.user && payload.tenant) {
        setClientSession(payload.user.id, payload.tenant.id, payload.backendToken ?? undefined);
        setClientSessionSnapshot({
          user: {
            id: payload.user.id,
            username: payload.user.username ?? payload.user.email ?? enteredEmail,
            email: payload.user.email ?? enteredEmail,
            firstName: payload.user.firstName ?? null,
            lastName: payload.user.lastName ?? null,
            roleCode: payload.user.roleCode ?? (isTech ? 'FIELD_TECHNICIAN' : 'DRIVER'),
            roleName: payload.user.roleName ?? (isTech ? 'Field Technician' : 'Driver'),
          },
          tenant: {
            id: payload.tenant.id,
            name: payload.tenant.name,
            code: payload.tenant.code ?? '',
            plan: payload.tenant.plan ?? 'TRIAL',
            enabledModules: Array.isArray(payload.tenant.enabledModules)
              ? payload.tenant.enabledModules
              : [],
          },
          permissions: Array.isArray(payload.permissions) ? payload.permissions : [],
        });
      }

      if (typeof window !== 'undefined') {
        try {
          if (payload.backendToken) {
            localStorage.setItem('xl_backend_token', payload.backendToken);
          } else {
            localStorage.removeItem('xl_backend_token');
          }
          localStorage.setItem('fleet360_app_mode', surface);
          const resolvedEmail = payload.user?.email || enteredEmail;
          if (resolvedEmail) saveRememberedEmail(surface, resolvedEmail);

          const activeSessionToken =
            (!isTech ? payload.driverSessionToken : null) || payload.sessionToken || '';
          if (activeSessionToken) {
            localStorage.setItem('fleet360_session_token', activeSessionToken);
          }

          const displayName =
            [payload.user?.firstName, payload.user?.lastName].filter(Boolean).join(' ').trim() ||
            payload.user?.username ||
            resolvedEmail;
          const w = window as unknown as {
            Fleet360Android?: {
              syncTechnicianSession?: (t: string, h: string, techId: string, name: string) => void;
              syncAuthSession?: (t: string, h: string, name: string) => void;
              getFcmToken?: () => string;
            };
          };
          const apiOrigin = window.location.origin;
          if (activeSessionToken && w.Fleet360Android) {
            if (isTech) {
              w.Fleet360Android.syncTechnicianSession?.(
                activeSessionToken,
                apiOrigin,
                localStorage.getItem('fleet360_tech_id') || '',
                displayName,
              );
            } else {
              w.Fleet360Android.syncAuthSession?.(activeSessionToken, apiOrigin, displayName);
            }
          }

          if (!isTech) {
            localStorage.setItem('fleet360_driver_authenticated', 'true');
            localStorage.setItem('fleet360_driver_tracking_active', 'true');
            localStorage.setItem('fleet360_driver_email', resolvedEmail);
            localStorage.setItem('fleet360_driver_name', displayName);
            window.dispatchEvent(new Event('fleet360_vehicle_changed'));

            // Ensure Driver is immediately Online on server even before redirect completes
            const driverHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
            if (activeSessionToken) {
              driverHeaders.Authorization = `Bearer ${activeSessionToken}`;
            }
            void fetch('/api/driver/jobs/DRIVER_TELEMETRY/status', {
              method: 'POST',
              credentials: 'include',
              headers: driverHeaders,
              body: JSON.stringify({
                action: 'DRIVER_LOGIN',
                driverName: displayName,
              }),
              keepalive: true,
            }).catch(() => {});
          }

          triggerAutoEnableMobilePushOnce({
            appSurface: isTech ? 'TECHNICIAN_APK' : 'DRIVER_APK',
            technicianId: isTech ? localStorage.getItem('fleet360_tech_id') || undefined : undefined,
            bearerToken: activeSessionToken || null,
            deviceLabel: `${isTech ? 'Technician' : 'Driver'} App (${displayName})`,
          });
        } catch {
          // Non-fatal local persistence error
        }
      }

      const fallbackDest = isTech ? '/technician-app' : '/driver-app';
      const destination = resolveSafePostLoginPath(nextPath || fallbackDest, payload.user?.roleCode);
      window.location.assign(destination);
    },
    [isTech, nextPath, surface],
  );

  const submitPassword = useCallback(
    async (overrides?: { mfaCode?: string; recoveryCode?: string }) => {
      setError(null);
      setLoading(true);
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            email: email.trim(),
            password,
            ...(overrides?.mfaCode ? { mfaCode: overrides.mfaCode } : {}),
            ...(overrides?.recoveryCode ? { recoveryCode: overrides.recoveryCode } : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;

        if (!res.ok) {
          if (data.mfaRequired) {
            setMfaStep(true);
            if (!overrides?.mfaCode && !overrides?.recoveryCode) {
              setError(null);
            } else {
              setError(String(data.message ?? 'Invalid verification code.'));
            }
            return;
          }
          setError(String(data.message ?? 'Invalid email or password.'));
          return;
        }

        await completeLoginSession(data, email.trim());
      } catch {
        setError('Network error. Please check your internet connection and try again.');
      } finally {
        setLoading(false);
      }
    },
    [email, password, completeLoginSession],
  );

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Please enter your email/ID and password.');
      return;
    }
    await submitPassword();
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (useRecovery) {
      if (!/^(?:[a-f0-9]{10}|[a-f0-9]{5})-[a-f0-9]{5}$/i.test(mfaCode.trim())) {
        setError('Recovery code format is xxxxxxxxxx-xxxxx.');
        return;
      }
      await submitPassword({ recoveryCode: mfaCode.trim() });
    } else {
      if (!/^\d{6}$/.test(mfaCode)) {
        setError('Enter the 6-digit code from your authenticator app.');
        return;
      }
      await submitPassword({ mfaCode });
    }
  };

  const handleBiometricSignIn = async (explicitIdent?: string) => {
    const targetIdent = (explicitIdent || email || bioHint?.email || '').trim();
    if (!targetIdent) {
      setError('Enter your email or employee ID above, then tap Fingerprint / Face ID.');
      return;
    }
    setError(null);
    setBioLoading(true);
    try {
      const payload = await authenticateWithBiometric({
        surface,
        username: targetIdent,
      });
      await completeLoginSession(payload, targetIdent);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Biometric verification failed.');
    } finally {
      setBioLoading(false);
    }
  };

  const copy: CopySet = isTech
    ? TECH_COPY[(lang as TechLang) in TECH_COPY ? (lang as TechLang) : 'en']
    : DRIVER_COPY[(lang as DriverLang) in DRIVER_COPY ? (lang as DriverLang) : 'en'];

  const isRtl = lang === 'ar' || lang === 'ur';
  const hasEnrolledHint = Boolean(bioCap.available && bioHint?.email);

  const accent = isTech
    ? {
        glow: 'from-emerald-500/20 via-teal-500/10 to-transparent',
        emblem: 'from-emerald-500 to-teal-600 shadow-emerald-600/35',
        badgeText: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10',
        activeLang: 'bg-emerald-600 text-white shadow-sm',
        bioBtn:
          'from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 shadow-emerald-600/30',
        primaryBtn: 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/25',
        focusBorder: 'focus:border-emerald-500',
        accentText: 'text-emerald-400',
      }
    : {
        glow: 'from-violet-500/20 via-indigo-500/10 to-transparent',
        emblem: 'from-violet-600 to-indigo-600 shadow-violet-600/35',
        badgeText: 'text-violet-300 border-violet-500/30 bg-violet-500/10',
        activeLang: 'bg-violet-600 text-white shadow-sm',
        bioBtn:
          'from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 shadow-violet-600/30',
        primaryBtn: 'bg-violet-600 hover:bg-violet-500 shadow-violet-600/25',
        focusBorder: 'focus:border-violet-500',
        accentText: 'text-violet-400',
      };

  const langChoices: Array<{ key: MobileLang; label: string }> = isTech
    ? [
        { key: 'en', label: 'English' },
        { key: 'ar', label: 'العربية' },
        { key: 'ur', label: 'اردو' },
      ]
    : [
        { key: 'en', label: 'English' },
        { key: 'ar', label: 'العربية' },
        { key: 'hi', label: 'हिन्दी' },
      ];

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="relative min-h-[100dvh] bg-slate-950 text-white flex flex-col justify-between overflow-x-hidden px-5 py-7"
    >
      {/* Subtle ambient top gradient */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b ${accent.glow}`}
      />

      {/* Top Header */}
      <header className="relative z-10 mx-auto w-full max-w-md text-center">
        <div className="mb-4 flex items-center justify-center">
          <div
            className={`flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br ${accent.emblem} shadow-xl`}
          >
            {isTech ? (
              <Wrench className="h-8 w-8 text-white" />
            ) : (
              <Truck className="h-8 w-8 text-white" />
            )}
          </div>
        </div>

        <div className="mb-2 flex items-center justify-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-[11px] font-bold tracking-wide ${accent.badgeText}`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {copy.badge}
          </span>
          {bioCap.available && (
            <span className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
              <Fingerprint className="h-3 w-3" />
              {bioCap.mode === 'native-android' ? 'Android Biometric' : 'Biometric Ready'}
            </span>
          )}
        </div>

        <h1 className="text-2xl font-black tracking-tight text-white">{copy.title}</h1>
        <p className="mt-1 text-xs font-medium text-slate-400">{copy.subtitle}</p>

        {/* Trilingual Switcher */}
        <div className="mx-auto mt-4 flex max-w-[280px] items-center gap-1 rounded-xl border border-white/10 bg-slate-900/90 p-1">
          {langChoices.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => changeLang(opt.key)}
              className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${
                lang === opt.key ? accent.activeLang : 'text-slate-400 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </header>

      {/* Main Auth Card */}
      <main className="relative z-10 mx-auto my-6 w-full max-w-md">
        <div className="rounded-3xl border border-white/10 bg-slate-900/90 p-6 shadow-2xl backdrop-blur-md space-y-5">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs font-medium text-rose-200"
            >
              {error}
            </div>
          )}

          {!mfaStep ? (
            <>
              {/* 1-Tap Biometric Hero Button (when enrolled on this device) */}
              {hasEnrolledHint && (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={bioLoading || loading}
                    onClick={() => void handleBiometricSignIn(bioHint?.email)}
                    className={`w-full rounded-2xl bg-gradient-to-r ${accent.bioBtn} px-4 py-4 text-white shadow-lg transition active:scale-[0.98] disabled:opacity-60`}
                  >
                    <div className="flex items-center justify-center gap-2.5 text-sm font-black">
                      {bioLoading ? (
                        <Loader2 className="h-5 w-5 animate-spin" />
                      ) : (
                        <Fingerprint className="h-5 w-5" />
                      )}
                      <span>{bioLoading ? copy.biometricVerifying : copy.biometricHeroBtn}</span>
                    </div>
                    <div className="mt-1 text-[11px] font-semibold text-white/85 truncate" dir="ltr">
                      {bioHint?.email} · {copy.biometricSub}
                    </div>
                  </button>

                  <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <span className="h-px flex-1 bg-white/10" />
                    <span>{copy.orDivider}</span>
                    <span className="h-px flex-1 bg-white/10" />
                  </div>
                </div>
              )}

              {/* Password Form */}
              <form onSubmit={handlePasswordSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="mobile-login-email"
                    className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-300"
                  >
                    <KeyRound className={`h-3.5 w-3.5 ${accent.accentText}`} />
                    {copy.emailLabel}
                  </label>
                  <input
                    id="mobile-login-email"
                    name="email"
                    type="text"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="username"
                    required
                    dir="ltr"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={copy.emailPlaceholder}
                    className={`w-full rounded-xl border border-white/15 bg-slate-950 px-4 py-3.5 text-sm font-semibold text-white placeholder-slate-500 focus:outline-none ${accent.focusBorder} text-left`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="mobile-login-password"
                    className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-300"
                  >
                    {copy.passwordLabel}
                  </label>
                  <div className="relative">
                    <input
                      id="mobile-login-password"
                      name="password"
                      type={showPw ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      dir="ltr"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className={`w-full rounded-xl border border-white/15 bg-slate-950 px-4 py-3.5 pe-12 text-sm font-semibold text-white placeholder-slate-500 focus:outline-none ${accent.focusBorder} text-left`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw((v) => !v)}
                      tabIndex={-1}
                      aria-label={showPw ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 end-0 flex items-center pe-3.5 text-slate-400 hover:text-white"
                    >
                      {showPw ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || bioLoading}
                  className={`w-full rounded-xl ${accent.primaryBtn} px-4 py-3.5 text-sm font-black text-white shadow-lg transition active:scale-[0.98] disabled:opacity-60 flex items-center justify-center gap-2`}
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {copy.signingIn}
                    </>
                  ) : (
                    copy.signInBtn
                  )}
                </button>

                {/* Biometric secondary CTA when hardware is supported but not locally hinted yet */}
                {bioCap.available && !hasEnrolledHint && (
                  <button
                    type="button"
                    disabled={bioLoading || loading}
                    onClick={() => void handleBiometricSignIn()}
                    className="w-full rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 px-4 py-3 text-xs font-bold text-slate-200 transition flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {bioLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Fingerprint className={`h-4 w-4 ${accent.accentText}`} />
                    )}
                    <span>{bioLoading ? copy.biometricVerifying : copy.biometricAltBtn}</span>
                  </button>
                )}

                <div className="pt-1 text-center">
                  <a
                    href="/forgot-password"
                    className="text-xs font-semibold text-slate-400 hover:text-white transition"
                  >
                    {copy.forgotPw}
                  </a>
                </div>
              </form>
            </>
          ) : (
            /* MFA Step */
            <form onSubmit={handleMfaSubmit} className="space-y-4">
              <div>
                <h2 className="text-lg font-black text-white">{copy.mfaTitle}</h2>
                <p className="mt-1 text-xs text-slate-400">
                  {useRecovery ? copy.recoveryHint : copy.mfaHint}
                </p>
              </div>

              <input
                value={mfaCode}
                onChange={(e) =>
                  setMfaCode(
                    useRecovery ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 6),
                  )
                }
                inputMode={useRecovery ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                autoFocus
                required
                dir="ltr"
                placeholder={useRecovery ? 'a3f9c-7e1b8' : '000000'}
                className={`w-full rounded-xl border border-white/15 bg-slate-950 px-4 py-4 text-center font-mono text-xl font-black tracking-[0.25em] text-white placeholder-slate-600 focus:outline-none ${accent.focusBorder}`}
              />

              <button
                type="submit"
                disabled={loading}
                className={`w-full rounded-xl ${accent.primaryBtn} px-4 py-3.5 text-sm font-black text-white shadow-lg transition disabled:opacity-60 flex items-center justify-center gap-2`}
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {copy.verifyBtn}
              </button>

              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery((v) => !v);
                    setMfaCode('');
                    setError(null);
                  }}
                  className="hover:text-white"
                >
                  {useRecovery ? copy.useAuthenticator : copy.useRecovery}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMfaStep(false);
                    setMfaCode('');
                    setUseRecovery(false);
                    setError(null);
                  }}
                  className="hover:text-white"
                >
                  ← {copy.backBtn}
                </button>
              </div>
            </form>
          )}
        </div>
      </main>

      {/* Footer */}
      <footer className="relative z-10 text-center text-[11px] font-semibold tracking-wide text-slate-500">
        {copy.footer}
      </footer>
    </div>
  );
}
