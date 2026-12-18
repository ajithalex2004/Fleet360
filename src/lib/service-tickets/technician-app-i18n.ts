/**
 * Trilingual dictionary (English, Arabic RTL, Urdu RTL) for the
 * Offline-First Technician Mobile App (/technician-app).
 */

export type TechAppLang = 'en' | 'ar' | 'ur';

export interface TechAppStrings {
  appTitle: string;
  appSubtitle: string;
  online: string;
  offline: string;
  cachedSnapshot: string;
  tabJobs: string;
  tabWork: string;
  tabSync: string;
  tabProfile: string;
  filterActive: string;
  filterCompleted: string;
  filterAll: string;
  selectTechnician: string;
  noJobsTitle: string;
  noJobsHint: string;
  openJob: string;
  navigate: string;
  startTravel: string;
  arriveOnSite: string;
  startWork: string;
  pauseWork: string;
  resumeWork: string;
  completeJob: string;
  statusScheduled: string;
  statusDispatched: string;
  statusEnRoute: string;
  statusOnSite: string;
  statusInProgress: string;
  statusPaused: string;
  statusCompleted: string;
  statusIncomplete: string;
  statusCancelled: string;
  workOrder: string;
  assetScanTitle: string;
  scanQrCamera: string;
  stopCamera: string;
  scanRfid: string;
  stopRfid: string;
  rfidListening: string;
  assetTagPlaceholder: string;
  saveAssetTag: string;
  subTasksTitle: string;
  noSubTasks: string;
  checklistsTitle: string;
  startChecklist: string;
  passYes: string;
  failNo: string;
  photosTitle: string;
  addBeforePhoto: string;
  addAfterPhoto: string;
  fsrTitle: string;
  workPerformedLabel: string;
  workPerformedPlaceholder: string;
  rootCauseLabel: string;
  remedyLabel: string;
  recommendationsLabel: string;
  customerNameLabel: string;
  customerTitleLabel: string;
  customerSignature: string;
  technicianSignature: string;
  submitFsrBtn: string;
  downloadPdf: string;
  emailPdf: string;
  submittedReports: string;
  syncQueueTitle: string;
  syncNow: string;
  clearFailed: string;
  queueEmpty: string;
  queueQueuedNotice: string;
  geofenceTitle: string;
  geofencePlaceholder: string;
  geofenceConfirm: string;
  cancel: string;
  profileTitle: string;
  sendGpsPing: string;
  availabilityLabel: string;
  languageLabel: string;
  desktopPortalLink: string;
  noActiveJobHint: string;
  partsUsedTitle: string;
  logPartBtn: string;
  noPartsUsed: string;
  vanStockLabel: string;
  serialPlaceholder: string;
}

