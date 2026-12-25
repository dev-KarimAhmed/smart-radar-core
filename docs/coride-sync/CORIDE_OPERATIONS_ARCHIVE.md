# أرشيف عمليات قطاع المزامنة المعزول (`Co-Ride Sync Operations Archive`)

* **نطاق الأرشيف:** أرشيف سيادي معزول مخصّص حصراً لعمليات قطاع المزامنة (`Co-Ride Sync`) داخل `docs/coride-sync/`، تطبيقاً لقاعدة نزاهة المسار (`Article 100` / `Rule 99`) وبصفر مساس بـ `src/SOVEREIGN_CODE_ARCHIVE.md` أو أي قطاع خارج المزامنة.
* **العقيدة المرجعية الحاكمة:** `BINKOM-AD-NETWORK-DOCTRINE-V1.0` (`0%` عمولة، `0%` خصومات مفروضة، `0` غرامات، `0` تدخل في النزاعات، لا تحصيل ولا عهدة مالية لدى الشبكة، توافق ذاتي إلكتروني، `0` استدعاءات `LLM`، وإغلاق مزدوج `"false"` + فصل كامل عن قواعد البيانات الحية `501 SANDBOX_MODE_LIVE_DB_UNBOUND`).

---

## 1) القيد التنفيذي الأحدث — المرحلة السادسة (`CMD-HARDENING-PHASE6-F5-06`)

* **التاريخ:** `2026-12-08`
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — تصدير فقط بلا تنفيذ على DB الحية)**
* **المرجع الاستخباراتي المعتمد:** `INT-FORENSIC-CORIDE-2026-12-08-005` — *«كشف الحساب المصرفي المرجعي لمقاطع المزامنة»* (`F5-01..F5-08` و`RC-F5-01..RC-F5-05`)
* **الحوكمة التنفيذية المطبّقة:**
  * **توحيد البطاقات (`Article 100 — Card Consolidation`):** تأسيس مكوّن بطاقة مرجعية وحيد وموحّد المصدر والترجمة العربية (`CorideSovereignStatementCard.tsx`) يخدم أدوار الكابتن (`CAPTAIN`) والراكب (`RIDER`) وملخص التدقيق (`AUDIT_SUMMARY`) دون توليد بطاقات مكرّرة.
  * **الحقن الجراحي وسقف الأسطر (`Protocol 14`):** حقن جراحي في الموضع (`in situ`) مع التزام قطعي بسقف `<= 350` سطراً في جميع الملفات المعزولة الـ `88` وتجميد كامل لـ `CSS` على جميع المكوّنات القائمة، والالتزام بلوحة الألوان المعتمدة (`Charcoal/Navy/Deep Navy` + `Teal/Emerald/Royal Blue`) في البطاقة الجديدة.

### أ. الملخص الهندسي والوظيفي لما أُنجِز في `CMD-HARDENING-PHASE6-F5-06`
1. **إغلاق `F5-01` و`F5-02` (توحيد المحاسبة والمحركين A + B في وحدات صغرى صحيحة):**
   * بناء `coride-statement-engine.ts` (صالح للمتصفح `100%`) لتوحيد احتساب المقطع المنفرد (`100%`) والمقطع المشترك (`perKm + perMinute` مع مصفوفة `S×S` أو الخصم الاختياري)، وتمديد `calculateSharedDistanceSegmentFare` في `coride-seat-capacity-and-matrix.ts` بدعم اختياري للزمن مع توافق عكسي كامل.
   * إضافة `10` أعمدة محاسبية مرجعية وقيد فحص `coride_legs_statement_metrics_valid` وفهرس `idx_coride_legs_passenger_completed` والدالتين الذريتين `coride_compute_leg_fare_minor` و`coride_upsert_leg_statement_atomic` (مع الحفاظ على التوقيع العكسي ذي `13` وسيطاً لـ `coride_upsert_leg_atomic`) في الهجرة #14 (`20261208100000_coride_sync_hardening_b14.sql`).
2. **إغلاق `F5-03` (التعددية الآمنة للعملات وإزالة التثبيت الصلب لـ `د.أ`):**
   * إضافة `currencyCode` (`ISO-4217`) و`minorUnitsPerMajor` (`100 | 1000`) إلى `CaptainPricingSnapshot` والتحقق الصارم منهما في `strict-payload-guard.ts`، وربط `BoardingSequenceController.tsx` بـ `resolveCurrencyFormatConfig` دون أي تعديل على `styles`.
3. **إغلاق `F5-04` و`RC-F5-03` (نقطة قراءة كشف الحساب المرجعي وفق الدور ونافذة `72` ساعة):**
   * إضافة دالة `coride_get_participant_statement_atomic` في `b14.sql`، ومعالج `handleStatementRequest` في `coride-api-handlers.ts`، ومسار `GET /api/coride-sync/statement` المغلق مزدوجاً (`403` عند الإغلاق / `501` في المحاكاة / `piiStripped: true` / `subjectTo72hPurge: true` / `0%` عمولة).
4. **إغلاق `F5-07` (سقف الحد الأدنى في `consentSnapshot`):**
   * رفض أي حجز يحمل `baseFareBeforeDiscount < minimumFare` برمز `INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM` في كلٍّ من `coride_reserve_seat_atomic` (`b14.sql`) و`SemiVirtualCorideStore` (`semi-virtual-store.ts`).
5. **إغلاق `F5-08` و`RC-F5-01` و`RC-F5-04` (بصمة المطابقة التاريخية واستمرارية سجل النزول):**
   * تنفيذ `buildReconciledSovereignStatement` و`computeCanonicalStatementDigest` (`STMT-****************`) مع التحقق من تطابق المجموع التراكمي `Σ(finalFareMinor) === totalSettledMinor` وتصدير نص عربي محلي على الحافة.
   * تأسيس `CorideSovereignStatementCard.tsx` وتراكم `dropoffHistory` في `BoardingSequenceController.tsx` دون مسح أجر الراكب السابق عند نزول الراكب اللاحق.

### ب. جرد الملفات الممسوسة ضمن نطاق `CMD-HARDENING-PHASE6-F5-06` (`18` ملفاً حصراً — صفر تعديل خارج قطاع المزامنة)
* **ملفات جديدة (`7` ملفات):**
  1. `src/features/coride-sync/services/coride-statement-engine.ts`
  2. `src/features/coride-sync/components/CorideSovereignStatementCard.tsx`
  3. `supabase/migrations/20261208100000_coride_sync_hardening_b14.sql`
  4. `docs/coride-sync/verify_coride_sync_b14.sql`
  5. `src/app/api/coride-sync/statement/route.ts`
  6. `src/features/coride-sync/services/coride-sync-phase6-f5-statement.test.ts`
  7. `docs/coride-sync/CORIDE_OPERATIONS_ARCHIVE.md`
* **ملفات محدّثة جراحياً في الموضع (`11` ملفاً):**
  1. `src/features/coride-sync/types.ts`
  2. `src/features/coride-sync/services/strict-payload-guard.ts`
  3. `src/features/coride-sync/services/coride-seat-capacity-and-matrix.ts`
  4. `src/features/coride-sync/services/coride-api-handlers.ts`
  5. `src/features/coride-sync/services/semi-virtual-store.ts`
  6. `src/features/coride-sync/components/BoardingSequenceController.tsx`
  7. `src/features/coride-sync/contract.ts`
  8. `src/features/coride-sync/server-contract.ts`
  9. `src/features/coride-sync/services/coride-sync-phase3-readiness-audit.test.ts`
  10. `docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`
  11. `docs/coride-sync/PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md`

