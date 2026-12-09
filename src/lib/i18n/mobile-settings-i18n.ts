/**
 * Translations for the shared mobile Settings menu (MobileSettingsMenu), keyed by English.
 * Covers every language the Fleet360 mobile apps offer: driver (en/ar/hi), technician (en/ar/ur).
 */

export type MobileSettingsLanguage = 'en' | 'ar' | 'hi' | 'ur';

export const MOBILE_SETTINGS_TRANSLATIONS: Record<string, { ar: string; hi: string; ur: string }> = {
  Settings: { ar: 'الإعدادات', hi: 'सेटिंग्स', ur: 'ترتیبات' },
  'My Profile': { ar: 'ملفي الشخصي', hi: 'मेरी प्रोफ़ाइल', ur: 'میری پروفائل' },
  'Change Password': { ar: 'تغيير كلمة المرور', hi: 'पासवर्ड बदलें', ur: 'پاس ورڈ تبدیل کریں' },
  Logout: { ar: 'تسجيل الخروج', hi: 'लॉग आउट', ur: 'لاگ آؤٹ' },
  Close: { ar: 'إغلاق', hi: 'बंद करें', ur: 'بند کریں' },
  'Loading…': { ar: 'جارٍ التحميل…', hi: 'लोड हो रहा है…', ur: 'لوڈ ہو رہا ہے…' },
  'Could not load your profile. Check your connection and try again.': {
    ar: 'تعذّر تحميل ملفك الشخصي. تحقق من الاتصال وحاول مرة أخرى.',
    hi: 'आपकी प्रोफ़ाइल लोड नहीं हो सकी। कनेक्शन जाँचें और फिर कोशिश करें।',
    ur: 'آپ کی پروفائل لوڈ نہیں ہو سکی۔ کنکشن چیک کریں اور دوبارہ کوشش کریں۔',
  },
  Name: { ar: 'الاسم', hi: 'नाम', ur: 'نام' },
  Email: { ar: 'البريد الإلكتروني', hi: 'ईमेल', ur: 'ای میل' },
  'Employee ID': { ar: 'الرقم الوظيفي', hi: 'कर्मचारी आईडी', ur: 'ملازم آئی ڈی' },
  Role: { ar: 'الدور', hi: 'भूमिका', ur: 'کردار' },
  Company: { ar: 'الشركة', hi: 'कंपनी', ur: 'کمپنی' },
  'Please fill in all fields.': { ar: 'يرجى تعبئة جميع الحقول.', hi: 'कृपया सभी फ़ील्ड भरें।', ur: 'براہ کرم تمام خانے پُر کریں۔' },
  'New passwords do not match.': { ar: 'كلمتا المرور الجديدتان غير متطابقتين.', hi: 'नए पासवर्ड मेल नहीं खाते।', ur: 'نئے پاس ورڈ میل نہیں کھاتے۔' },
  'The new password must be different from the current one.': {
    ar: 'يجب أن تختلف كلمة المرور الجديدة عن الحالية.',
    hi: 'नया पासवर्ड मौजूदा पासवर्ड से अलग होना चाहिए।',
    ur: 'نیا پاس ورڈ موجودہ پاس ورڈ سے مختلف ہونا چاہیے۔',
  },
  'Could not change your password. Please try again.': {
    ar: 'تعذّر تغيير كلمة المرور. يرجى المحاولة مرة أخرى.',
    hi: 'पासवर्ड नहीं बदला जा सका। कृपया फिर कोशिश करें।',
    ur: 'پاس ورڈ تبدیل نہیں ہو سکا۔ براہ کرم دوبارہ کوشش کریں۔',
  },
  'Could not change your password. Check your connection and try again.': {
    ar: 'تعذّر تغيير كلمة المرور. تحقق من الاتصال وحاول مرة أخرى.',
    hi: 'पासवर्ड नहीं बदला जा सका। कनेक्शन जाँचें और फिर कोशिश करें।',
    ur: 'پاس ورڈ تبدیل نہیں ہو سکا۔ کنکشن چیک کریں اور دوبارہ کوشش کریں۔',
  },
  'Password changed. Please sign in again with your new password.': {
    ar: 'تم تغيير كلمة المرور. يرجى تسجيل الدخول مرة أخرى بكلمة المرور الجديدة.',
    hi: 'पासवर्ड बदल दिया गया। कृपया नए पासवर्ड से फिर साइन इन करें।',
    ur: 'پاس ورڈ تبدیل ہو گیا۔ براہ کرم نئے پاس ورڈ سے دوبارہ سائن ان کریں۔',
  },
  'Current password': { ar: 'كلمة المرور الحالية', hi: 'मौजूदा पासवर्ड', ur: 'موجودہ پاس ورڈ' },
  'New password': { ar: 'كلمة المرور الجديدة', hi: 'नया पासवर्ड', ur: 'نیا پاس ورڈ' },
  'Confirm new password': { ar: 'تأكيد كلمة المرور الجديدة', hi: 'नए पासवर्ड की पुष्टि करें', ur: 'نئے پاس ورڈ کی تصدیق کریں' },
  Cancel: { ar: 'إلغاء', hi: 'रद्द करें', ur: 'منسوخ کریں' },
  'Saving…': { ar: 'جارٍ الحفظ…', hi: 'सहेजा जा रहा है…', ur: 'محفوظ ہو رہا ہے…' },
  Vehicle: { ar: 'المركبة', hi: 'वाहन', ur: 'گاڑی' },
};

export function translateMobileSettings(text: string, language: MobileSettingsLanguage | string | undefined): string {
  if (!language || language === 'en') return text;
  const hit = MOBILE_SETTINGS_TRANSLATIONS[text];
  const value = hit?.[language as 'ar' | 'hi' | 'ur'];
  return value || text;
}
