/**
 * Driver app translations (Arabic / Hindi), keyed by the English UI text.
 * Combines the Jobs-screen dictionary with the other driver pages' dictionary.
 */

import type { MobileLanguage } from '@/contexts/MobileLanguageContext';
import { DRIVER_JOBS_TRANSLATIONS, translateDriverJobsText } from '@/lib/i18n/driver-jobs-i18n';
import { DRIVER_PAGES_TEMPLATES, DRIVER_PAGES_TRANSLATIONS } from '@/lib/i18n/driver-pages-i18n';

export const DRIVER_APP_TRANSLATIONS = { ...DRIVER_PAGES_TRANSLATIONS, ...DRIVER_JOBS_TRANSLATIONS };

export function translateDriverText(text: string, language: MobileLanguage): string {
  if (!text || language === 'en') return text;
  const hit = DRIVER_PAGES_TRANSLATIONS[text];
  if (hit) return hit[language] || text;
  for (const t of DRIVER_PAGES_TEMPLATES) {
    const m = text.match(t.re);
    if (m) return t[language].replace(/\$(\d)/g, (_, i: string) => m[Number(i)] ?? '');
  }
  return translateDriverJobsText(text, language);
}
