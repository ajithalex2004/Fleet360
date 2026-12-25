/**
 * Driver app — Jobs screens (job list + job detail) translations.
 *
 * Keys are the English UI text, so existing English strings can be wrapped with `tr(...)`
 * without restructuring. Anything missing falls back to the English text.
 */

import type { MobileLanguage } from '@/contexts/MobileLanguageContext';

type Translation = { ar: string; hi: string };

export const DRIVER_JOBS_TRANSLATIONS: Record<string, Translation> = {
  // ── Status badges ──────────────────────────────────────────────────────────
  ASSIGNED: { ar: 'مُسند', hi: 'असाइन किया गया' },
  PENDING: { ar: 'قيد الانتظار', hi: 'लंबित' },
  'RE-ASSIGNED': { ar: 'أُعيد إسناده', hi: 'पुनः असाइन' },
  ACCEPTED: { ar: 'مقبول', hi: 'स्वीकृत' },
  'AWAITING CONTAINER @ TERMINAL': { ar: 'بانتظار الحاوية في المحطة', hi: 'टर्मिनल पर कंटेनर की प्रतीक्षा' },
  'CONTAINER PICKED': { ar: 'تم استلام الحاوية', hi: 'कंटेनर उठाया गया' },
  'TRAILER ATTACHED': { ar: 'تم ربط المقطورة', hi: 'ट्रेलर जोड़ा गया' },
  'UNDER INSPECTION': { ar: 'قيد الفحص', hi: 'निरीक्षण में' },
  'AWAITING POD': { ar: 'بانتظار إثبات التسليم', hi: 'POD की प्रतीक्षा' },
  'EN ROUTE WAREHOUSE': { ar: 'في الطريق إلى المستودع', hi: 'वेयरहाउस के रास्ते में' },
  'EN ROUTE TERMINAL': { ar: 'في الطريق إلى المحطة', hi: 'टर्मिनल के रास्ते में' },
  'IN TRANSIT': { ar: 'قيد النقل', hi: 'रास्ते में' },
  'ARRIVED AT PORT': { ar: 'وصل إلى الميناء', hi: 'पोर्ट पर पहुँचा' },
  'PLACED @ RAMP': { ar: 'وُضعت على الرصيف', hi: 'रैंप पर रखा गया' },
  'PLACED @ YARD': { ar: 'وُضعت في الساحة', hi: 'यार्ड में रखा गया' },
  COMPLETED: { ar: 'مكتمل', hi: 'पूर्ण' },
  '⏳ INACTIVE · WAITING FOR L2': { ar: '⏳ غير نشط · بانتظار L2', hi: '⏳ निष्क्रिय · L2 की प्रतीक्षा' },

  // ── Next-step buttons ──────────────────────────────────────────────────────
  'Job Accepted': { ar: 'قبول المهمة', hi: 'जॉब स्वीकार करें' },
  'Reached @ Terminal - Awaiting Container': {
    ar: 'وصلت إلى المحطة - بانتظار الحاوية',
    hi: 'टर्मिनल पहुँचा - कंटेनर की प्रतीक्षा',
  },
  'Container Picked': { ar: 'تم استلام الحاوية', hi: 'कंटेनर उठाया गया' },
  'Awaiting Inspection': { ar: 'بانتظار الفحص', hi: 'निरीक्षण की प्रतीक्षा' },
  'Under Inspection': { ar: 'قيد الفحص', hi: 'निरीक्षण में' },
  'En Route to WareHouse': { ar: 'في الطريق إلى المستودع', hi: 'वेयरहाउस की ओर रवाना' },
  'Select Placement': { ar: 'اختر مكان الوضع', hi: 'स्थान चुनें' },
  'Trailer Detached': { ar: 'تم فصل المقطورة', hi: 'ट्रेलर अलग किया गया' },
  'Trailer Attached': { ar: 'تم ربط المقطورة', hi: 'ट्रेलर जोड़ा गया' },
  'En Route to Terminal': { ar: 'في الطريق إلى المحطة', hi: 'टर्मिनल की ओर रवाना' },
  'Arrived at Port': { ar: 'وصلت إلى الميناء', hi: 'पोर्ट पर पहुँचे' },
  'Container Dropped': { ar: 'تم تنزيل الحاوية', hi: 'कंटेनर उतारा गया' },
  'Awaiting POD': { ar: 'بانتظار إثبات التسليم', hi: 'POD की प्रतीक्षा' },
  'Placed @ Yard': { ar: 'وُضعت في الساحة', hi: 'यार्ड में रखा' },
  'Placed @ Ramp': { ar: 'وُضعت على الرصيف', hi: 'रैंप पर रखा' },
  'Ready for Pickup': { ar: 'جاهزة للاستلام', hi: 'पिकअप के लिए तैयार' },

  // ── Next-step descriptions ─────────────────────────────────────────────────
  'Accept this job to start the container pickup process': {
    ar: 'اقبل هذه المهمة لبدء عملية استلام الحاوية',
    hi: 'कंटेनर पिकअप शुरू करने के लिए यह जॉब स्वीकार करें',
  },
  'Reached at Port Terminal and waiting for the Container': {
    ar: 'وصلت إلى محطة الميناء وبانتظار الحاوية',
    hi: 'पोर्ट टर्मिनल पहुँच गए और कंटेनर की प्रतीक्षा कर रहे हैं',
  },
  'Container has been picked up at the port terminal': {
    ar: 'تم استلام الحاوية من محطة الميناء',
    hi: 'पोर्ट टर्मिनल पर कंटेनर उठा लिया गया है',
  },
  'Container is under customs/port inspection (attach photos if required)': {
    ar: 'الحاوية قيد الفحص الجمركي/فحص الميناء (أرفق الصور إذا لزم الأمر)',
    hi: 'कंटेनर कस्टम/पोर्ट निरीक्षण में है (ज़रूरत हो तो फ़ोटो लगाएँ)',
  },
  'No regulatory inspection flags — depart port directly en route to customer warehouse': {
    ar: 'لا توجد متطلبات فحص — غادر الميناء مباشرة إلى مستودع العميل',
    hi: 'कोई निरीक्षण आवश्यक नहीं — पोर्ट से सीधे ग्राहक वेयरहाउस के लिए रवाना हों',
  },
  'Inspection complete — depart port en route to customer warehouse': {
    ar: 'اكتمل الفحص — غادر الميناء إلى مستودع العميل',
    hi: 'निरीक्षण पूरा — पोर्ट से ग्राहक वेयरहाउस के लिए रवाना हों',
  },
  'Arrived at warehouse — choose Placed @ Yard or Placed @ Ramp': {
    ar: 'وصلت إلى المستودع — اختر الوضع في الساحة أو على الرصيف',
    hi: 'वेयरहाउस पहुँचे — यार्ड में रखा या रैंप पर रखा चुनें',
  },
  'Confirm trailer is detached to complete this job': {
    ar: 'أكّد فصل المقطورة لإكمال هذه المهمة',
    hi: 'जॉब पूरा करने के लिए ट्रेलर अलग होने की पुष्टि करें',
  },
  'Confirm empty container is picked up from customer warehouse': {
    ar: 'أكّد استلام الحاوية الفارغة من مستودع العميل',
    hi: 'ग्राहक वेयरहाउस से खाली कंटेनर उठाने की पुष्टि करें',
  },
  'POD required for this container — collect the signed POD at the ramp before departing': {
    ar: 'إثبات التسليم مطلوب لهذه الحاوية — احصل على الإثبات الموقّع عند الرصيف قبل المغادرة',
    hi: 'इस कंटेनर के लिए POD ज़रूरी है — रवाना होने से पहले रैंप पर हस्ताक्षरित POD लें',
  },
  'Capture the signed POD (sign-on-glass or upload), then start transit to the port terminal': {
    ar: 'سجّل إثبات التسليم الموقّع (توقيع على الشاشة أو رفع)، ثم انطلق إلى محطة الميناء',
    hi: 'हस्ताक्षरित POD लें (स्क्रीन पर हस्ताक्षर या अपलोड), फिर पोर्ट टर्मिनल के लिए रवाना हों',
  },
  'Start transit back to the port terminal': {
    ar: 'ابدأ العودة إلى محطة الميناء',
    hi: 'पोर्ट टर्मिनल के लिए वापसी शुरू करें',
  },
  'Confirm arrival at the port terminal gate': {
    ar: 'أكّد الوصول إلى بوابة محطة الميناء',
    hi: 'पोर्ट टर्मिनल गेट पर पहुँचने की पुष्टि करें',
  },
  'Container is undergoing port gate inspection': {
    ar: 'الحاوية قيد الفحص عند بوابة الميناء',
    hi: 'कंटेनर का पोर्ट गेट पर निरीक्षण हो रहा है',
  },
  'No regulatory inspection flags — confirm empty container is dropped off at port terminal': {
    ar: 'لا توجد متطلبات فحص — أكّد تنزيل الحاوية الفارغة في محطة الميناء',
    hi: 'कोई निरीक्षण आवश्यक नहीं — पोर्ट टर्मिनल पर खाली कंटेनर उतारने की पुष्टि करें',
  },
  'Confirm empty container is dropped off at port terminal': {
    ar: 'أكّد تنزيل الحاوية الفارغة في محطة الميناء',
    hi: 'पोर्ट टर्मिनल पर खाली कंटेनर उतारने की पुष्टि करें',
  },
  'Confirm trailer is coupled at the Ramp to move container to the Yard': {
    ar: 'أكّد ربط المقطورة عند الرصيف لنقل الحاوية إلى الساحة',
    hi: 'कंटेनर को यार्ड ले जाने के लिए रैंप पर ट्रेलर जोड़ने की पुष्टि करें',
  },
  'Confirm trailer is coupled at the Yard to move container to the Ramp': {
    ar: 'أكّد ربط المقطورة في الساحة لنقل الحاوية إلى الرصيف',
    hi: 'कंटेनर को रैंप ले जाने के लिए यार्ड में ट्रेलर जोड़ने की पुष्टि करें',
  },
  'Confirm container has been shunted from the Ramp and placed at the Yard': {
    ar: 'أكّد نقل الحاوية من الرصيف ووضعها في الساحة',
    hi: 'रैंप से कंटेनर हटाकर यार्ड में रखने की पुष्टि करें',
  },
  'Confirm container has been shunted from the Yard and placed at the Ramp': {
    ar: 'أكّد نقل الحاوية من الساحة ووضعها على الرصيف',
    hi: 'यार्ड से कंटेनर हटाकर रैंप पर रखने की पुष्टि करें',
  },
  'Choose whether container is placed at Yard or Ramp': {
    ar: 'اختر ما إذا كانت الحاوية في الساحة أو على الرصيف',
    hi: 'चुनें कि कंटेनर यार्ड में रखा गया या रैंप पर',
  },
  'Confirm trailer is uncoupled at the ramp to finish your job': {
    ar: 'أكّد فصل المقطورة عند الرصيف لإنهاء مهمتك',
    hi: 'जॉब पूरा करने के लिए रैंप पर ट्रेलर अलग करने की पुष्टि करें',
  },
  'Confirm trailer is uncoupled at the yard so the container is ready for pickup': {
    ar: 'أكّد فصل المقطورة في الساحة لتصبح الحاوية جاهزة للاستلام',
    hi: 'पुष्टि करें कि यार्ड में ट्रेलर अलग कर दिया गया है ताकि कंटेनर पिकअप के लिए तैयार हो',
  },
  'Confirm container is positioned in yard and ready for pickup': {
    ar: 'أكّد أن الحاوية في الساحة وجاهزة للاستلام',
    hi: 'पुष्टि करें कि कंटेनर यार्ड में है और पिकअप के लिए तैयार है',
  },

  // ── Jobs list ──────────────────────────────────────────────────────────────
  Logout: { ar: 'تسجيل الخروج', hi: 'लॉग आउट' },
  'Active Jobs': { ar: 'المهام النشطة', hi: 'सक्रिय जॉब्स' },
  History: { ar: 'السجل', hi: 'इतिहास' },
  'No active jobs assigned': { ar: 'لا توجد مهام نشطة', hi: 'कोई सक्रिय जॉब असाइन नहीं' },
  'No completed jobs in history': { ar: 'لا توجد مهام مكتملة في السجل', hi: 'इतिहास में कोई पूर्ण जॉब नहीं' },
  'Refresh Now': { ar: 'تحديث الآن', hi: 'अभी रीफ़्रेश करें' },
  'Not Assigned': { ar: 'غير مُسند', hi: 'असाइन नहीं' },
  'Customer:': { ar: 'العميل:', hi: 'ग्राहक:' },
  'Client:': { ar: 'الجهة:', hi: 'क्लाइंट:' },
  'Client Destination:': { ar: 'وجهة الجهة:', hi: 'क्लाइंट गंतव्य:' },
  'Container:': { ar: 'الحاوية:', hi: 'कंटेनर:' },
  'Port Token & Slot:': { ar: 'رمز الميناء والموعد:', hi: 'पोर्ट टोकन और स्लॉट:' },
  'Allowance:': { ar: 'البدل:', hi: 'भत्ता:' },
  Pickup: { ar: 'الاستلام', hi: 'पिकअप' },
  Dropoff: { ar: 'التسليم', hi: 'ड्रॉप-ऑफ़' },
  Navigate: { ar: 'الملاحة', hi: 'नेविगेट' },
  'Proceed to Next Action': { ar: 'الانتقال إلى الإجراء التالي', hi: 'अगले कदम पर जाएँ' },
  '✓ Accept Job →': { ar: '✓ قبول المهمة ←', hi: '✓ जॉब स्वीकार करें →' },
  Accept: { ar: 'قبول', hi: 'स्वीकार करें' },
  Reject: { ar: 'رفض', hi: 'अस्वीकार करें' },
  'Rejecting jobs is turned off for your company': {
    ar: 'رفض المهام غير مفعّل لشركتك',
    hi: 'आपकी कंपनी के लिए जॉब अस्वीकार करना बंद है',
  },
  'Reason for rejecting this job (optional)': {
    ar: 'سبب رفض هذه المهمة (اختياري)',
    hi: 'इस जॉब को अस्वीकार करने का कारण (वैकल्पिक)',
  },
  'Job rejected and returned to dispatch': {
    ar: 'تم رفض المهمة وإعادتها إلى المُرسِل',
    hi: 'जॉब अस्वीकार किया गया और डिस्पैच को लौटाया गया',
  },
  'Could not reject the job': { ar: 'تعذّر رفض المهمة', hi: 'जॉब अस्वीकार नहीं हो सका' },
  'View Completed Job Details →': { ar: 'عرض تفاصيل المهمة المكتملة ←', hi: 'पूर्ण जॉब का विवरण देखें →' },
  '🔒 Inactive — Complete L2 Job First': { ar: '🔒 غير نشط — أكمل مهمة L2 أولاً', hi: '🔒 निष्क्रिय — पहले L2 जॉब पूरा करें' },
  '🔒 Inactive until L2 Job is completed — Complete your assigned L2 Empty Return job first to activate this L1 job.': {
    ar: '🔒 غير نشط حتى اكتمال مهمة L2 — أكمل مهمة إرجاع الحاوية الفارغة L2 أولاً لتفعيل مهمة L1 هذه.',
    hi: '🔒 L2 जॉब पूरा होने तक निष्क्रिय — इस L1 जॉब को सक्रिय करने के लिए पहले अपना L2 खाली वापसी जॉब पूरा करें।',
  },
  'Acknowledge ✓': { ar: 'تأكيد الاستلام ✓', hi: 'स्वीकार करें ✓' },

  // ── Job detail ─────────────────────────────────────────────────────────────
  'Back to My Jobs': { ar: 'العودة إلى مهامي', hi: 'मेरे जॉब्स पर वापस' },
  'Current Status': { ar: 'الحالة الحالية', hi: 'वर्तमान स्थिति' },
  'Port Token & Time Slot': { ar: 'رمز الميناء والموعد', hi: 'पोर्ट टोकन और समय स्लॉट' },
  'Next Action': { ar: 'الإجراء التالي', hi: 'अगला कदम' },
  'Inspection Hold:': { ar: 'إيقاف للفحص:', hi: 'निरीक्षण रोक:' },
  'Updating…': { ar: 'جارٍ التحديث…', hi: 'अपडेट हो रहा है…' },
  '🛃 Held at Port Gate? Mark Under Inspection': {
    ar: '🛃 محتجز عند بوابة الميناء؟ حدّد "قيد الفحص"',
    hi: '🛃 पोर्ट गेट पर रोका गया? "निरीक्षण में" चुनें',
  },
  '✓ Direct Completion from Ramp (Ready for Pickup)': {
    ar: '✓ إكمال مباشر من الرصيف (جاهزة للاستلام)',
    hi: '✓ रैंप से सीधा पूर्ण करें (पिकअप के लिए तैयार)',
  },

  // ── Status shown (L1 → L2 Workflow with Remain Coupled) ─────────────────────
  Assigned: { ar: 'مُسندة', hi: 'असाइन किया गया' },
  'Re-assigned': { ar: 'أُعيد إسنادها', hi: 'पुनः असाइन' },
  'Accepted & Moving to Container Location': {
    ar: 'تم القبول ومتجه إلى موقع الحاوية',
    hi: 'स्वीकृत और कंटेनर स्थान की ओर जा रहे हैं',
  },
  'Reached Terminal & Waiting for Container': {
    ar: 'وصلت إلى المحطة وبانتظار الحاوية',
    hi: 'टर्मिनल पहुँचे और कंटेनर की प्रतीक्षा',
  },
  'Container Picked (L2)': { ar: 'تم استلام الحاوية (L2)', hi: 'कंटेनर उठाया गया (L2)' },
  'Trailer Attached & Moving to Ramp': {
    ar: 'تم ربط المقطورة ومتجه إلى الرصيف',
    hi: 'ट्रेलर जोड़ा गया और रैंप की ओर जा रहे हैं',
  },
  'Trailer attached & Moving to Yard': {
    ar: 'تم ربط المقطورة ومتجه إلى الساحة',
    hi: 'ट्रेलर जोड़ा गया और यार्ड की ओर जा रहे हैं',
  },
  'Waiting for Inspection': { ar: 'بانتظار الفحص', hi: 'निरीक्षण की प्रतीक्षा' },
  'Container Picked & En Route to Warehouse': {
    ar: 'تم استلام الحاوية وفي الطريق إلى المستودع',
    hi: 'कंटेनर उठाया गया और वेयरहाउस के रास्ते में',
  },
  'At Port Terminal': { ar: 'في محطة الميناء', hi: 'पोर्ट टर्मिनल पर' },
  'Reached Location & Placed @ Ramp': {
    ar: 'وصلت إلى الموقع ووُضعت على الرصيف',
    hi: 'स्थान पर पहुँचे और रैंप पर रखा',
  },
  'Reached Customer Loc, Placed @ Yard': {
    ar: 'وصلت إلى موقع العميل، وُضعت في الساحة',
    hi: 'ग्राहक स्थान पहुँचे, यार्ड में रखा',
  },
  'Coupled, Unloading in Progress': { ar: 'مربوطة، التفريغ جارٍ', hi: 'जुड़ा हुआ, अनलोडिंग जारी' },
  'Coupled, Loading in Progress': { ar: 'مربوطة، التحميل جارٍ', hi: 'जुड़ा हुआ, लोडिंग जारी' },
  'Coupled at Yard': { ar: 'مربوطة في الساحة', hi: 'यार्ड में जुड़ा हुआ' },
  'Coupled at Yard, Awaiting Return': {
    ar: 'مربوطة في الساحة، بانتظار الإرجاع',
    hi: 'यार्ड में जुड़ा हुआ, वापसी की प्रतीक्षा',
  },
  'Placed @ Ramp (shunted)': { ar: 'وُضعت على الرصيف (منقولة)', hi: 'रैंप पर रखा (शंट किया गया)' },
  'Placed @ Yard (shunted)': { ar: 'وُضعت في الساحة (منقولة)', hi: 'यार्ड में रखा (शंट किया गया)' },
  'Unloading Completed, Awaiting Return': {
    ar: 'اكتمل التفريغ، بانتظار الإرجاع',
    hi: 'अनलोडिंग पूरी, वापसी की प्रतीक्षा',
  },
  'Loading Completed, Awaiting Return': {
    ar: 'اكتمل التحميل، بانتظار الإرجاع',
    hi: 'लोडिंग पूरी, वापसी की प्रतीक्षा',
  },
  'Shunting to Yard': { ar: 'النقل إلى الساحة', hi: 'यार्ड की ओर शंटिंग' },
  'Shunting to Ramp': { ar: 'النقل إلى الرصيف', hi: 'रैंप की ओर शंटिंग' },
  'Trailer Detached, Unloading in Progress': {
    ar: 'تم فصل المقطورة، التفريغ جارٍ',
    hi: 'ट्रेलर अलग किया गया, अनलोडिंग जारी',
  },
  'Trailer Detached, Loading in Progress': {
    ar: 'تم فصل المقطورة، التحميل جارٍ',
    hi: 'ट्रेलर अलग किया गया, लोडिंग जारी',
  },
  'Trailer Detached @ Yard': { ar: 'تم فصل المقطورة في الساحة', hi: 'यार्ड में ट्रेलर अलग किया गया' },
  'Detached at Ramp': { ar: 'فُصلت على الرصيف', hi: 'रैंप पर अलग किया गया' },
  'Job Completed': { ar: 'اكتملت المهمة', hi: 'जॉब पूरा हुआ' },
  'MT Reassign to Yard': { ar: 'إعادة إسناد فارغة إلى الساحة', hi: 'खाली (MT) यार्ड के लिए पुनः असाइन' },
  'FCL Reassign to Yard': { ar: 'إعادة إسناد ممتلئة إلى الساحة', hi: 'भरा (FCL) यार्ड के लिए पुनः असाइन' },
  'MT Reassign to Ramp': { ar: 'إعادة إسناد فارغة إلى الرصيف', hi: 'खाली (MT) रैंप के लिए पुनः असाइन' },
  'FCL Reassign to Ramp': { ar: 'إعادة إسناد ممتلئة إلى الرصيف', hi: 'भरा (FCL) रैंप के लिए पुनः असाइन' },
  'MT Reassign': { ar: 'إعادة إسناد فارغة', hi: 'खाली (MT) पुनः असाइन' },
  'FCL Reassign': { ar: 'إعادة إسناد ممتلئة', hi: 'भरा (FCL) पुनः असाइन' },

  // ── Remain Coupled buttons, steps and pop-ups ──────────────────────────────
  'Remain Coupled': { ar: 'البقاء مربوطًا', hi: 'जुड़ा रहने दें' },
  'Waiting for Port Token': { ar: 'بانتظار تصريح الميناء', hi: 'पोर्ट टोकन की प्रतीक्षा' },
  "Don't leave yet. Stay with the container: dispatch is booking the port token.": {
    ar: 'لا تغادر بعد. ابقَ مع الحاوية: فريق الإرسال يحجز تصريح الميناء.',
    hi: 'अभी न निकलें। कंटेनर के साथ रहें: डिस्पैच पोर्ट टोकन बुक कर रहा है।',
  },
  'This screen moves on by itself as soon as the token is booked. You will get a notification.': {
    ar: 'تنتقل هذه الشاشة تلقائيًا بمجرد حجز التصريح. ستصلك إشعار.',
    hi: 'टोकन बुक होते ही यह स्क्रीन अपने आप आगे बढ़ जाएगी। आपको सूचना मिलेगी।',
  },
  '⏳ Waiting for Port Token →': { ar: '⏳ بانتظار تصريح الميناء ←', hi: '⏳ पोर्ट टोकन की प्रतीक्षा →' },
  'Unloading Complete': { ar: 'اكتمل التفريغ', hi: 'अनलोडिंग पूरी' },
  'Loading Complete': { ar: 'اكتمل التحميل', hi: 'लोडिंग पूरी' },
  'Return Empty to Port': { ar: 'إرجاع الفارغة إلى الميناء', hi: 'खाली कंटेनर पोर्ट पर लौटाएँ' },
  'Return FCL to Port': { ar: 'إرجاع الممتلئة إلى الميناء', hi: 'भरा कंटेनर (FCL) पोर्ट पर लौटाएँ' },
  'Move to Yard': { ar: 'النقل إلى الساحة', hi: 'यार्ड में ले जाएँ' },
  'Move to Ramp': { ar: 'النقل إلى الرصيف', hi: 'रैंप पर ले जाएँ' },
  'Tap when the customer has finished unloading the container': {
    ar: 'اضغط عندما ينتهي العميل من تفريغ الحاوية',
    hi: 'जब ग्राहक कंटेनर की अनलोडिंग पूरी कर ले, तब टैप करें',
  },
  'Tap when the customer has finished loading the container': {
    ar: 'اضغط عندما ينتهي العميل من تحميل الحاوية',
    hi: 'जब ग्राहक कंटेनर की लोडिंग पूरी कर ले, तब टैप करें',
  },
  'The job continues as the L2 on this truck. Wait here until dispatch books the port token': {
    ar: 'تستمر المهمة كـ L2 بهذه الشاحنة. انتظر هنا حتى يحجز فريق الإرسال تصريح الميناء',
    hi: 'जॉब इसी ट्रक पर L2 के रूप में जारी रहेगा। डिस्पैच के पोर्ट टोकन बुक करने तक यहीं रुकें',
  },
  'Confirm the container is placed at the Yard': {
    ar: 'أكّد أن الحاوية وُضعت في الساحة',
    hi: 'पुष्टि करें कि कंटेनर यार्ड में रखा गया है',
  },
  'Confirm the container is placed at the Ramp': {
    ar: 'أكّد أن الحاوية وُضعت على الرصيف',
    hi: 'पुष्टि करें कि कंटेनर रैंप पर रखा गया है',
  },
  'Move the coupled container from the Yard to the Ramp yourself': {
    ar: 'انقل الحاوية المربوطة من الساحة إلى الرصيف بنفسك',
    hi: 'जुड़े हुए कंटेनर को स्वयं यार्ड से रैंप पर ले जाएँ',
  },
  'Keep the trailer coupled to the container? Your truck stays on this job until the container leaves.': {
    ar: 'هل تريد إبقاء المقطورة مربوطة بالحاوية؟ تبقى شاحنتك على هذه المهمة حتى تغادر الحاوية.',
    hi: 'क्या ट्रेलर को कंटेनर से जुड़ा रहने दें? कंटेनर निकलने तक आपका ट्रक इसी जॉब पर रहेगा।',
  },
  'Reason for moving the container to the yard (required)': {
    ar: 'سبب نقل الحاوية إلى الساحة (مطلوب)',
    hi: 'कंटेनर को यार्ड में ले जाने का कारण (आवश्यक)',
  },
  'A reason is required to move the container to the yard.': {
    ar: 'يلزم ذكر سبب لنقل الحاوية إلى الساحة.',
    hi: 'कंटेनर को यार्ड में ले जाने के लिए कारण आवश्यक है।',
  },
  'Take the empty container straight to the port on this truck?': {
    ar: 'هل تأخذ الحاوية الفارغة مباشرة إلى الميناء بهذه الشاحنة؟',
    hi: 'क्या खाली कंटेनर को इसी ट्रक से सीधे पोर्ट ले जाएँ?',
  },
  'Take the loaded container straight to the port on this truck?': {
    ar: 'هل تأخذ الحاوية المحمّلة مباشرة إلى الميناء بهذه الشاحنة؟',
    hi: 'क्या भरे हुए कंटेनर को इसी ट्रक से सीधे पोर्ट ले जाएँ?',
  },
  'Job continues as the L2 return to port': {
    ar: 'تستمر المهمة كإرجاع L2 إلى الميناء',
    hi: 'जॉब L2 पोर्ट वापसी के रूप में जारी है',
  },
  'Trailer remains coupled': { ar: 'المقطورة لا تزال مربوطة', hi: 'ट्रेलर जुड़ा हुआ है' },

  // ── Remain Coupled phase 2: planned next job ───────────────────────────────
  'Next job after return to port': { ar: 'المهمة التالية بعد العودة إلى الميناء', hi: 'पोर्ट लौटने के बाद अगला जॉब' },
  'It starts automatically when you tap Return to Port. Move to Yard or Trailer Detached cancels it.': {
    ar: 'تبدأ تلقائيًا عند الضغط على "إرجاع إلى الميناء". النقل إلى الساحة أو فصل المقطورة يلغيها.',
    hi: '"पोर्ट पर लौटाएँ" टैप करते ही यह अपने आप शुरू होगा। यार्ड में ले जाने या ट्रेलर अलग करने पर यह रद्द हो जाएगा।',
  },
  'Moving to the yard cancels your planned next job. Continue?': {
    ar: 'نقل الحاوية إلى الساحة يلغي مهمتك التالية المخططة. هل تريد المتابعة؟',
    hi: 'यार्ड में ले जाने से आपका योजनाबद्ध अगला जॉब रद्द हो जाएगा। जारी रखें?',
  },
  'Job continues as the L2; your planned next job starts after the drop': {
    ar: 'تستمر المهمة كـ L2؛ تبدأ مهمتك التالية المخططة بعد التنزيل',
    hi: 'जॉब L2 के रूप में जारी है; कंटेनर उतारने के बाद आपका अगला जॉब शुरू होगा',
  },
  'Job continues as the L2. Your planned next job could not start; dispatch will assign your next job.': {
    ar: 'تستمر المهمة كـ L2. تعذّر بدء مهمتك التالية المخططة؛ سيُسند لك قسم الإرسال مهمتك التالية.',
    hi: 'जॉब L2 के रूप में जारी है। आपका योजनाबद्ध अगला जॉब शुरू नहीं हो सका; डिस्पैच आपका अगला जॉब असाइन करेगा।',
  },

  // ── Emergency SOS ──────────────────────────────────────────────────────────
  'Emergency SOS': { ar: 'نداء استغاثة طارئ', hi: 'आपातकालीन SOS' },
  'Send an emergency SOS?': { ar: 'هل تريد إرسال نداء استغاثة طارئ؟', hi: 'क्या आपातकालीन SOS भेजें?' },
  'The control room will be alerted right away with your name, vehicle and location.': {
    ar: 'سيتم تنبيه غرفة التحكم فورًا باسمك ومركبتك وموقعك.',
    hi: 'कंट्रोल रूम को आपके नाम, वाहन और स्थान के साथ तुरंत सूचना दी जाएगी।',
  },
  'Send SOS': { ar: 'إرسال نداء الاستغاثة', hi: 'SOS भेजें' },
  'Medical emergency': { ar: 'حالة طبية طارئة', hi: 'मेडिकल इमरजेंसी' },
  'Someone is injured or ill': { ar: 'يوجد شخص مصاب أو مريض', hi: 'कोई घायल या बीमार है' },
  'Sending SOS…': { ar: 'جارٍ إرسال نداء الاستغاثة…', hi: 'SOS भेजा जा रहा है…' },
  'Keep the app open.': { ar: 'أبقِ التطبيق مفتوحًا.', hi: 'ऐप खुला रखें।' },
  'SOS sent': { ar: 'تم إرسال نداء الاستغاثة', hi: 'SOS भेज दिया गया' },
  'The control room has been alerted. Stay safe and keep your phone with you.': {
    ar: 'تم تنبيه غرفة التحكم. ابقَ في مكان آمن واحتفظ بهاتفك معك.',
    hi: 'कंट्रोल रूम को सूचना दे दी गई है। सुरक्षित रहें और फ़ोन अपने पास रखें।',
  },
  'Incident number:': { ar: 'رقم الحادث:', hi: 'घटना संख्या:' },
  'Your location could not be included. Tell the control room where you are when they call.': {
    ar: 'تعذّر إرفاق موقعك. أخبر غرفة التحكم بمكانك عندما تتصل بك.',
    hi: 'आपका स्थान शामिल नहीं हो सका। कंट्रोल रूम का कॉल आने पर बताएँ कि आप कहाँ हैं।',
  },
  'SOS not confirmed': { ar: 'لم يتم تأكيد نداء الاستغاثة', hi: 'SOS की पुष्टि नहीं हुई' },
  'Your session has ended, so the SOS was not sent. Call for help now, then sign in again.': {
    ar: 'انتهت جلستك، لذلك لم يُرسل نداء الاستغاثة. اتصل لطلب المساعدة الآن، ثم سجّل الدخول من جديد.',
    hi: 'आपका सत्र समाप्त हो गया है, इसलिए SOS नहीं भेजा गया। अभी मदद के लिए कॉल करें, फिर दोबारा साइन इन करें।',
  },
  'We could not confirm that your SOS reached the control room. Try again, or call for help now.': {
    ar: 'تعذّر التأكد من وصول نداء الاستغاثة إلى غرفة التحكم. حاول مرة أخرى أو اتصل لطلب المساعدة الآن.',
    hi: 'हम पुष्टि नहीं कर सके कि आपका SOS कंट्रोल रूम तक पहुँचा। दोबारा कोशिश करें या अभी मदद के लिए कॉल करें।',
  },
  'Try SOS again': { ar: 'إعادة إرسال نداء الاستغاثة', hi: 'SOS दोबारा भेजें' },
  'Call police': { ar: 'اتصل بالشرطة', hi: 'पुलिस को कॉल करें' },
  'Call ambulance': { ar: 'اتصل بالإسعاف', hi: 'एम्बुलेंस को कॉल करें' },
  Cancel: { ar: 'إلغاء', hi: 'रद्द करें' },
  Close: { ar: 'إغلاق', hi: 'बंद करें' },
};