### ج. البنود الخارجة عن قطاع المزامنة (مصنّفة رسمياً: «قيد قرار قيادي / تنصيب بشري»)
* **`F5-05` (تكامل كشف دقائق الرادار المدفوعة `consume_captain_radar_minutes` ودفتر الرصيد الخارجي):** يقع خارج قطاع المزامنة؛ لم يُمسّ أي ملف في قطاعات المحفظة أو الحساب أو الكابتن حفاظاً على قاعدة العزل القطعي `[99]`.
* **`F5-06` (مواءمة التصفية الخادمية مع `trips_72h_ledger` و`purge-72h-ledger.ts`):** دالة `coride_purge_expired_72h_records` جاهزة ومعزولة داخل `b10.sql`، بينما ربطها الخارجي بالمهام الإنتاجية يظل قيد قرار قيادي وتنصيب بشري.

---

## 2) الفهرس التاريخي المرجعي لمراحل قطاع المزامنة السابقة (المراحل 1–5)

| المرحلة / الأمر التنفيذي | المرجع الجنائي / الدستوري | النطاق المنجز والمثبّت | حالة التثبيت |
| :--- | :--- | :--- | :---: |
| **التأسيس والدفعات `OP-CORIDE-0004..0038`** | `CORIDE-DECISIVE-REF-V1.0`, `BINKOM-AD-NETWORK-DOCTRINE-V1.0` (`OP-CORIDE-0027..0029`) | النواة المعزولة، `H3` الدقة `9`، `OSRM` الخادمي المحروس، بورصة الإعلانات والتتبع الذري ومصفوفة `S×S`، والهجرات `init..b7` | مكتمل ومعزول |
| **التطهير الدستوري (`OP-CORIDE-0045..0046`)** | `CMD-PURGE-AUDIT-01`, `CMD-CONSTITUTION-PURGE-01`, `INT-FORENSIC-CORIDE-2026-12-06-001` | تصفير `S×S` إلى `0%`، إلغاء `PEND-CORIDE-FIN` أرشيفياً، توحيد نافذة `6–72` ساعة، والهجرة `b8.sql` | مكتمل ومعزول |
| **تحصين المرحلة 2 والتسليم المرحلي (`OP-CORIDE-0047..0048`)** | `CMD-HARDENING-PHASE2-02`, `CMD-PHASE3-STAGING-HANDOVER-03`, `INT-FORENSIC-CORIDE-2026-12-06-002` | إغلاق `F2-01..F2-11`، الهجرة `b9.sql`، بوابة التدقيق الآلي `phase3-readiness-audit.test.ts` ودليل `Staging/Canary` | مكتمل ومعزول |
| **تحصين المرحلة 4 (`CMD-HARDENING-PHASE4-F3-04`)** | `INT-FORENSIC-CORIDE-2026-12-06-003` | إغلاق `F3-01..F3-07` و`RC-CORIDE-01..06` عبر `b10.sql` و`b11.sql` و`coride-exchange-bridge.ts` | مكتمل ومعزول |
| **تحصين المرحلة 5 (`CMD-HARDENING-PHASE5-F4-05`)** | `INT-FORENSIC-CORIDE-2026-12-07-004` | إغلاق `F4-01..F4-06` و`RC-F4-01..06` عبر `b12.sql` و`b13.sql` وترتيب أقفال `UUID` و`lock_timeout='3s'` و`Idempotency-Key` | مكتمل ومعزول |
| **تحصين المرحلة 6 (`CMD-HARDENING-PHASE6-F5-06`)** | `INT-FORENSIC-CORIDE-2026-12-08-005` | كشف الحساب المصرفي المرجعي، توحيد التسعير والعملات، `b14.sql`، `GET /api/coride-sync/statement`، والبطاقة الموحدة (`88` ملفاً معزولاً) | **مكتمل ومؤرشف** |
| **تحصين بروتوكول 13 المكاني (`CMD-HARDENING-P13-SPATIAL-07`)** | `INT-FORENSIC-CORIDE-2026-12-08-006-P13` | استبعاد `G1-A` بأمر المالك، فك `polyline` وبصمة `routeSignature` عند الإنشاء، تقليص تجاوز الطرفين وسقف `2500` خلية `H3` ورفع `Set` وتخزين المقاطع، تقريب إحداثيات ما قبل التثبيت لمركز `H3`، إغلاق المسح فوراً عند `0` مقاعد وربط `maxCount` بسعة المركبة، والهجرة `b15_spatial.sql` بدالة `coride_match_candidates_h3_atomic` (`0` `LLM`) | **مكتمل ومؤرشف** |
| **تحصين الجلسة النشطة وOSRM المقيّد (`CMD-HARDENING-P13-ACTIVE-OSRM-08`)** | `INT-FORENSIC-CORIDE-2026-12-08-007-P13` | إغلاق `S6-A..S6-F`: منع استدعاء `OSRM` عند `0` مقاعد أو تجاوز السعة، تشديد فحص `H3` والموافقة المتبادلة، ذاكرة منع تكرار `TTL` محصورة (`<= 64`)، الترتيب المحلي الدفعي الحتمي، بوابة `POST /api/coride-sync/osrm/verify` المغلقة مزدوجاً، والبطاقة الموحّدة للواجهة الأمامية `ActiveSessionOpportunitiesCard.tsx` (`95` ملفاً معزولاً، `0` `LLM`) | **مكتمل ومؤرشف** |
| **تحصين المسار اليدوي للرحلات القصيرة 150م (`CMD-HARDENING-P13-MANUAL-JOIN-09`)** | `INT-FORENSIC-CORIDE-2026-12-08-008-P13` | إغلاق `M7-A..M7-E`: تسجيل الوقت والموقع (`lat/lng/H3`) و`auto_sync_allowed=false` في الحجز والتدقيق (`b16_manual_join.sql` + المتجر شبه الافتراضي)، فحص مرجعية المسار وعضوية `H3` وحدود `captainCurrentProgress`، إغلاق ثغرة تخطي `isBlockedPair`/`SELF_RESERVATION` عند غياب `passengerId`، وعرض توثيق الموقع والوقت في `ManualShortTripJoinButton.tsx` بلا تعديل `CSS` (`98` ملفاً معزولاً، `0%` خصم) | **مكتمل ومؤرشف** |
| **تحصين تسعير الكابتن وتتابع الصعود وبقاء الراكب الأول (`CMD-HARDENING-P13-PRICING-BOARDING-10`)** | `INT-FORENSIC-CORIDE-2026-12-08-009-P13` + توجيه المالك (الاتفاق الشفوي) | إغلاق `P8-A..P8-E`: تجميد الوحدات الصغرى وتمرير `minorUnitsPerMajor` (`100\|1000`)، بطاقة موحّدة `CaptainPricingFreezeCard.tsx`، تثبيت الاتفاق الشفوي خارج النظام بلا بوابة موافقة إلكترونية قبل «بداية الرحلة»، إصلاح انحراف خطوة الراكب الثالث، قيد بقاء الراكب الأول حتى إنزال آخر راكب مع استمرارية خصم المقاطع المشتركة، والهجرة #17 `b17_pricing_boarding.sql` (`103` ملفات معزولة، `0%` خصم/عمولة) | **مكتمل ومؤرشف** |
| **تحصين السعة التراكمية وحالات المركبة وبوابات المزامنة المسبقة (`CMD-HARDENING-P13-CAPACITY-STATE-SCHEDULE-11`)** | `INT-FORENSIC-CORIDE-2026-12-09-010-P13` + تفويض المالك («نفذ الاحدث») | تثبيت النسخة الدستورية الأحدث `6–72` ساعة وإغلاق `V9-A, V9-C..V9-G`: ربط `TripModeSelectorModal` بالمقاعد التراكمية وتأكيد إلغاء قطع `75%`، بطاقة موحّدة `CaptainVehicleStateAndTimerCard.tsx` لحالات المركبة واستعادة `OFFLINE_PRIVATE_TRIP` ومؤقت الـ `10` دقائق غير القسري، مسار `POST /api/coride-sync/captain-state` و`PATCH /api/coride-sync/scheduled-pool` لبوابتي `90–60` و`45–30` دقيقة والتذكير الداخلي `IN_APP_ONLY` (`0` كلفة خارجية)، والهجرة #18 `b18_state_schedule.sql` (`109` ملفات معزولة) | **مكتمل ومؤرشف** |
| **إغلاق انحرافات الدفعة 1 ومواءمة وثائق التشغيل (`CMD-BATCH1-SYNC-CLEANUP-12`)** | تفويض المالك («تفويض الدفعة (1) فقط») + `Article 100` / `Protocol 14` | إصلاح اختباري `op0024` و`op0045` (`111/111` نجاح بلا إضعاف أي حارس) وتحديث `PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md` و`PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md` (`109` ملفات، `9` مسارات، `18` هجرة `init..b18`، `8` أدوات تحقق، وتصحيح مسار `price-per-km-setup-modal.tsx`) بصفر مساس بالنظام الأم | **مكتمل ومؤرشف** |
| **المسار (أ): منفذ الحقن المجرد ومساري دورة الحياة وتكافؤ `LOCK_CAPTAIN` (`CMD-PATH-A-LIFECYCLE-PORT-13`)** | بروتوكول `12` + تفويض المالك («نفذ (أ)») | تأسيس منفذ الاقتران الضعيف `CorideLiveExecutorPort` (`Fail-Closed` بلا `supabase-admin`)، إضافة `POST`/`PATCH /api/coride-sync/trips` و`POST /api/coride-sync/boarding`، إغلاق انحراف `tripId`/`reservationId` في `LOCK_CAPTAIN` (`b10.sql`)، ورفع الجرد إلى `114` ملفاً و`11` مساراً (`33` ملف اختبار / `117` اختباراً) | **مكتمل ومؤرشف** |
| **الأولوية `(0)`: الإغلاق الجنائي الشامل لعيوب `SQL` و`API` (`CMD-FORENSIC-FIX-P0-14`)** | التدقيق الجنائي `SYNC-CMD-01..10` + اعتماد المالك (`Article 100` / `Protocol 14`) | إغلاق العيوب الحرجة والمتوسطة: تصحيح `v_trip.polyline` (`b19` + `verify_b16`)، استرداد المقاعد عند النزول (`b19`)، إعادة دمج `b15_spatial` + `b17` وتصفية `72` ساعة الشاملة وملكية الكابتن `17` وسيطاً (`b20`)، رفض الزاوية `360` (`< 360`)، إعفاء إعادة الإرسال المتطابق، توحيد `ROLE_FORBIDDEN`/`RATE_LIMITED`، `503 USER_BLOCKS_UNBOUND`، وتغطية المسارات الـ `11` (`118` ملفاً / `20` هجرة / `34` ملف اختبار / `121` اختباراً) | **مكتمل ومؤرشف** |
| **الأولوية `(1)`: محوّل `RPC` المحقون وفحص التطابق الآلي `SQL ≡ TS` (`CMD-PRIORITY1-RPC-MAPPER-PORT-15`)** | التصور التفصيلي المعتمد (`Article 100` / `Protocol 14` / `Rule 99`) + أمر المالك («نفذ») | بناء `createCorideRpcExecutorAdapter` و`CORIDE_RPC_SIGNATURE_MANIFEST` للدوال الذرية الـ `17` + `verifyOsrmRoute` بصفر `supabase-admin`، إغلاق فجوات تمرير `p_actor_role` وحقول الجاهزية والمؤقت في المعالجات، إضافة اختبار التطابق الآلي `coride-sync-p1-rpc-parity.test.ts` عبر `init..b20`، ورفع الجرد إلى `120` ملفاً (`35` ملف اختبار / `126` اختباراً) | **مكتمل ومؤرشف** |
| **معالجة التمزقات الشريانية الشاملة (`CMD-ARTERIAL-REMEDIATION-B21-16`)** | التقرير الجنائي للتشابك الشرياني + تفويض المالك («نفذ توصياتك ... موافق ثم الرفع الى ارشيف عمليات المزامنة») | الهجرة #21 `b21_arterial_fixes.sql` (إسقاط `4` تواقيع SQL مكررة غير محصّنة، تفعيل مصفوفة `S×S` وشرط الراكب الثاني في `coride_resolve_shared_discount_percent`، إغلاق `COMPLETED`/`NO_SHOW` في `coride_release_seat_atomic`، وقفل `LOCK_CAPTAIN` الذري بـ `p_reservation_id default null`)، محوّل `409` وتطبيع `camelCase` (`coride-rpc-response-mapper.ts`)، مصنع الربط الموحّد `createCorideLiveRouteDeps` وصدق `/health`، التحقق الخادمي لزمن الحوض المجدول، عميل المتصفح `createCorideApiClient`، رصد التواقيع المكررة آلياً، حذف `13` أرشيف `.zip` متقادم، ورفع الجرد إلى `126` ملفاً (`36` ملف اختبار / `131` اختباراً) | **مكتمل ومؤرشف** |
| **استقلالية مسارات الركاب ودمج خصم التقاطع الحصري للكابتن (`CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17`)** | التوجيه السيادي المعتمد («موافق نفذ ... والرفع الى الارشيف») + `Article 100` / `Protocol 14` / `Rule 99` | بناء محرك تجزئة مقاطع التقاطع `coride-overlap-route-engine.ts` (`P1→P5`/`P1→P3`/`P2→P4` مع حفظ رابط وبداية ونهاية وقيمة كل راكب منفصلة، خصم الكابتن حصراً على `k >= 2` و`0%` على المقطع المنفرد `k = 1`، وترجمة عربية موحدة)، حظر `9` مفاتيح لتقديم أو تفاوض السعر والخصم من الراكب في `strict-payload-guard.ts` والهجرة #22 `b22_overlap_independence.sql`، تجميد ثوابت العقيدة في `coride-sovereign-doctrine.ts`، أداة التحقق #11 `verify_coride_sync_b22_overlap_independence.sql`، ورفع الجرد المعزول إلى `130` ملفاً (`37` ملف اختبار / `136` اختباراً) | **مكتمل ومؤرشف** |

