# خطة تنفيذ بروتوكول علامة الاستفهام الإدراكية (Cognitive Question Mark - CQM)

> **المرجع:** `بروتوكول علامة الاستفهام.docx`  
> **النطاق الحالي:** **المستخدم (الراكب `RIDER`)** و**الكابتن المعلن (`CAPTAIN`)** فقط، مع الحفاظ التام على التصميم الحالي (`Layout`, `Grid`, `Spacing`, `Dimensions`, `Design Tokens`) ودعم اللغتين (`ar` / `en`) عبر `next-intl` بدون إعادة تحميل الصفحة.

---

## Phase 0: البنية التحتية المشتركة (Shared CQM Foundation)

- **المخرجات الأساسية:**
  1. إنشاء مكون مشترك موحّد لزر علامة الاستفهام (`CqmHelpTrigger` + نافذة العرض المنبثقة) يلتزم بألوان وخطوط النظام الحالية ويُدمج في طرف الكارت دون التأثير على التخطيط أو المسافات.
  2. تجهيز مفاتيح الترجمة الموحدة تحت `cqm.*` في ملفات الترجمة (`ar` / `en`) بحيث تتحدث فورياً عند تغيير اللغة من الهيدر.
  3. وضع قاعدة تدقيق لتنظيف النصوص التوضيحية الزائدة المكررة فقط، مع **الاحتفاظ التام** برسائل التحقق (Validation)، الأخطاء، والتحذيرات التشغيلية.

---

## Role 1: الكابتن المعلن (`CAPTAIN`)
**المسارات:** `/captain` · `/captain/contract`

### Phase 1.1: التنقل العام وتأهيل الحساب (Navigation & Onboarding)
- **الصفحات والمكونات:**
  - الرأس والتنقل: `captain-header.tsx` · `captain-bottom-nav.tsx` · `captain-banners.tsx`
  - شاشات الأمان والحالة: `captain-security-screens.tsx`
  - مسار التسجيل والتأهيل: `captain-onboarding.tsx` · `captain-personal-step.tsx` · `captain-vehicle-step.tsx` · `captain-affiliation-step.tsx` · `captain-activation-step.tsx`
- **المطلوب:** إضافة `?` على بطاقات خطوات التأهيل، مؤشر الحالة أعلى الشاشة، وشرح أزرار الإجراءات دون تغيير هيكل الخطوات.

### Phase 1.2: رادار الطلبات والتسعير وتقديم العروض (Radar, Pricing & Bidding)
- **الصفحات والمكونات:**
  - شاشة الرادار والخريطة: `radar-map-view.tsx` · `radar-requests-queue.tsx` · `radar-request-card.tsx` · `radar-broadcast-accordion.tsx` · `radar-coords-accordion.tsx`
  - تسعير الكابتن ومؤشر السوق: `price-per-km-setup-modal.tsx` · `tariff-mode-selector.tsx` · `tariff-comparison-grid.tsx` · `tariff-short-distances-section.tsx` · `market-status-indicator.tsx`
  - تقديم العرض والمزايدة: `bidding-proposal-sheet.tsx` · `bidding-offer-stepper.tsx` · `bidding-pricing-selector.tsx` · `bidding-fare-card.tsx` · `bidding-meter-details-panel.tsx` · `radar-offer-confirm-modal.tsx`
- **المطلوب:** توضيح معنى مؤشر نشاط السوق، الفرق بين أوضاع التسعير (`حر` / `التطبيق` / `تاكسي`)، تفاصيل العداد، وتنظيف الشروحات الطويلة أسفل الحقول مع إبقاء تحذيرات السوق وتأخير الـ 3 دقائق.

### Phase 1.3: المحفظة والشحن والباقة الإعلانية (Wallet & Ads Package)
- **الصفحات والمكونات:**
  - المحفظة والشحن: `driver-wallet-tab.tsx` · `driver-wallet-balance-card.tsx` · `driver-wallet-recharge-section.tsx` · `driver-wallet-delegate-card.tsx` · `driver-wallet-receipts-list.tsx`
  - الباقة والإعلانات: `launch-package-free-trial-banner.tsx` · `captain-ad-package-modal.tsx` · `captain-ads-seats-manager.tsx` · `captain-ads-seats-grid.tsx` · `captain-ad-edit-modal.tsx`
- **المطلوب:** إضافة `?` على بطاقة الرصيد، قنوات الشحن، الإيصالات، الباقة الافتتاحية، ومقاعد الإعلانات لشرح كيفية التفعيل والشحن واستخدام المقاعد.

