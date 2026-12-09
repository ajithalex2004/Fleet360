import { describe, expect, it } from 'vitest';
import {
  DRIVER_STATUS_ACTION_LOCK_MS,
  formatStatusLockRemaining,
  getStatusLockRemainingMs,
  pruneStatusLocks,
} from '@/lib/driver-status-action-lock';
import { DRIVER_JOBS_TRANSLATIONS, translateDriverJobsText } from '@/lib/i18n/driver-jobs-i18n';

describe('driver app — 3-minute status action lock', () => {
  it('locks for exactly 3 minutes', () => {
    expect(DRIVER_STATUS_ACTION_LOCK_MS).toBe(180_000);
  });

  it('reports the remaining time per job and nothing once expired', () => {
    const now = 1_000_000;
    const locks = { 'job-a': now + 90_000, 'job-b': now - 1 };
    expect(getStatusLockRemainingMs(locks, 'job-a', now)).toBe(90_000);
    expect(getStatusLockRemainingMs(locks, 'job-b', now)).toBe(0);
    expect(getStatusLockRemainingMs(locks, 'job-c', now)).toBe(0);
  });

  it('drops expired and malformed stored entries', () => {
    const now = 1_000_000;
    expect(pruneStatusLocks({ a: now + 5, b: now - 5, c: 'x', d: null }, now)).toEqual({ a: now + 5 });
    expect(pruneStatusLocks('garbage', now)).toEqual({});
    expect(pruneStatusLocks(null, now)).toEqual({});
  });

  it('formats the countdown as m:ss, rounding up', () => {
    expect(formatStatusLockRemaining(180_000)).toBe('3:00');
    expect(formatStatusLockRemaining(154_001)).toBe('2:35');
    expect(formatStatusLockRemaining(9_000)).toBe('0:09');
    expect(formatStatusLockRemaining(0)).toBe('0:00');
  });
});

describe('driver app — Jobs screen translations', () => {
  it('leaves English untouched and falls back to English for unknown text', () => {
    expect(translateDriverJobsText('Container Picked', 'en')).toBe('Container Picked');
    expect(translateDriverJobsText('Some brand new text', 'ar')).toBe('Some brand new text');
  });

  it('translates status badges and next-step buttons', () => {
    expect(translateDriverJobsText('AWAITING CONTAINER @ TERMINAL', 'ar')).toBe('بانتظار الحاوية في المحطة');
    expect(translateDriverJobsText('Reached @ Terminal - Awaiting Container', 'hi')).toBe(
      'टर्मिनल पहुँचा - कंटेनर की प्रतीक्षा',
    );
  });

  it('fills in dynamic parts for templated text', () => {
    expect(translateDriverJobsText('Next update available in 2:35', 'hi')).toBe('अगला अपडेट 2:35 में उपलब्ध');
    expect(
      translateDriverJobsText(
        'Regulatory inspection required (Dubai Customs, CPIP) — proceed to gate inspection',
        'ar',
      ),
    ).toBe('فحص تنظيمي مطلوب (Dubai Customs, CPIP) — توجّه إلى فحص البوابة');
  });

  it('has an Arabic and a Hindi value for every entry', () => {
    for (const [en, t] of Object.entries(DRIVER_JOBS_TRANSLATIONS)) {
      expect(t.ar, `ar for "${en}"`).toBeTruthy();
      expect(t.hi, `hi for "${en}"`).toBeTruthy();
    }
  });
});

describe('driver app — all-pages translations', async () => {
  const { DRIVER_PAGES_TRANSLATIONS, DRIVER_PAGES_TEMPLATES } = await import('@/lib/i18n/driver-pages-i18n');
  const { translateDriverText } = await import('@/lib/i18n/driver-app-i18n');

  it('has an Arabic and a Hindi value for every page entry and template', () => {
    for (const [en, t] of Object.entries(DRIVER_PAGES_TRANSLATIONS)) {
      expect(t.ar, `ar for "${en}"`).toBeTruthy();
      expect(t.hi, `hi for "${en}"`).toBeTruthy();
    }
    for (const t of DRIVER_PAGES_TEMPLATES) {
      expect(t.ar).toBeTruthy();
      expect(t.hi).toBeTruthy();
    }
  });

  it('translates other pages, dynamic messages, and still falls back to the Jobs dictionary', () => {
    expect(translateDriverText('Fuel Entry', 'ar')).toBe('تعبئة الوقود');
    expect(translateDriverText('Shift ended', 'hi')).toBe('शिफ्ट समाप्त');
    expect(translateDriverText('Job DRY-L1-1234 COMPLETED & moved to History!', 'ar')).toBe(
      'المهمة DRY-L1-1234 اكتملت ونُقلت إلى السجل!',
    );
    expect(translateDriverText('Biometric enabled on Pixel 8.', 'hi')).toBe('Pixel 8 पर बायोमेट्रिक चालू किया गया।');
    expect(translateDriverText('Navigate', 'hi')).toBe('नेविगेट'); // from the Jobs dictionary
    expect(translateDriverText('Fuel Entry', 'en')).toBe('Fuel Entry');
    expect(translateDriverText('Unknown sentence', 'ar')).toBe('Unknown sentence');
  });
});

describe('mobile Settings menu translations', async () => {
  const { MOBILE_SETTINGS_TRANSLATIONS, translateMobileSettings } = await import('@/lib/i18n/mobile-settings-i18n');

  it('has Arabic, Hindi and Urdu for every entry', () => {
    for (const [en, t] of Object.entries(MOBILE_SETTINGS_TRANSLATIONS)) {
      expect(t.ar, `ar for "${en}"`).toBeTruthy();
      expect(t.hi, `hi for "${en}"`).toBeTruthy();
      expect(t.ur, `ur for "${en}"`).toBeTruthy();
    }
  });

  it('translates by app language and falls back to English', () => {
    expect(translateMobileSettings('Change Password', 'ar')).toBe('تغيير كلمة المرور');
    expect(translateMobileSettings('Logout', 'ur')).toBe('لاگ آؤٹ');
    expect(translateMobileSettings('My Profile', 'hi')).toBe('मेरी प्रोफ़ाइल');
    expect(translateMobileSettings('My Profile', 'en')).toBe('My Profile');
    expect(translateMobileSettings('Unknown', 'ar')).toBe('Unknown');
  });
});