---

## 3) القيد التنفيذي السابق — تحصين بروتوكول (13) المكاني (`CMD-HARDENING-P13-SPATIAL-07`)

* **التاريخ:** `2026-12-08` | **المرجع الجنائي:** `INT-FORENSIC-CORIDE-2026-12-08-006-P13`
* **النطاق المعتمد والمستبعد بأمر المالك:**
  * **مستبعد رسمياً في المرحلة الحالية:** `G1-A` (لا يوجد أي مسار `UPDATE` لتعديل مسار الرحلة لا في `TS` ولا في `API` ولا في `SQL`).
  * **المنفّذ والمثبّت:** `G1-B/C`, `G2-A/B`, `G3-A/B/C`, `G4-A`, `G4-C` (ربط `maxCount` بسعة المركبة وعدد المقاعد الشاغرة وإغلاق المسح مباشرة عند تعبئة المقاعد الشاغرة), `G5-A/B`.
* **جرد الملفات الممسوسة (معزولة حصراً داخل قطاع المزامنة وبسقف `<= 350` سطراً):**
  * **ملفات محدّثة جراحياً (`7` ملفات):** `src/features/coride-sync/types.ts`, `src/features/coride-sync/contract.ts`, `src/features/coride-sync/services/route-geometry.ts`, `src/features/coride-sync/services/h3-spatial.ts`, `src/features/coride-sync/services/semi-virtual-store.ts`, `src/features/coride-sync/services/phase3-matcher.ts`, `src/features/coride-sync/services/coride-api-handlers.ts`.
  * **ملفات جديدة (`3` ملفات):** `supabase/migrations/20261208110000_coride_sync_hardening_b15_spatial.sql`, `docs/coride-sync/verify_coride_sync_b15_spatial.sql`, `src/features/coride-sync/services/coride-sync-p13-spatial-hardening.test.ts`.

