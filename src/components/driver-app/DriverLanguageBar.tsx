'use client';

import React from 'react';
import { useMobileI18n, type MobileLanguage } from '@/contexts/MobileLanguageContext';

const LANGUAGES: Array<{ code: MobileLanguage; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'ar', label: 'العربية' },
  { code: 'hi', label: 'हिन्दी' },
];

/**
 * Language switcher shown at the top of every driver-app page (rendered by the driver layout).
 * The choice is saved by MobileLanguageProvider, so it sticks across pages and app restarts.
 */
export function DriverLanguageBar() {
  const { language, setLanguage } = useMobileI18n();
  return (
    <div className="w-full border-b border-white/10 bg-slate-950 px-3 py-1.5" data-testid="driver-language-bar">
      <div
        role="group"
        aria-label="Language"
        className="mx-auto flex max-w-[270px] items-center justify-center gap-1 rounded-xl border border-white/10 bg-slate-900/90 p-1"
      >
        {LANGUAGES.map(({ code, label }) => (
          <button
            key={code}
            type="button"
            lang={code}
            aria-pressed={language === code}
            onClick={() => setLanguage(code)}
            className={`flex-1 rounded-lg py-1 text-xs font-bold transition ${
              language === code ? 'bg-violet-600 text-white shadow' : 'text-slate-400 hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