### Phase 1.4: الحساب والمركبة والسجل القانوني والرحلة النشطة (Profile, Contract & Active Trip)
- **الصفحات والمكونات:**
  - تبويب حسابي: `driver-profile-tab.tsx` · `driver-account-panel.tsx` · `driver-vehicle-panel.tsx` · `driver-tariff-panel.tsx` · `driver-privacy-policy-panel.tsx` · `blocked-riders-section.tsx`
  - السجل القانوني والعقد: `driver-contract-panel.tsx` · `/captain/contract`
  - الرحلة النشطة والتقييم: `active-trip-tracker.tsx` · `active-trip-header-card.tsx` · `active-trip-actions-panel.tsx` · `active-trip-cancel-section.tsx` · `pickup-navigation-map.tsx` · `driver-rating-modal.tsx`
- **المطلوب:** شرح حقول الملف والمركبة والتعريفة وسياسة الخصوصية، أزرار الرحلة النشطة (الوصول، بدء الرحلة، الإنهاء، الإلغاء)، وبطاقة التقييم.

---

## Role 2: المستخدم / الراكب (`RIDER`)
**المسارات:** `/rider` · `/rider/contract` · `/track`

### Phase 2.1: الخريطة الرئيسية واختيار الوجهة (Idle Map & Destination Selection)
- **الصفحات والمكونات:**
  - الخريطة والواجهة الافتتاحية: `idle-map-screen.tsx` · `rider-map.tsx` · `destination-welcome-modal.tsx`
  - تحديد الوجهة: `destination-selection-screen.tsx` · `destination-search-panel.tsx` · `destination-area-picker.tsx` · `destination-confirmed-location-card.tsx` · `destination-trip-summary.tsx` · `destination-accuracy-accordion.tsx`
- **المطلوب:** إضافة `?` على بطاقة البحث عن الوجهة، دقة تحديد الموقع، وملخص الرحلة قبل إرسال الطلب.

### Phase 2.2: استقبال العروض والمقارنة (Receiving Offers & Gallery)
- **الصفحات والمكونات:**
  - شاشة العروض: `receiving-offers-screen.tsx` · `receiving-offers-scanning-view.tsx` · `receiving-offers-list-view.tsx`
  - بطاقات العروض: `offer-card.tsx` · `offer-card-captain.tsx` · `offer-card-price.tsx` · `offer-card-countdown-bar.tsx` · `offer-gallery.tsx` · `captain-offer-card.tsx`
- **المطلوب:** شرح آلية المسح والانتظار، قراءة تفاصيل عرض الكابتن، مدة صلاحية العرض، وأزرار القبول أو الرفض.

### Phase 2.3: الرحلة النشطة والتتبع والطوارئ والإعلانات (Active Trip, Tracking & Ads)
- **الصفحات والمكونات:**
  - شاشة الرحلة النشطة: `trip-active-screen.tsx` · `trip-active-header.tsx` · `trip-vehicle-card.tsx` · `trip-destination-card.tsx` · `trip-actions-panel.tsx` · `trip-mutual-cancel-banner.tsx`
  - التتبع والطوارئ: `/track` · `emergency-contact-dialog.tsx` · `emergency-consent-dialog.tsx` · `captain-cancelled-dialog.tsx`
  - النهر الإعلاني: `trip-river-ads-track.tsx` · `trip-jump-ad-card.tsx` · `captain-trip-ads-viewer.tsx`
- **المطلوب:** إضافة `?` لشرح بيانات المركبة، أزرار التواصل والطوارئ، الإلغاء المتبادل، وتتبع الرحلة.

### Phase 2.4: القائمة الجانبية وسجلات الراكب (Sidebar, History & Legal)
- **الصفحات والمكونات:**
  - القائمة الجانبية: `app-sidebar.tsx` · `desktop-rider-sidebar.tsx` · `rider-sidebar-operations.tsx`
  - السجلات والمفضلة: `recent-trips-section.tsx` · `saved-captains-section.tsx` · `rider-favorite-drivers.tsx` · `portfolio-modal.tsx` · `driver-sovereign-card.tsx` · `/rider/contract`
- **المطلوب:** توضيح أقسام السجلات، الكباتن المفضلين، وتثبيت التطبيق (`rider-pwa-install-modal.tsx`).

---

## Phase 3: المراجعة النهائية والاختبار (QA & Compliance Gate)
1. **التحقق البصري:** التأكد من عدم حدوث أي تغيير في الـ Layout، الـ Grid، المسافات، أو أحجام الكروت في شاشات الكابتن والمستخدم.
2. **التحقق اللغوي:** اختبار التبديل الفوري بين العربية (`RTL`) والإنجليزية (`LTR`) من الهيدر على كل النوافذ المنبثقة.
3. **التحقق الهندسي:** التأكد من التزام جميع الملفات المعدّلة والجديدة بسقف الـ 250 سطراً (`AGENTS.md`) واجتياز `tsc --noEmit` و`npm run test:unit`.