---

## 4) القيد التنفيذي السابق — تحصين الجلسة النشطة والتحقق الهندسي المقيّد `OSRM` (`CMD-HARDENING-P13-ACTIVE-OSRM-08`)

* **التاريخ:** `2026-12-08` | **المرجع الجنائي:** `INT-FORENSIC-CORIDE-2026-12-08-007-P13`
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — عزل قطعي داخل قطاع المزامنة فقط بلا أي تعديل خارجي أو اتصال بـ DB الحية)**
* **الفجوات المغلقة (`S6-A..S6-F`):**
  1. **`S6-A` و`S6-E` (`coride-active-session-osrm-pipeline.ts`):** إغلاق فوري قبل استدعاء `OSRM` عند امتلاء المقاعد (`NO_AVAILABLE_SEATS_SCAN_CLOSED`) أو تجاوز مقاعد المرشح للشاغر (`INSUFFICIENT_SEATS`)، وتشديد فحص عدم تطابق `riderId === captainId`، واتساق خلايا `originH3/destinationH3` وممر `H3`.
  2. **`S6-F` (`coride-active-session-osrm-pipeline.ts`):** إضافة ذاكرة مؤقتة محصورة لمنع تكرار طلبات `OSRM` (`dedupCache` بحد أقصى `64` مدخلاً ومدة `TTL` بين `5–120` ثانية، افتراضياً `45` ثانية) وفق المفتاح `(tripId, routeSignature, candidateId, pickupH3, dropoffH3)`.
  3. **`S6-B` (`phase3-matcher.ts`):** إضافة دالة `rankCandidatesLocallyForCaptain` للمقارنة والترتيب المحلي الحتمي (`score DESC → detour ASC → pickupProgress ASC`) بإعادة استخدام فهرس الممر مرة واحدة، وإغلاق المسح مباشرة عند `0` مقاعد، وتقييد السقف بعدد المقاعد و`<= 9`.
  4. **`S6-D` (`coride-osrm-verify-handler.ts` + `src/app/api/coride-sync/osrm/verify/route.ts`):** بناء بوابة `POST /api/coride-sync/osrm/verify` الحصرية للكابتن، المغلقة مزدوجاً (`403 CORIDE_SYNC_DISABLED`)، مع رفض مفاتيح التسعير وفحص `H3` وإغلاق المسح الفوري (`200 NO_AVAILABLE_SEATS_SCAN_CLOSED`) وبوابة المحاكاة (`501 SANDBOX_MODE_LIVE_DB_UNBOUND` مع `targetAdapter: 'fetchAndVerifyOsrmRouteSafely'`).
  5. **`S6-C` (`ActiveSessionOpportunitiesCard.tsx`):** بناء بطاقة موحّدة وحيدة (`Article 100` — `<= 250` سطراً، عربية بالكامل، لوحة ألوان معتمدة، إغلاق مزدوج، واجهة أمامية فقط عبر `visibilitychange` مع حفظ واستعادة لقطة الجلسة النشطة وبلا `ServiceWorker` أو `LLM`).
* **جرد الملفات الممسوسة (`11` ملفاً حصراً داخل قطاع المزامنة وبسقف `<= 350` سطراً):**
  * **ملفات جديدة (`4` ملفات):** `src/features/coride-sync/services/coride-osrm-verify-handler.ts`, `src/app/api/coride-sync/osrm/verify/route.ts`, `src/features/coride-sync/components/ActiveSessionOpportunitiesCard.tsx`, `src/features/coride-sync/services/coride-sync-p13-active-osrm.test.ts`.
  * **ملفات محدّثة جراحياً (`7` ملفات):** `src/features/coride-sync/services/coride-active-session-osrm-pipeline.ts`, `src/features/coride-sync/services/phase3-matcher.ts`, `src/features/coride-sync/contract.ts`, `src/features/coride-sync/server-contract.ts`, `src/features/coride-sync/services/coride-sync-phase3-readiness-audit.test.ts`, `docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`, `docs/coride-sync/CORIDE_OPERATIONS_ARCHIVE.md`.

---

## 5) القيد التنفيذي الأحدث — تحصين المسار اليدوي للرحلات القصيرة `150`م (`CMD-HARDENING-P13-MANUAL-JOIN-09`)

* **التاريخ:** `2026-12-08` | **المرجع الجنائي:** `INT-FORENSIC-CORIDE-2026-12-08-008-P13`
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — عزل قطعي داخل قطاع المزامنة فقط بلا تعديل خارجي أو اتصال بـ DB الحية)**
* **الفجوات المغلقة (`M7-A..M7-E`):**
  1. **`M7-A` (توثيق الوقت والموقع في الحجز والتدقيق):** إنشاء الهجرة #16 للتصدير (`20261208120000_coride_sync_hardening_b16_manual_join.sql`) بدالة `coride_manual_join_with_location_atomic` (مع إبقاء توقيع `coride_manual_join_atomic` ذي 8 وسطاء متوافقاً عكسياً) لحفظ `passengerLat/passengerLng/passengerH3/activatedAt` و`captainAcknowledgmentRecorded: true` و`autoSyncAllowed: false` في كلٍّ من `coride_reservations.passenger_consent_snapshot` و`coride_audit_events.payload`، وتحديث `semi-virtual-store.ts` و`coride-sandbox-audit-ops.ts` بالمثل.
  2. **`M7-B` (مرجعية المسار وعضوية `H3`):** فحص مرجعية الخط (`MISSING_MASTER_ROUTE_REF`) وعضوية `passenger_h3` في `corridor_h3_cells` (`OUTSIDE_CORRIDOR_H3`) داخل كلٍّ من `osrm-and-manual-join.ts` و`b16_manual_join.sql`.
  3. **`M7-C` (إغلاق ثغرة `passengerId` وتخطي `isBlockedPair`):** إضافة `validateManualJoinExtraGuards` في `coride-route-validators.ts` وربطها بـ `coride-api-handlers.ts` لإلزام `MISSING_PASSENGER_ID` عند تفعيل فحص الحظر أو الربط الحي، ومنع `SELF_RESERVATION_FORBIDDEN` و`INVALID_CAPTAIN_PROGRESS`، وإغلاق تخطي فحص الحظر في `coride-sandbox-audit-ops.ts`.
  4. **`M7-D` و`M7-E` (تثبيت عدم التزامن التلقائي وسقف 350 سطراً وتجميد `CSS`):** تثبيت `autoSyncAllowed: false` عبر العقود والاستجابات، وعرض موقع `H3` ووقت الإقرار وعبارة «بلا تزامن تلقائي» في `ManualShortTripJoinButton.tsx` دون أي تعديل `CSS`، وضغط `coride-api-handlers.ts` تحت `<= 350` سطراً.
* **جرد الملفات الممسوسة (`13` ملفاً حصراً داخل قطاع المزامنة وبسقف `<= 350` سطراً):**
  * **ملفات جديدة (`3` ملفات):** `supabase/migrations/20261208120000_coride_sync_hardening_b16_manual_join.sql`, `docs/coride-sync/verify_coride_sync_b16_manual_join.sql`, `src/features/coride-sync/services/coride-sync-p13-manual-join.test.ts`.
  * **ملفات محدّثة جراحياً (`10` ملفات):** `src/features/coride-sync/types.ts`, `src/features/coride-sync/services/osrm-and-manual-join.ts`, `src/features/coride-sync/services/semi-virtual-store.ts`, `src/features/coride-sync/services/coride-sandbox-audit-ops.ts`, `src/features/coride-sync/services/coride-route-validators.ts`, `src/features/coride-sync/services/coride-api-handlers.ts`, `src/features/coride-sync/components/ManualShortTripJoinButton.tsx`, `src/features/coride-sync/services/coride-sync-phase3-readiness-audit.test.ts`, `docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`, `docs/coride-sync/CORIDE_OPERATIONS_ARCHIVE.md`.