export const TECH_APP_I18N: Record<TechAppLang, TechAppStrings> = {
  en: {
    appTitle: 'Field Technician',
    appSubtitle: 'Offline-first mobile execution',
    online: 'Online',
    offline: 'Offline Mode',
    cachedSnapshot: 'Cached',
    tabJobs: 'My Jobs',
    tabWork: 'Job Details',
    tabSync: 'Sync Queue',
    tabProfile: 'Profile',
    filterActive: 'Active',
    filterCompleted: 'Completed',
    filterAll: 'All',
    selectTechnician: 'Technician',
    noJobsTitle: 'No visits assigned',
    noJobsHint: 'Pull or tap Refresh when online to sync newly dispatched visits.',
    openJob: 'Job Details',
    navigate: 'Navigate',
    startTravel: 'Start Travel',
    arriveOnSite: 'Arrive On-Site',
    startWork: 'Start Work',
    pauseWork: 'Pause',
    resumeWork: 'Resume Work',
    completeJob: 'Complete Visit',
    statusScheduled: 'Scheduled',
    statusDispatched: 'Dispatched',
    statusEnRoute: 'En Route',
    statusOnSite: 'On Site',
    statusInProgress: 'In Progress',
    statusPaused: 'Paused',
    statusCompleted: 'Completed',
    statusIncomplete: 'Incomplete',
    statusCancelled: 'Cancelled',
    workOrder: 'Work Order',
    assetScanTitle: 'Asset ID / QR / RFID Verification',
    scanQrCamera: 'Scan QR / Barcode',
    stopCamera: 'Stop Scanner',
    scanRfid: 'Scan RFID / NFC',
    stopRfid: 'Stop RFID',
    rfidListening: 'Hold device near RFID / NFC tag, or scan with Bluetooth/USB reader…',
    assetTagPlaceholder: 'Scan QR, Barcode, RFID/NFC or type Asset ID…',
    saveAssetTag: 'Verify & Save Tag',
    subTasksTitle: 'Sub-Tasks',
    noSubTasks: 'No sub-tasks linked to this work order.',
    checklistsTitle: 'SOP & Safety Checklists',
    startChecklist: 'Start',
    passYes: 'PASS',
    failNo: 'FAIL',
    photosTitle: 'Field Photos (Before / After)',
    addBeforePhoto: '+ Before Photo',
    addAfterPhoto: '+ After Photo',
    fsrTitle: 'e-Sign Field Service Report (FSR)',
    workPerformedLabel: 'Work Performed *',
    workPerformedPlaceholder: 'Describe inspection, repair actions, and test verification…',
    rootCauseLabel: 'Root Cause',
    remedyLabel: 'Remedy Code',
    recommendationsLabel: 'Recommendations',
    customerNameLabel: 'Customer Signer Name',
    customerTitleLabel: 'Title / Designation',
    customerSignature: 'Customer Signature',
    technicianSignature: 'Technician Signature',
    submitFsrBtn: 'Sign & Submit FSR',
    downloadPdf: 'Download PDF',
    emailPdf: 'Email PDF',
    submittedReports: 'Submitted Reports',
    syncQueueTitle: 'IndexedDB Offline Sync Queue',
    syncNow: 'Sync Now',
    clearFailed: 'Clear Failed',
    queueEmpty: 'All field updates are synced with the server.',
    queueQueuedNotice: 'Saved offline in IndexedDB — will auto-sync on reconnect.',
    geofenceTitle: 'Outside Site Geofence',
    geofencePlaceholder: 'Enter override reason (e.g. basement GPS drift, gate check-in)…',
    geofenceConfirm: 'Check In with Override',
    cancel: 'Cancel',
    profileTitle: 'Technician Profile & Settings',
    sendGpsPing: 'Send Live GPS Heartbeat',
    availabilityLabel: 'Duty Status',
    languageLabel: 'App Language',
    desktopPortalLink: 'Open Staff Web Desk',
    noActiveJobHint: 'Select a job from My Jobs to access QR scan, checklists, photos & e-Sign FSR.',
    partsUsedTitle: 'Van Stock & Spare Parts Used',
    logPartBtn: 'Log Part Used',
    noPartsUsed: 'No spare parts logged on this job yet.',
    vanStockLabel: 'Van / Warehouse Stock',
    serialPlaceholder: 'Serial # (if serialized)',
  },
  ar: {
    appTitle: 'تطبيق الفني الميداني',
    appSubtitle: 'تنفيذ ميداني يعمل بدون إنترنت',
    online: 'متصل',
    offline: 'وضع عدم الاتصال',
    cachedSnapshot: 'محفوظ محلياً',
    tabJobs: 'مهامي',
    tabWork: 'تفاصيل المهمة',
    tabSync: 'المزامنة',
    tabProfile: 'الملف الشخصي',
    filterActive: 'النشطة',
    filterCompleted: 'المكتملة',
    filterAll: 'الكل',
    selectTechnician: 'الفني',
    noJobsTitle: 'لا توجد زيارات مسندة',
    noJobsHint: 'اضغط تحديث عند الاتصال لجلب الزيارات الجديدة.',
    openJob: 'تفاصيل المهمة',
    navigate: 'توجيه',
    startTravel: 'بدء التنقل',
    arriveOnSite: 'وصول للموقع',
    startWork: 'بدء العمل',
    pauseWork: 'إيقاف مؤقت',
    resumeWork: 'استئناف العمل',
    completeJob: 'إنهاء الزيارة',
    statusScheduled: 'مجدولة',
    statusDispatched: 'تم الإرسال',
    statusEnRoute: 'في الطريق',
    statusOnSite: 'في الموقع',
    statusInProgress: 'قيد التنفيذ',
    statusPaused: 'متوقفة مؤقتاً',
    statusCompleted: 'مكتملة',
    statusIncomplete: 'غير مكتملة',
    statusCancelled: 'ملغاة',
    workOrder: 'أمر العمل',
    assetScanTitle: 'التحقق من الأصل / QR / RFID',
    scanQrCamera: 'مسح QR / باركود',
    stopCamera: 'إيقاف الكاميرا',
    scanRfid: 'مسح RFID / NFC',
    stopRfid: 'إيقاف RFID',
    rfidListening: 'قرّب الهاتف من بطاقة RFID / NFC أو استخدم قارئ بلوتوث/USB…',
    assetTagPlaceholder: 'امسح QR أو باركود أو RFID أو أدخل معرف الأصل…',
    saveAssetTag: 'تأكيد وحفظ الرمز',
    subTasksTitle: 'المهام الفرعية',
    noSubTasks: 'لا توجد مهام فرعية مرتبطة.',
    checklistsTitle: 'قوائم التحقق والسلامة',
    startChecklist: 'بدء',
    passYes: 'مطابق',
    failNo: 'غير مطابق',
    photosTitle: 'صور الموقع (قبل / بعد)',
    addBeforePhoto: '+ صورة قبل العمل',
    addAfterPhoto: '+ صورة بعد العمل',
    fsrTitle: 'تقرير الخدمة الميدانية والتوقيع الإلكتروني',
    workPerformedLabel: 'الأعمال المنفذة *',
    workPerformedPlaceholder: 'اشرح الفحص والإصلاح ونتائج الاختبار…',
    rootCauseLabel: 'السبب الجذري',
    remedyLabel: 'الإجراء التصحيحي',
    recommendationsLabel: 'التوصيات',
    customerNameLabel: 'اسم ممثل العميل',
    customerTitleLabel: 'المسمى الوظيفي',
    customerSignature: 'توقيع العميل',
    technicianSignature: 'توقيع الفني',
    submitFsrBtn: 'توقيع وإرسال التقرير',
    downloadPdf: 'تحميل PDF',
    emailPdf: 'إرسال بالبريد',
    submittedReports: 'التقارير المرسلة',
    syncQueueTitle: 'قائمة المزامنة دون اتصال',
    syncNow: 'مزامنة الآن',
    clearFailed: 'مسح الفاشلة',
    queueEmpty: 'جميع التحديثات الميدانية متزامنة مع الخادم.',
    queueQueuedNotice: 'تم الحفظ محلياً — ستتم المزامنة تلقائياً عند عودة الاتصال.',
    geofenceTitle: 'خارج النطاق الجغرافي للموقع',
    geofencePlaceholder: 'أدخل سبب التجاوز (مثلاً ضعف إشارة GPS داخل المبنى)…',
    geofenceConfirm: 'تسجيل الوصول مع التجاوز',
    cancel: 'إلغاء',
    profileTitle: 'ملف الفني والإعدادات',
    sendGpsPing: 'إرسال الموقع المباشر الآن',
    availabilityLabel: 'حالة المناوبة',
    languageLabel: 'لغة التطبيق',
    desktopPortalLink: 'فتح لوحة المكتب',
    noActiveJobHint: 'اختر زيارة من مهامي للوصول إلى مسح QR وقوائم التحقق والصور والتوقيع الإلكتروني.',
    partsUsedTitle: 'مخزون المركبة وقطع الغيار المستخدمة',
    logPartBtn: 'تسجيل قطعة غيار',
    noPartsUsed: 'لم يتم تسجيل قطع غيار لهذه المهمة بعد.',
    vanStockLabel: 'مخزون المركبة / المستودع',
    serialPlaceholder: 'الرقم التسلسلي (إن وجد)',
  },
  ur: {
    appTitle: 'فیلڈ ٹیکنیشن ایپ',
    appSubtitle: 'آف لائن موبائل فیلڈ سروس',
    online: 'آن لائن',
    offline: 'آف لائن موڈ',
    cachedSnapshot: 'محفوظ شدہ',
    tabJobs: 'میرے کام',
    tabWork: 'جاب کی تفصیلات',
    tabSync: 'سنک قطار',
    tabProfile: 'پروفائل',
    filterActive: 'جاری',
    filterCompleted: 'مکمل',
    filterAll: 'تمام',
    selectTechnician: 'ٹیکنیشن',
    noJobsTitle: 'کوئی وزٹ تفویض نہیں',
    noJobsHint: 'نئے کام حاصل کرنے کے لیے آن لائن ہونے پر ریفریش دبائیں۔',
    openJob: 'جاب کی تفصیلات',
    navigate: 'راستہ دیکھیں',
    startTravel: 'سفر شروع کریں',
    arriveOnSite: 'سائٹ پر پہنچ گئے',
    startWork: 'کام شروع کریں',
    pauseWork: 'وقفہ',
    resumeWork: 'کام دوبارہ شروع کریں',
    completeJob: 'وزٹ مکمل کریں',
    statusScheduled: 'شیڈول',
    statusDispatched: 'روانہ',
    statusEnRoute: 'راستے میں',
    statusOnSite: 'سائٹ پر',
    statusInProgress: 'جاری ہے',
    statusPaused: 'عارضی بند',
    statusCompleted: 'مکمل',
    statusIncomplete: 'نامکمل',
    statusCancelled: 'منسوخ',
    workOrder: 'ورک آرڈر',
    assetScanTitle: 'ایسٹ آئی ڈی / QR / RFID تصدیق',
    scanQrCamera: 'QR / بارکوڈ اسکین',
    stopCamera: 'کیمرہ بند کریں',
    scanRfid: 'RFID / NFC اسکین',
    stopRfid: 'RFID بند کریں',
    rfidListening: 'فون کو RFID / NFC ٹیگ کے قریب رکھیں یا بلوٹوتھ/USB ریڈر سے اسکین کریں…',
    assetTagPlaceholder: 'QR، بارکوڈ، RFID اسکین یا ایسٹ آئی ڈی ٹائپ کریں…',
    saveAssetTag: 'ٹیگ تصدیق و محفوظ کریں',
    subTasksTitle: 'ذیلی کام',
    noSubTasks: 'کوئی ذیلی کام موجود نہیں۔',
    checklistsTitle: 'سیفٹی اور چیک لسٹ',
    startChecklist: 'شروع',
    passYes: 'پاس',
    failNo: 'فیل',
    photosTitle: 'فیلڈ تصاویر (پہلے / بعد)',
    addBeforePhoto: '+ پہلے کی تصویر',
    addAfterPhoto: '+ بعد کی تصویر',
    fsrTitle: 'ای-سائن فیلڈ سروس رپورٹ (FSR)',
    workPerformedLabel: 'کیا گیا کام *',
    workPerformedPlaceholder: 'معائنہ، مرمت اور ٹیسٹ کی تفصیل لکھیں…',
    rootCauseLabel: 'بنیادی وجہ',
    remedyLabel: 'حل کا کوڈ',
    recommendationsLabel: 'سفارشات',
    customerNameLabel: 'کسٹمر کا نام',
    customerTitleLabel: 'عہدہ',
    customerSignature: 'کسٹمر کے دستخط',
    technicianSignature: 'ٹیکنیشن کے دستخط',
    submitFsrBtn: 'دستخط اور رپورٹ جمع کریں',
    downloadPdf: 'PDF ڈاؤن لوڈ',
    emailPdf: 'ای میل PDF',
    submittedReports: 'جمع شدہ رپورٹس',
    syncQueueTitle: 'آف لائن سنک قطار (IndexedDB)',
    syncNow: 'ابھی سنک کریں',
    clearFailed: 'ناکام صاف کریں',
    queueEmpty: 'تمام فیلڈ اپ ڈیٹس سرور کے ساتھ سنک ہیں۔',
    queueQueuedNotice: 'آف لائن محفوظ ہو گیا — انٹرنیٹ آتے ہی خودکار سنک ہو جائے گا۔',
    geofenceTitle: 'سائٹ جیوفینس سے باہر',
    geofencePlaceholder: 'وجہ درج کریں (مثلاً بیسمنٹ GPS سگنل)…',
    geofenceConfirm: 'اوور رائیڈ کے ساتھ چیک ان',
    cancel: 'منسوخ',
    profileTitle: 'ٹیکنیشن پروفائل اور سیٹنگز',
    sendGpsPing: 'لائیو GPS لوکیشن بھیجیں',
    availabilityLabel: 'ڈیوٹی اسٹیٹس',
    languageLabel: 'ایپ کی زبان',
    desktopPortalLink: 'ویب ڈیسک کھولیں',
    noActiveJobHint: 'QR اسکین، چیک لسٹ، تصاویر اور ای-سائن کے لیے میرے کام سے وزٹ منتخب کریں۔',
    partsUsedTitle: 'وین اسٹاک اور استعمال شدہ پرزے',
    logPartBtn: 'پرزہ درج کریں',
    noPartsUsed: 'اس کام پر ابھی کوئی پرزہ درج نہیں کیا گیا۔',
    vanStockLabel: 'وین / گودام اسٹاک',
    serialPlaceholder: 'سیریل نمبر (اگر ضروری ہو)',
  },
};