/** Patterns for text that carries a dynamic part ($1, $2…). */
const DRIVER_JOBS_TEMPLATES: Array<{ re: RegExp; ar: string; hi: string }> = [
  {
    re: /^Regulatory inspection required \((.+)\) — proceed to inspection bay \(attach photos if required\)$/,
    ar: 'فحص تنظيمي مطلوب ($1) — توجّه إلى منطقة الفحص (أرفق الصور إذا لزم الأمر)',
    hi: 'नियामक निरीक्षण आवश्यक ($1) — निरीक्षण स्थल पर जाएँ (ज़रूरत हो तो फ़ोटो लगाएँ)',
  },
  {
    re: /^Regulatory inspection required \((.+)\) — proceed to gate inspection$/,
    ar: 'فحص تنظيمي مطلوب ($1) — توجّه إلى فحص البوابة',
    hi: 'नियामक निरीक्षण आवश्यक ($1) — गेट निरीक्षण के लिए जाएँ',
  },
  {
    re: /^Next update available in (\d+:\d{2})$/,
    ar: 'التحديث التالي متاح بعد $1',
    hi: 'अगला अपडेट $1 में उपलब्ध',
  },
  {
    re: /^Please wait (\d+:\d{2}) before the next status update\.$/,
    ar: 'يرجى الانتظار $1 قبل تحديث الحالة التالي.',
    hi: 'अगले स्टेटस अपडेट से पहले कृपया $1 प्रतीक्षा करें।',
  },
];

export function translateDriverJobsText(text: string, language: MobileLanguage): string {
  if (!text || language === 'en') return text;
  const hit = DRIVER_JOBS_TRANSLATIONS[text];
  if (hit) return hit[language] || text;
  for (const t of DRIVER_JOBS_TEMPLATES) {
    const m = text.match(t.re);
    if (m) return t[language].replace(/\$(\d)/g, (_, i: string) => m[Number(i)] ?? '');
  }
  return text;
}