---

## 6) القيد التنفيذي الأحدث — تحصين تسعير الكابتن بالوحدات الصغرى وتتابع الصعود وبقاء الراكب الأول (`CMD-HARDENING-P13-PRICING-BOARDING-10`)

* **التاريخ:** `2026-12-08` | **المرجع الجنائي:** `INT-FORENSIC-CORIDE-2026-12-08-009-P13`
* **توجيه المالك الحاسم:** الاتفاق قبل الصعود **شفوي ومباشر بين الراكب والكابتن خارج النظام** (`agreementChannel: 'VERBAL_OFF_SYSTEM'`, `systemConsentGateEnforced: false`)؛ لا يجوز فرض موافقة إلكترونية عبر النظام أو حجب زر «بداية الرحلة» بانتظار موافقة نظامية.
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — عزل قطعي داخل قطاع المزامنة فقط بلا تعديل خارجي أو اتصال بـ DB الحية)**
* **الفجوات المغلقة (`P8-A..P8-E`):**
  1. **`P8-A` (تجميد الوحدات الصغرى وتعدد العملات):** التحقق من `currencyCode` (`^[A-Z]{3}$`) و`minorUnitsPerMajor` (`100 | 1000`) وتجميد `perKmRateMinor` و`perMinuteRateMinor` و`minimumFareMinor` داخل `FrozenAgreementSnapshot` و`coride_create_trip_atomic` (`b17`)، وتمرير `minorUnitsPerMajor` في `BoardingSequenceController.tsx` و`coride-ad-exchange.ts`.
  2. **`P8-B` و`P8-C` (البطاقة الموحّدة `Article 100` وتثبيت الاتفاق الشفوي خارج النظام):** تأسيس `CaptainPricingFreezeCard.tsx` (`<= 240` سطراً، إغلاق مزدوج، لوحة ألوان معتمدة) لدوري `CAPTAIN` (تجميد اللقطة بالوحدات الصغرى) و`RIDER` (مرجع الأجرة قبل الصعود دون خصم `0%` مع إشعار الاتفاق الشفوي خارج النظام وبصفر خانات موافقة نظامية)، وتوسيع `recordPassengerConsent` بحقول الوحدات الصغرى المرجعية دون حجب «بداية الرحلة».
  3. **`P8-D` (إصلاح انحراف خطوة الراكب الثالث + بقاء الراكب الأول حتى آخر نزول):** فصل `coride-boarding-helpers.ts` لضبط الخطوة التراكمية `max(projectedDistinct, everBoardedDistinctAfter)` عند الاشتراك بحيث يحصل الراكب الثالث على `PASSENGER_3` فقط بعد نزول الثاني مع بقاء الأول (بلا تكرار بوبب للراكب الأول)، وتفعيل قيد `FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF` واستمرارية خصم المقاطع المشتركة عند نزول الراكب الأول أخيراً دون أي تعديل `CSS` في `BoardingSequenceController.tsx`.
  4. **`P8-E` (الهجرة #17 للتصدير فقط وأداة التحقق `ROLLBACK`):** إضافة `20261208130000_coride_sync_hardening_b17_pricing_boarding.sql` (`coride_board_passenger_atomic`, `coride_dropoff_passenger_atomic`, وتحديث `coride_create_trip_atomic` بتوقيعي 19 و18 وسيطاً، `service_role` فقط، `lock_timeout='3s'`, `statement_timeout='5s'`) و`docs/coride-sync/verify_coride_sync_b17_pricing_boarding.sql`.
* **جرد الملفات الممسوسة (`13` ملفاً حصراً داخل قطاع المزامنة وبسقف `<= 350` سطراً):**
  * **ملفات جديدة (`5` ملفات):** `src/features/coride-sync/services/coride-boarding-helpers.ts`, `src/features/coride-sync/components/CaptainPricingFreezeCard.tsx`, `supabase/migrations/20261208130000_coride_sync_hardening_b17_pricing_boarding.sql`, `docs/coride-sync/verify_coride_sync_b17_pricing_boarding.sql`, `src/features/coride-sync/services/coride-sync-p13-pricing-boarding.test.ts`.
  * **ملفات محدّثة جراحياً (`8` ملفات):** `src/features/coride-sync/phase4-types.ts`, `src/features/coride-sync/services/phase4-pricing-and-boarding.ts`, `src/features/coride-sync/services/coride-ad-exchange.ts`, `src/features/coride-sync/components/BoardingSequenceController.tsx`, `src/features/coride-sync/contract.ts`, `src/features/coride-sync/services/coride-sync-phase3-readiness-audit.test.ts`, `docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`, `docs/coride-sync/CORIDE_OPERATIONS_ARCHIVE.md`.

---

## 7) القيد التنفيذي الأحدث — تحصين السعة التراكمية وحالات المركبة والـ `10` دقائق وبوابات المزامنة المسبقة (`CMD-HARDENING-P13-CAPACITY-STATE-SCHEDULE-11`)

* **التاريخ:** `2026-12-09` | **المرجع الجنائي:** `INT-FORENSIC-CORIDE-2026-12-09-010-P13`
* **قرار المالك الحاسم (بروتوكول 13 — اعتماد الأحدث):** اعتماد النسخة الدستورية الأحدث للمزامنة المسبقة **`6–72` ساعة** (`CORIDE_SCHEDULED_MAX_HOURS = 72`, `subjectTo72hPurge: true`) وعدم التراجع إلى النافذة القديمة الملغاة دستورياً (فوق `72` ساعة)، وتنفيذ دفعة إغلاق الثغرات الفعلية الست (`V9-A, V9-C, V9-D, V9-E, V9-F, V9-G`) داخل قطاع المزامنة المعزول فقط.
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — عزل قطعي داخل قطاع المزامنة فقط بلا تعديل خارجي أو اتصال بـ DB الحية)**
* **الفجوات المغلقة (`V9-A, V9-C..V9-G`):**
  1. **`V9-A` (مبدّل السعة التراكمية وإلغاء الإغلاق الآلي عند `75%`):** ربط `TripModeSelectorModal.tsx` اختيارياً بحساب المقاعد التراكمية عبر `computeSequentialRemainingSeats` وقرار الإيقاف عبر `shouldStopAcceptingNewRequests` (`hardcoded75PercentCutoffApplied: false`) مع خيار إظهار إشعار الامتلاء `showFullCapacityNotice` والحفاظ العكسي الكامل على سلوك الإخفاء الآمن.
  2. **`V9-C` و`V9-D` (البطاقة الموحّدة `Article 100` وبوابة `API` لحالات المركبة والـ `10` دقائق):** تأسيس البطاقة المركزية الموحّدة `CaptainVehicleStateAndTimerCard.tsx` (`<= 250` سطراً، إغلاق مزدوج، لوحة الألوان المعتمدة) لحالات المركبة واستعادة `OFFLINE_PRIVATE_TRIP` ومؤقّت/جرس الـ `10` دقائق غير القسري، وبناء معالج ومسار `POST /api/coride-sync/captain-state` المغلق مزدوجاً (`403` / `409` / `501`).
  3. **`V9-E` (تكافؤ `SQL ≡ TS` في الهجرة #18 للتصدير فقط):** إنشاء `20261208140000_coride_sync_hardening_b18_state_schedule.sql` لترقية `coride_set_captain_state_atomic` بمعاملتي `p_recovery_confirmation` و`p_voluntary_override` وتوثيق `OFFLINE_PRIVATE_TRIP_RECOVERY`، وإضافة `coride_record_trip_end_timer_audit_atomic` و`coride_advance_scheduled_reminder_window_atomic` (`service_role` فقط، `lock_timeout='3s'`, `statement_timeout='5s'`) مع أداة التحقق `verify_coride_sync_b18_state_schedule.sql` (`BEGIN ... ROLLBACK`).
  4. **`V9-F` و`V9-G` (تفعيل بوابتي التذكير/التأكيد `90–60` و`45–30` دقيقة عبر `API` والواجهة):** إضافة `PATCH /api/coride-sync/scheduled-pool` لعمليات `CONFIRM_RIDER` (`90–60` دقيقة) و`LOCK_CAPTAIN` (`45–30` دقيقة) و`CANCEL_POOL` (`0%` غرامات) و`ADVANCE_REMINDERS` (`IN_APP_ONLY`, `0` كلفة خارجية)، وإضافة مقيّم التذكير الداخلي `evaluateDueScheduledPoolReminderBatch` وتحديث `ScheduledSyncWindowCard.tsx` و`coride-exchange-bridge.ts`.
* **البنود المعلّقة خارج قطاع المزامنة (لم تُمسّ صوناً لقانون 99):** `PEND-CORIDE-01` (ربط سعة المركبة المسجلة خارج القطاع) و`RC-CORIDE-06` (ربط حدث الرحلة الخاصة في النظام الأم) تبقى «قيد قرار قيادي / تنصيب بشري».
* **جرد الملفات الممسوسة (`14` ملفاً حصراً داخل قطاع المزامنة وبسقف `<= 350` سطراً):**
  * **ملفات جديدة (`6` ملفات):** `src/features/coride-sync/services/coride-state-and-schedule-handlers.ts`, `src/app/api/coride-sync/captain-state/route.ts`, `src/features/coride-sync/components/CaptainVehicleStateAndTimerCard.tsx`, `supabase/migrations/20261208140000_coride_sync_hardening_b18_state_schedule.sql`, `docs/coride-sync/verify_coride_sync_b18_state_schedule.sql`, `src/features/coride-sync/services/coride-sync-p13-capacity-state-schedule.test.ts`.
  * **ملفات محدّثة جراحياً (`8` ملفات):** `src/features/coride-sync/services/coride-exchange-bridge.ts`, `src/app/api/coride-sync/scheduled-pool/route.ts`, `src/features/coride-sync/components/TripModeSelectorModal.tsx`, `src/features/coride-sync/components/ScheduledSyncWindowCard.tsx`, `src/features/coride-sync/contract.ts`, `src/features/coride-sync/server-contract.ts`, `src/features/coride-sync/services/coride-sync-phase3-readiness-audit.test.ts`, `docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`, `docs/coride-sync/CORIDE_OPERATIONS_ARCHIVE.md`.

---

## 8) القيد التنفيذي الأحدث — الدفعة (1): إغلاق انحرافات الاختبارات وتوحيد وثائق التشغيل (`CMD-BATCH1-SYNC-CLEANUP-12`)

* **التاريخ:** `2026-12-09` | **التفويض:** تفويض صريح من المالك («تفويض الدفعة (1) فقط — داخل قطاع المزامنة المعزول دون لمس النظام الأم»)
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — صفر مساس بالنظام الأم، صفر تعديل `CSS`، صفر ملفات جديدة)**
* **المنفّذ جراحياً (`5` ملفات فقط كلها `<= 350` سطراً):**
  1. `src/features/coride-sync/services/coride-sync-op0024-forensic.test.ts` (أسطر `171–239`): تثبيت التحقق من الحارس الأحدث `CAPTAIN_ALREADY_HAS_OPEN_TRIP` مع الإبقاء الكامل على اختبار `CAPTAIN_BOUND_TO_ANOTHER_TRIP` عبر كابتن مرتبط برحلة أخرى دون إضعاف أي حارس في `semi-virtual-store.ts`.
  2. `src/features/coride-sync/services/coride-sync-op0045-purge-and-hardening.test.ts` (أسطر `282–296`): توجيه فحص `PASSENGER_IS_ACTIVE_CAPTAIN` إلى موضعه الفعلي في `docs/coride-sync/verify_coride_sync_b10_b11.sql:111` ومطابقة ترويسة `b8, and b9` في `docs/coride-sync/verify_coride_sync_migration.sql:6`.
  3. `docs/coride-sync/PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md` و`docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`: توحيد الجرد التشغيلي عند `109` ملفات، `9` مسارات `App Router`، `9` مكوّنات واجهة، `18` هجرة (`init..b18`)، `8` سكربتات تحقق (`ROLLBACK`)، وتصحيح المسار الفعلي لـ `src/features/captain/components/price-per-km-setup-modal.tsx`.
  4. `docs/coride-sync/CORIDE_OPERATIONS_ARCHIVE.md`: توثيق ورفع الدفعة (1) للأرشيف المعزول.

