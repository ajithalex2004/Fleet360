'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { usePermissions } from '@/contexts/PermissionContext';
import { useLanguage } from '@/contexts/LanguageContext';
import UserSwitcher from '@/components/UserSwitcher';
import BranchSelector from '@/components/BranchSelector';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import ThemeToggle from '@/components/ThemeToggle';
import PushNotificationToggle from '@/components/PushNotificationToggle';
import { ArrowLeft, LayoutGrid } from 'lucide-react';
import { BACK_BUTTON } from '@/lib/ui/toggle';

interface Props {
  moduleName: string;
  moduleIcon?: React.ReactNode;
  accentColor?: string;
}

/**
 * Same hydration-safety trick as PlatformSessionSlot: render a stable
 * placeholder on SSR + first client render, then swap to UserSwitcher /
 * "Not signed in" once PermissionProvider has read localStorage.
 */
function SessionSlotPlaceholder() {
  return <div className="w-32 h-9 rounded-xl bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] animate-pulse" />;
}

function AuthSlot() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const { isAuthenticated } = usePermissions();
  const { tLabel } = useLanguage();

  if (!mounted) return <SessionSlotPlaceholder />;
  if (isAuthenticated) return <UserSwitcher />;
  return (
    <Link
      href="/platform"
      className="text-xs px-3 py-1.5 rounded-full bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors"
    >
      {tLabel('Not signed in')}
    </Link>
  );
}

export default function PlatformHomeBar({
  moduleName,
  moduleIcon = 'M',
  accentColor = 'from-blue-500 to-indigo-600',
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const { tenant } = usePermissions();
  const { tLabel } = useLanguage();

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
      return;
    }
    const segments = (pathname || '').split('/').filter(Boolean);
    if (segments.length > 1) {
      router.push('/' + segments.slice(0, -1).join('/'));
    } else {
      router.push('/platform');
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-2 sm:px-4 py-2 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] relative z-50 backdrop-blur-md flex-shrink-0 transition-colors">
      {/* Left: Back button + FLEET360 platform home */}
      <div className="flex flex-shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={handleBack}
          title={tLabel('Go Back')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--bg-surface-hover)] hover:bg-[var(--bg-main)] text-[var(--text-main)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] shadow-sm px-2.5 py-1.5 text-xs font-semibold transition-all cursor-pointer group"
        >
          <ArrowLeft className="w-3.5 h-3.5 flex-shrink-0 group-hover:-translate-x-0.5 rtl:group-hover:translate-x-0.5 rtl:rotate-180 transition-transform" />
          <span className="hidden sm:inline whitespace-nowrap">{tLabel('Back')}</span>
        </button>

        <Link
          href="/platform"
          className={`${BACK_BUTTON} group min-w-0 tracking-wide`}
        >
          <LayoutGrid className="w-3.5 h-3.5 flex-shrink-0 transition-transform" />
          <span className="hidden lg:inline whitespace-nowrap">FLEET360</span>
          <span className="hidden sm:inline lg:hidden">{tLabel('Home')}</span>
        </Link>
      </div>

      {/* Centre: current module breadcrumb. Narrow screens keep just the
          badge; the tenant crumb only shows when there is room, since the
          tenant switcher on the right already names the tenant. */}
      <div className="hidden sm:flex min-w-0 flex-1 items-center gap-2 sm:mx-2">
        <div
          className={`w-6 h-6 rounded-lg bg-gradient-to-br ${accentColor} flex items-center justify-center text-white text-xs font-extrabold flex-shrink-0 shadow-md`}
        >
          {moduleIcon}
        </div>
        <span className="text-[var(--text-faint)] text-xs hidden md:inline">/</span>
        <span className="hidden md:inline min-w-0 truncate text-[var(--text-main)] text-sm font-bold tracking-tight whitespace-nowrap" title={tLabel(moduleName)}>{tLabel(moduleName)}</span>
        {tenant && (
          <>
            <span className="text-[var(--text-faint)] text-xs hidden 2xl:inline">/</span>
            <span className="min-w-0 shrink-[10] text-[var(--text-faint)] text-xs font-medium hidden 2xl:inline truncate max-w-48">{tLabel(tenant.name)}</span>
          </>
        )}
      </div>

      {/* Right: push alerts + theme + language switcher + branch selector + user switcher */}
      {/* Below xl the theme and language toggles drop their text labels and
          keep only the icon / flag, so the tenant switcher stays on screen. */}
      <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2 min-w-0 sm:flex-shrink-0">
        <PushNotificationToggle />
        <div className="hidden sm:block [&_button_span]:hidden xl:[&_button_span]:inline">
          <ThemeToggle />
        </div>
        <div className="[&_button_span:last-child]:hidden xl:[&_button_span:last-child]:inline">
          <LanguageSwitcher />
        </div>
        <BranchSelector compact />
        <AuthSlot />
      </div>
    </div>
  );
}
