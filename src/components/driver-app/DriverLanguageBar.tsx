'use client';

import React, { useEffect, useState } from 'react';
import { useMobileI18n, type MobileLanguage } from '@/contexts/MobileLanguageContext';

const LANGUAGES: Array<{ code: MobileLanguage; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'ar', label: 'العربية' },
  { code: 'hi', label: 'हिन्दी' },
];

function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

/**
 * Language switcher shown at the top of every driver-app page (driver layout + the APK home page).
 * The choice is saved by MobileLanguageProvider, so it sticks across pages and app restarts.
 *
 * In the Android app the WebView draws edge-to-edge (targetSdk 35+), so the top of the page sits
 * under the system status bar; the bar adds top padding there so the buttons stay visible.
 */
export function DriverLanguageBar() {
  const { language, setLanguage } = useMobileI18n();
  const [native, setNative] = useState(false);
  useEffect(() => setNative(isNativeApp()), []);

  return (
    <div
      className="w-full border-b border-white/10 bg-slate-950 px-3 pb-2"
      style={{
        paddingTop: native ? 'max(env(safe-area-inset-top, 0px), 32px)' : 'max(env(safe-area-inset-top, 0px), 8px)',
      }}
      data-testid="driver-language-bar"
    >
      <div
        role="group"
        aria-label="Language"
        className="mx-auto flex max-w-[300px] items-center justify-center gap-1 rounded-xl border border-violet-500/40 bg-slate-900 p-1 shadow"
      >
        <span aria-hidden="true" className="px-1.5 text-sm">
          🌐
        </span>
        {LANGUAGES.map(({ code, label }) => (
          <button
            key={code}
            type="button"
            lang={code}
            aria-pressed={language === code}
            onClick={() => setLanguage(code)}
            className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${
              language === code ? 'bg-violet-600 text-white shadow' : 'text-slate-300 hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