---

## 9) القيد التنفيذي الأحدث — المسار البديل (أ): منفذ الحقن المجرد وإغلاق فجوة مسارات دورة الحياة (`CMD-PATH-A-LIFECYCLE-PORT-13`)

* **التاريخ:** `2026-12-09` | **التفويض:** تفويض صريح من المالك («نفذ (أ)») عقب تقرير الفحص الجنائي المبكر (بروتوكول `12`)
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — إغلاق مزدوج `"false"`، صفر `supabase-admin`، صفر مساس بالنظام الأم، صفر تعديل `CSS`)**
* **المنفّذ ضمن نطاق قطاع المزامنة المعزول فقط (`<= 350` سطراً لكل ملف):**
  1. **منفذ الاقتران الضعيف (`coride-live-executor-port.ts`):** تعريف `CorideLiveExecutorPort` وموزّع `dispatchLiveOrSandbox501` الذي يبقي كل مسار على `501 SANDBOX_MODE_LIVE_DB_UNBOUND` ما لم يُمرَّر `liveDbBound: true` مع منفّذ محقون صراحةً، مع حجز الأخطاء في `503 LIVE_EXECUTOR_ERROR` بلا تسريب تفاصيل داخلية.
  2. **إغلاق مساري دورة الحياة المفقودين (`coride-lifecycle-handlers.ts`, `trips/route.ts`, `boarding/route.ts`):** تغطية `coride_create_trip_atomic` (`b17`) و`coride_transition_trip_status_atomic` (`b12`) و`coride_board_passenger_atomic` / `coride_dropoff_passenger_atomic` (`b17`) و`coride_upsert_leg_statement_atomic` (`b14`) بـ `VERBAL_OFF_SYSTEM` و`0%` عمولة وإغلاق مزدوج `403`.
  3. **إغلاق انحراف عقد `LOCK_CAPTAIN` (`coride-state-and-schedule-handlers.ts`):** إلزام `tripId` و`reservationId` بصيغة `UUID` صارمة مطابقة لتوقيع `coride_lock_scheduled_captain_atomic` في `b10.sql:57-59`، وربط `coride-api-handlers.ts` و`coride-osrm-verify-handler.ts` و`coride-state-and-schedule-handlers.ts` بالمنفذ المجرد.
  4. **الاختبارات والاعتماد (`coride-sync-path-a-lifecycle-port.test.ts` + تحديث `phase3-readiness-audit.test.ts` ووثائق التشغيل):** رفع الجرد المعزول إلى `114` ملفاً و`11` مسار `App Router` (`33` ملف اختبار / `117` اختباراً).

---

## 10) القيد التنفيذي الأحدث — الأولوية `(0)`: الإغلاق الجنائي لعيوب `SQL` وبوابات `API` (`CMD-FORENSIC-FIX-P0-14`)