export function getTechI18n(lang: TechAppLang): TechAppStrings {
  return TECH_APP_I18N[lang] ?? TECH_APP_I18N.en;
}

export function getTechDir(lang: TechAppLang): 'ltr' | 'rtl' {
  return lang === 'ar' || lang === 'ur' ? 'rtl' : 'ltr';
}

export function statusLabelFor(status: string, t: TechAppStrings): string {
  switch (status) {
    case 'SCHEDULED': return t.statusScheduled;
    case 'DISPATCHED': return t.statusDispatched;
    case 'EN_ROUTE': return t.statusEnRoute;
    case 'ON_SITE': return t.statusOnSite;
    case 'IN_PROGRESS': return t.statusInProgress;
    case 'PAUSED': return t.statusPaused;
    case 'COMPLETED': return t.statusCompleted;
    case 'INCOMPLETE': return t.statusIncomplete;
    case 'CANCELLED': return t.statusCancelled;
    default: return status;
  }
}

export function buildNavigationDeepLink(opts: {
  lat?: number | null;
  lng?: number | null;
  address?: string | null;
}): string | null {
  if (typeof opts.lat === 'number' && typeof opts.lng === 'number' && Number.isFinite(opts.lat) && Number.isFinite(opts.lng)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${opts.lat},${opts.lng}&travelmode=driving`;
  }
  if (opts.address && opts.address.trim()) {
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(opts.address.trim())}&travelmode=driving`;
  }
  return null;
}
