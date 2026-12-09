'use client';

import { useCallback } from 'react';
import { useMobileI18n } from '@/contexts/MobileLanguageContext';
import { translateDriverText } from '@/lib/i18n/driver-app-i18n';

/**
 * Driver app: returns `tr(englishText)` for the language chosen in the language bar.
 * Text without a translation is shown in English.
 */
export function useDriverTr(): (text: string) => string {
  const { language } = useMobileI18n();
  return useCallback((text: string) => translateDriverText(text, language), [language]);
}