* **التاريخ:** `2026-12-09` | **التفويض:** اعتماد صريح من القيادة العليا («موافق نفذ») بعد التصور التفصيلي قبل التنفيذ (`Article 100`)
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — إغلاق مزدوج `"false"`، صفر `supabase-admin`، صفر مساس بالنظام الأم، صفر تعديل `CSS`، التزام تام بسقف `<= 350` سطراً عبر الملفات الـ `118`)**
* **المنفّذ جراحياً ضمن نطاق قطاع المزامنة المعزول (`4` ملفات جديدة + `11` ملفاً محدّثاً في الموضع):**
  1. **الهجرة #19 للتصدير فقط (`20261209100000_coride_sync_hardening_b19_sql_integrity.sql`) + `verify_coride_sync_b16_manual_join.sql:52`:** تصحيح العمود الوهمي `route_polyline` ← `polyline` في دالتي الانضمام اليدوي `150`م (`8` و`12` وسيطاً)، وإصلاح تسرب المقاعد في `coride_dropoff_passenger_atomic` باسترداد ذري محصور `least(passenger_seat_capacity, available_passenger_seats + v_res.seats_reserved)`.
  2. **الهجرة #20 للتصدير فقط (`20261209110000_coride_sync_hardening_b20_spatial_purge_owner.sql`) + `verify_coride_sync_b19_b20_forensic.sql`:** إعادة دمج حراس `b15_spatial` وبصمة `route_signature` مع تجميد الوحدات الصغرى (`b17`) في `coride_create_trip_atomic`، وسد فجوات التصفية بعد `72` ساعة لتشمل `CONFIRMED` في الحوض المجدول ورحلات `OPEN`/`DRAFT` المهجورة بلا مساس بـ `coride_audit_events`، وإضافة التوقيع الموثّق ذي `17` وسيطاً بملكية `p_captain_id` في `coride_upsert_leg_statement_atomic`.
  3. **تحصين المعالجات الأربعة (`coride-lifecycle-handlers.ts`, `coride-api-handlers.ts`, `coride-state-and-schedule-handlers.ts`, `coride-osrm-verify-handler.ts`):** فرض حد الزاوية `< 360` مطابقاً لقيد `b15.sql:44`، تفعيل إعفاء إعادة الإرسال المتطابق (`isKnownIdempotentReplay`) وفحص `isBlockedCaller`، فرض التحقق من ملكية الكابتن (`CAPTAIN_OWNERSHIP_UNBOUND` / `TRIP_NOT_FOUND` / `UNAUTHORIZED_CAPTAIN`) على `PATCH /trips` و`POST /boarding` وبوابة `503 USER_BLOCKS_UNBOUND` على `OSRM` عند التشديد، وتوحيد رموز الأخطاء (`ROLE_FORBIDDEN` و`RATE_LIMITED`) عبر جميع المسارات الـ `11`.
  4. **الاختبارات ومزامنة الجرد والرفع للأرشيف (`coride-sync-b19-forensic-fixes.test.ts`، `coride-sync-routes.test.ts`، `coride-sync-p13-active-osrm.test.ts`، `coride-sync-phase3-readiness-audit.test.ts`، `PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`، `PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md`، و`CORIDE_OPERATIONS_ARCHIVE.md`):** توسيع تغطية اختبار المسارات ليشمل كافة المسارات الإحدى عشرة، ورفع الجرد المعزول إلى `118` ملفاً و`20` هجرة (`init..b20`) و`9` أدوات تحقق (`ROLLBACK`) و`34` ملف اختبار (`121` حالة اختبار).

---

## 11) القيد التنفيذي الأحدث — الأولوية `(1)`: محوّل `RPC` المحقون وفحص التطابق الآلي `SQL ≡ TS` (`CMD-PRIORITY1-RPC-MAPPER-PORT-15`)

* **التاريخ:** `2026-12-09` | **التفويض:** اعتماد صريح من القيادة العليا («نفذ») بعد التصور التفصيلي قبل التنفيذ (`Article 100`)
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — إغلاق مزدوج `"false"`، صفر `supabase-admin` أو `@supabase/*`، صفر مساس بالنظام الأم، صفر تعديل `CSS`، التزام تام بسقف `<= 350` سطراً عبر الملفات الـ `120`)**
* **المنفّذ جراحياً ضمن نطاق قطاع المزامنة المعزول (`2` ملف جديد + `8` ملفات محدّثة في الموضع = `10` ملفات حصراً):**
  1. **محوّل التنفيذ المحقون المجرّد (`coride-rpc-executor-adapter.ts` + تصديره في `server-contract.ts` دون المساس بـ `contract.ts`):** بناء `CORIDE_RPC_SIGNATURE_MANIFEST` المجمّد للدوال الذرية الـ `17`، ومحوّل الاستجابات الحتمي `mapCorideRpcResultToHttpOutcome` (`201`/`200`/`403`/`404`/`409`/`400`/`503` بلا تسريب أخطاء قاعدة البيانات)، و`createCorideRpcExecutorAdapter` المنفّذ للوظائف الـ `18` لـ `CorideLiveExecutorPort` مع `verifyOsrmRoute` المغلق افتراضياً بـ `503 OSRM_ADAPTER_UNBOUND` و`autoAcceptAllowed: false` و`llmUsed: false`.
  2. **إغلاق فجوات تمرير المعاملات (`coride-live-executor-port.ts`، `coride-api-handlers.ts` بصفر أسطر مضافة عند `347/350`، `coride-state-and-schedule-handlers.ts`):** تمرير `p_actor_role` من `runCorideRouteGate` إلى `handleStatementRequest`، وتمرير `captainConfirmedReadiness` و`captainExplicitlyEndedPrivateTrip` و`elapsedMinutes`/`chimeTriggered`/`popupShown` من `handleCaptainStateRequest` لتطابق تواقيع `b14.sql` و`b18_state_schedule.sql` بنسبة `100%`.
  3. **اختبار التطابق الآلي والرفع للأرشيف (`coride-sync-p1-rpc-parity.test.ts`، `coride-sync-phase3-readiness-audit.test.ts`، `PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`، `PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md`، و`CORIDE_OPERATIONS_ARCHIVE.md`):** فحص تلقائي يحلّل الهجرات الـ `20` (`init..b20`) ويتحقق من تطابق أسماء وترتيب وسطاء الـ `17` دالة `SQL ≡ TS` واختبار التدفق الكامل وعزل `supabase-admin`، ورفع الجرد المعزول إلى `120` ملفاً (`35` ملف اختبار / `126` حالة اختبار).

---

## 12) القيد التنفيذي الأحدث — المعالجة الشاملة للتمزقات الشريانية (`CMD-ARTERIAL-REMEDIATION-B21-16` / `OP-CORIDE-0049`)

* **التاريخ:** `2026-12-12` | **التفويض:** اعتماد صريح من القيادة العليا («نفذ توصياتك ... موافق ثم الرفع الى ارشيف عمليات المزامنة») بعد التصور التفصيلي المسبق (`Article 100`)
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — إغلاق مزدوج `"false"`، صفر `supabase-admin` أو `@supabase/*`، صفر مساس بالنظام الأم، صفر تعديل `CSS`، صفر بطاقات إضافية، التزام تام بسقف `<= 350` سطراً عبر الملفات الـ `126`)**
* **المنفّذ جراحياً ضمن نطاق قطاع المزامنة المعزول (`6` ملفات جديدة + `13` ملفاً محدّثاً في الموضع + حذف `13` أرشيف `.zip` متقادم على الجذر):**
  1. **الهجرة #21 للتصدير فقط (`20261212100000_coride_sync_hardening_b21_arterial_fixes.sql`) + أداة التحقق #10 (`verify_coride_sync_b21_arterial.sql`):** إسقاط جميع التواقيع الأربعة المكررة غير المحصّنة (`coride_upsert_leg_statement_atomic` `16`-arg، `coride_upsert_leg_atomic` `13`-arg، `coride_create_trip_atomic` `18`-arg، `coride_manual_join_atomic` `8`-arg)، إضافة `coride_resolve_shared_discount_percent` لتفعيل مصفوفة `S×S` وشرط وجود راكب ثانٍ مختلف فعلي (`0%` للمنفرد)، إغلاق ثغرة `COMPLETED` (`USE_DROPOFF_FOR_COMPLETION`) وقصر `NO_SHOW` على كابتن الرحلة (`UNAUTHORIZED_CAPTAIN`) في `coride_release_seat_atomic`، وتحديث `coride_lock_scheduled_captain_atomic` (`p_reservation_id default null`) لإنشاء الحجز وخصم المقعد ذرياً عند الإقفال.
  2. **شريان `SQL → API → Client` (`coride-rpc-response-mapper.ts`، `coride-live-route-wiring.ts`، `coride-api-client.ts`، `coride-rpc-executor-adapter.ts`):** توسيع خريطة `409 Conflict` بجميع الرموز المفقودة وتطبيع الاستجابات `snake_case → camelCase` (شاملاً `rider_atomic_ref → riderAtomicRefLabel`)، بناء مصنع الربط الموحّد `createCorideLiveRouteDeps` بنقطة حقن واحدة لكافة المسارات الـ `11` و`osrmConfig.resolveTripRouteContext`، وبناء عميل المتصفح `createCorideApiClient` (`cache: 'no-store'`, `Bearer`, `Idempotency-Key`, `Fail-Closed`) وتصديرهما في `server-contract.ts` و`contract.ts`.
  3. **تحصين المعالجات والتحقق الخادمي (`coride-api-handlers.ts`، `coride-state-and-schedule-handlers.ts`، `coride-route-validators.ts`، `coride-live-executor-port.ts`):** صدق استجابة `GET /health` (`LIVE_DB_BOUND` عند الحقن الحي)، رفض `COMPLETED` في `POST /reservations/release` (`400 USE_DROPOFF_FOR_COMPLETION`)، وتفعيل قراءة `resolveScheduledPoolState` المرجعية من قاعدة البيانات في `PATCH /scheduled-pool` لقطع تلاعب العميل بالتوقيت والتأكيد مع دعم `autoCreateReservation: true`.
  4. **الاختبارات وتنظيف الأرشيف المتقادم والرفع للأرشيف (`coride-sync-p1-rpc-parity.test.ts`، `coride-sync-b21-arterial-remediation.test.ts`، `coride-sync-phase3-readiness-audit.test.ts`، `PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`، `PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md`، و`CORIDE_OPERATIONS_ARCHIVE.md` + `/CORIDE_SYNC_OPERATIONS_ARCHIVE.md`):** ترقية اختبار التطابق لرصد `CREATE/DROP` والتأكد من صفر تواقيع مكررة عبر الهجرات الـ `21`، وحذف `13` أرشيف `.zip` متقادم على الجذر، ورفع الجرد المعزول إلى `126` ملفاً (`36` ملف اختبار / `131` حالة اختبار).

---

## 13) القيد التنفيذي الأحدث — استقلالية روابط مسارات الركاب ودمج خصم التقاطع الحصري للكابتن (`CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17` / `OP-CORIDE-0050`)

* **التاريخ:** `2026-12-12` | **التفويض:** اعتماد صريح من القيادة العليا («موافق نفذ ... والرفع الى الارشيف») مع التوضيح السيادي لاستقلالية مسار كل راكب وحظر التفاوض السعري وحفظ العزل القطعي لقطاع المزامنة (`Rule 99`)
* **الحالة:** **مكتمل ومحقّق ومرفوع للأرشيف (`SEMI_VIRTUAL_SANDBOX_ONLY` — إغلاق مزدوج `"false"`، صفر `supabase-admin`، صفر مساس بالنظام الأم، صفر تعديل `CSS`، صفر بطاقات إضافية، التزام تام بسقف `<= 350` سطراً عبر الملفات الـ `130`)**
* **المنفّذ جراحياً ضمن نطاق قطاع المزامنة المعزول (`4` ملفات جديدة + `9` ملفات محدّثة في الموضع):**
  1. **محرك استقلالية مسار الراكب وتجزئة مقاطع التقاطع (`coride-overlap-route-engine.ts` + تصديره في `contract.ts`):** كل راكب يؤسس رحلته برابط مسار مستقل (بداية ونهاية وقيمة أصلية منفصلة)، وعند دمج المسارات على ممر الكابتن تُجزَّأ الفترات ذرياً (مثل `P1→P5` و`P1→P3` و`P2→P4` ← `[P1..P2]` بـ `k=2`، `[P2..P3]` بـ `k=3`، `[P3..P4]` بـ `k=2`، `[P4..P5]` منفرد `k=1` بخصم `0%`) بتطبيق نسب خصم الكابتن المعلنة (`S×S` أو الخصم الاختياري) حصراً على مقاطع التقاطع المشتركة مع جسر `toStatementLegFromOverlapSettlement` لكشف الحساب الموحّد وترجمة عربية حتمية (`formatOverlapSettlementSummaryArabic`).
  2. **حظر تقديم السعر أو التفاوض من الراكب (`strict-payload-guard.ts`، `coride-sovereign-doctrine.ts`، `coride-statement-engine.ts`):** إضافة `9` مفاتيح محظورة ضد تقديم/تفاوض السعر أو طلب خصم من الراكب (`proposedPrice`, `riderProposedFare`, `offeredPrice`, `negotiatedPrice`, `counterOffer`, `bidPrice`, `riderDiscountPercent`, `requestedDiscountPercent`, `customDiscount`)، وتثبيت ثوابت العقيدة المجمّدة (`riderNeverProposesOrNegotiatesPrice: true`, `independentRiderRouteLinksPreserved: true`, `overlapDiscountDefinedByCaptainOnly: true`، مع الإبقاء على `clausesArabic` بـ `7` بنود وإضافة `overlapIndependenceClauseArabic`) وتسميات كشف الحساب العربية دون أي تعديل على `CSS`.
  3. **الهجرة #22 للتصدير فقط (`20261212110000_coride_sync_hardening_b22_overlap_independence.sql`) + أداة التحقق #11 (`verify_coride_sync_b22_overlap_independence.sql`):** إضافة عمودي `rider_route_link` و`overlap_segments_json` على `public.coride_legs` بقيود فحص، وتوسعة `coride_jsonb_has_forbidden_pricing_key(p_val, p_depth)` بالمفاتيح التسعة المحظورة دون توليد أي توقيع مكرر، وبناء دالة `coride_compute_overlap_segments_fare_minor` المطابقة رياضياً لمحرك TypeScript.
  4. **الاختبارات ومزامنة الجرد والأرشيف (`coride-sync-b22-overlap-independence.test.ts`، `coride-sync-phase3-readiness-audit.test.ts`، `PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`، `PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md`، و`CORIDE_OPERATIONS_ARCHIVE.md` + `/CORIDE_SYNC_OPERATIONS_ARCHIVE.md`):** رفع الجرد المعزول إلى `130` ملفاً (`22` هجرة تصدير بصفر تواقيع مكررة، `11` أداة تحقق `ROLLBACK`، `37` ملف اختبار / `136` حالة اختبار).
  5. **تنويه العزل السيادي (`Rule 99`):** لم يُمسّ أي ملف في النظام الأم خارج قطاع المزامنة؛ تبقى إصلاحات النظام الأم المرصودة في التقرير الجنائي السابق خارج نطاق هذه العملية لحين صدور أمر تشغيلي منفصل خاص بالنظام الأم.
