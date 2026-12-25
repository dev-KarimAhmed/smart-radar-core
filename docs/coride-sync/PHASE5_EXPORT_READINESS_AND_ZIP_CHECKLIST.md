# حزمة التصدير (`.zip`) وقائمة التحقق النهائية وتقرير الجاهزية — قطاع المزامنة (`Co-Ride Sync` — المرحلة السادسة)

* **التاريخ:** `2026-12-08` | **المرجع الحاسم:** `CORIDE-DECISIVE-REF-V1.0` (`OP-CORIDE-0004`) + `BINKOM-AD-NETWORK-DOCTRINE-V1.0` (`OP-CORIDE-0027`) + `BNK-FORENSIC-INFRA-2026-12-02-001` + `INT-FORENSIC-CORIDE-2026-12-06-001..003` + `INT-FORENSIC-CORIDE-2026-12-07-004` + `INT-FORENSIC-CORIDE-2026-12-08-005` + `CMD-HARDENING-PHASE4-F3-04` + `CMD-HARDENING-PHASE5-F4-05` + `CMD-HARDENING-PHASE6-F5-06` | **سجل المرحلة:** `OP-CORIDE-0009..0048+`
* **حالة البيئة:** `SEMI_VIRTUAL_SANDBOX_ONLY` — **صفر اتصال أو تعديل على Supabase أو Railway الإنتاجي**.
* **حالة الإطلاق:** مغلق مزدوجاً (`CORIDE_SYNC_ENABLED="false"` و`NEXT_PUBLIC_CORIDE_SYNC_ENABLED="false"`) ومفصول عن قاعدة البيانات الحية (`501 SANDBOX_MODE_LIVE_DB_UNBOUND`) بانتظار التنصيب البشري في بيئة الاختبار (`Staging`) وقرار القيادة بالتفعيل التدريجي.

---

## 1) محتويات حزمة التصدير (`.zip`) للمبرمج البشري (`130` ملفاً معزولاً شاملاً `CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17` حتى `b22_overlap_independence` — كلها `<= 350` سطراً، وتوليد `.zip` وبصمة `SHA-256` قيد التنفيذ البشري في `Staging`)

### أ. نواة القطاع ومنطق الأعمال (`src/features/coride-sync/**`)
1. `src/features/coride-sync/contract.ts` — الواجهة العامة الموحّدة الصالحة للمتصفح 100% (خالية تماماً من `node:*` و`Buffer` ومعالجات HTTP الخادمية `coride-api-handlers`، وتصدّر المكوّنات التسعة ومحرك كشف الحساب المرجعي وجسر البورصة والتتبع).
2. `src/features/coride-sync/server-contract.ts` — نقطة التصدير الخادمية/الاختبارية المعزولة (`SemiVirtualCorideStore`، معالجات مسارات API الإحدى عشرة `handle*Request`، منفذ الحقن المجرد `CorideLiveExecutorPort`، `runCoridePhase5Benchmark`، `fetchAndVerifyOsrmRouteSafely`، `fetchVerifyOsrmAndAudit`، و`evaluateActiveSessionCandidateWithOsrm`).
3. `src/features/coride-sync/browser-safe-utils.ts` — دوال `TextEncoder` و`globalThis.crypto.randomUUID` ومقارنة الموافقة مرتبة المفاتيح (`canonicalizeForComparison`/`areConsentSnapshotsEquivalent`).
4. `src/features/coride-sync/types.ts` — العقود والأنواع والثوابت الموحّدة (المراحل 1–3 + الدفعة 1.5 + التحصين).
5. `src/features/coride-sync/phase4-types.ts` — أنواع المرحلة الرابعة (التسعير السيادي بلا غرامات، البوبب لـ `N` ركاب، حالات المركبة، الحجز المسبق `6–72` ساعة الخاضع للتصفية الموحدة `subjectTo72hPurge: true`).
6. `src/features/coride-sync/services/coride-gate.ts` — بوابة الإغلاق المزدوج (`Fail-Closed`) وفحوصات الأدوار (`isAllowedCorideRole`/`isCaptainCorideRole`) و`Idempotency-Key` والمقاعد والموافقة.
7. `src/features/coride-sync/services/strict-payload-guard.ts` — فحص صارم لحمولة الحجز + قارئ JSON متدفق مقيد البايتات (`ReadableStream` مع إيقاف فوري بـ `413`).
8. `src/features/coride-sync/services/h3-spatial.ts` — الفهرسة المكانية بـ `h3-js@4.4.0` (الدقة 9، `k=1`، الطبقتان أ وب، وفهرس الممر المستمر كل `200م`).
9. `src/features/coride-sync/services/route-geometry.ts` — المسافة الجغرافية (`Haversine`) وفرق الاتجاه وزاوية المقطع المحلي (`computeSegmentBearingDegrees`) والإسقاط الهندسي على الممر.
10. `src/features/coride-sync/services/semi-virtual-store.ts` — المخزن شبه الافتراضي الذري المعزول (سباق المقاعد، مقارنة موافقة مرتبة المفاتيح، سقف `PEND-CORIDE-01` المؤقت، ومزامنة حالة الكابتن).
11. `src/features/coride-sync/services/phase3-matcher.ts` — الفلترة الخادمية بترتيب حتمي واستبعاد النوافذ المنتهية (`3–5` مرشحين بلا `PII`) + المطابقة المحلية بزاوية المقطع المحلي + فحص عمر وصلاحية استعادة الجلسة (`validateRestorableSession`).
12. `src/features/coride-sync/services/osrm-and-manual-join.ts` — معالجة فشل OSRM (`autoAcceptAllowed: false` دائماً) + التفعيل اليدوي `150م` بالشروط الأربعة (`&&`).
13. `src/features/coride-sync/services/phase4-pricing-and-boarding.ts` — التسعير السيادي بوحدات صغرى صحيحة (`1000` فلس/دينار)، تتابع الصعود لـ `1..N` راكب، واستمرارية النزول المرتبطة بـ `requestId`.
14. `src/features/coride-sync/services/phase4-state-and-schedule.ts` — آلة حالات المركبة والرحلة الخاصة `OFFLINE_PRIVATE_TRIP`، الحماية عند انقطاع الاتصال، وإدارة حوض `6–72` ساعة الخاضع للتصفية الموحدة (`subjectTo72hPurge: true`).
15. `src/features/coride-sync/services/phase5-benchmark.ts` — مقياس الأداء وزمن الاستجابة وحجم البيانات وعدد القراءات/الكتابات في المحاكاة.
16. `src/features/coride-sync/services/coride-route-validators.ts` — حراس التحقق الصارم لطلبات التحرير والانضمام اليدوي `150م` (مع تطابق `H3`) والحوض المجدول `6–72` ساعة (`OUTSIDE_SCHEDULED_WINDOW_6_72H`) ورفض حقول التسعير من العميل.
17. `src/features/coride-sync/services/coride-api-handlers.ts` — معالجات بوابة الإغلاق المزدوج (`403`)، المصادقة والأدوار والحظر الثنائي (`isBlockedPair` — `F-03`)، الإغلاق الآمن `503 MANUAL_JOIN_GEOMETRY_UNBOUND` (`F-04`)، تقييد المعدل (`429 + Retry-After`)، `413`، `no-store`، والفصل عن DB الحية (`501`).
18. `src/features/coride-sync/services/coride-sandbox-audit-ops.ts` — عمليات التدقيق الذرية المعزولة للبيئة شبه الافتراضية (`verifyOsrmAndAudit`، `executeManualShortTripJoinAtomic` بخصم ذري للمقعد وحجز فعلي `F-02` ومنع الكابتن النشط كراكب `F-09`، `recordOfflinePrivateTripRecoveryAudit`، `recordTripEndTimerAudit` في `coride_audit_events`).
19. `src/features/coride-sync/services/coride-operational-controls.ts` — ضوابط التشغيل الحاسمة (`OP-CORIDE-0020`): سقف `9` خيارات للواجهة بلا `PII` مقابل دفعة الخادم `3–5`، تعافي `OFFLINE_PRIVATE_TRIP` بالتحقق والجاهزية، سياسة `H3` الدقة `9` (`k=1`)، ومؤقّت الـ `10` دقائق لبوبب إنهاء الرحلة غير القسري.
20. `src/features/coride-sync/services/osrm-server-adapter.ts` — محوّل `OSRM` الخادمي المقيد بقائمة سماح إلزامية وحظر العناوين الخاصة والبيانات الوصفية (`IPv4-mapped IPv6` و`CGNAT`) وسقف استجابة `256 KiB` ومهلة `AbortController` (يُصدَّر عبر `server-contract.ts` فقط ويبقي `autoAcceptAllowed: false`).
21. `src/features/coride-sync/services/coride-sovereign-doctrine.ts` — نقطة الأصل الوحيدة المجمّدة لعقيدة شبكة بينكم الإعلانية الرقمية (`BINKOM-AD-NETWORK-DOCTRINE-V1.0`: `0%` عمولة، لا فرض أسعار بل مواطن/بورصة تسعير للكابتن، لا تدخل في النزاعات، لا قيود تشغيلية، لا عقاب ولا حجب ولا إلزام، توافق ذاتي إلكتروني — صالحة للمتصفح `100%`).
22. `src/features/coride-sync/services/coride-ad-exchange.ts` — محرك بورصة إعلانات تفرّغ وتسعير الكباتن وطلبات الركاب والتوافق الذاتي والانسحاب بلا عقوبة (`0%` عمولة، صفر `LLM`، صالح للمتصفح `100%`، مع دعم `riderAtomicId`/`riderAtomicSeq`/`executionStartAt`).
23. `src/features/coride-sync/services/coride-rider-atomic-tracker.ts` — محرك التتبّع الذري لتعدد طلبات الراكب (`rider_atomic_id` + `atomicSeq`) ومقارنة مسار الطلبين والاتجاه والنافذة الزمنية وحسم الموافقات المعلّقة عند الكباتن بالخيار «ب» عبر أسباب تقنية محايدة (`SESSION_STATE_SUPERSEDED` / `ROUTE_OR_TIME_WINDOW_MISMATCH` / `STALE_OFFER_STATE`) بلا تدخل في النزاعات أو عقوبة أو `LLM` (صالح للمتصفح `100%`).
24. `src/features/coride-sync/services/coride-seat-capacity-and-matrix.ts` — محرك بوابة ضبط مقاعد المركبة الإجباري (`PEND-CORIDE-01`)، وجدول «خصم الرحلات المشتركة» المثلّثي الديناميكي `S×S` المصفّر ابتداءً (`0%` — `buildZeroSharedDiscountMatrix`) على المسافات المشتركة فقط بإرادة الكابتن الحرة، ومبدّل المقاعد المتبقية المتتابعة للراكب الأول والثاني والثالث حتى `seats_full` (صالح للمتصفح `100%`، صفر `LLM`).
25. `src/features/coride-sync/services/coride-active-session-osrm-pipeline.ts` — منسّق خط القرار الموحّد للجلسة النشطة (`OP-CORIDE-0038` / `SYNC-CMD-06`): يربط التوافق المتبادل واعتماد الإحداثيات بالتقييم الهندسي المحلي ومحوّل `OSRM` الخادمي المحروس (`fetchVerifyOsrmAndAudit` و`evaluateActiveSessionCandidateWithOsrm`) مع تسجيل إلزامي في `coride_audit_events` بـ `Fail-Closed` وبصفر قبول تلقائي (`autoAcceptAllowed: false`, `piiStripped: true`, `llmUsed: false`, `0%`).
26. `src/features/coride-sync/services/coride-exchange-bridge.ts` — جسر التوحيد الآمن للمتصفح (`CMD-HARDENING-PHASE4-F3-04` — `RC-CORIDE-03`/`05`/`06`): يربط `AutonomousMutualConsentRecord` و`RiderAtomicReference` ومصفوفة `S×S` بحمولة SQL في `b11.sql`، ويحوي المصنّف الحتمي `classifyCorideOperationMode`، وجسر الإقصاء المتبادل للرحلة الخاصة `buildPrivateTripMutualExclusionTransition` بلا لمس النظام القائم.
27. `src/features/coride-sync/services/coride-statement-engine.ts` — محرك كشف الحساب المصرفي المرجعي الموحّد (`CMD-HARDENING-PHASE6-F5-06` — `F5-01..F5-08`): يوحّد المحركين A+B بوحدات صغرى صحيحة وتعدد العملات وبصمة المطابقة التاريخية (`STMT-*`) وتصدير الملخص العربي محلياً بصفر عمولة (`0%`) وصالح للمتصفح `100%`.

### ب. مكوّنات الواجهة الأمامية المعزولة (`src/features/coride-sync/components/**` — `9` مكوّنات `React` إجمالاً مع بنود `94`، `100`، `106`، مغلقة مزدوجاً ومحصَّنة بـ `useMemo`/`useCallback`)
28. `src/features/coride-sync/components/TripModeSelectorModal.tsx` — اختيار نمط الرحلة («مشتركة / مزامنة» و«خاصة») مع أزرار الشفافية (`?`) وإخفاء المسافات القصيرة ومبدّل المقاعد المتزامن لحظياً مع `availablePassengerSeats` وإغلاق `seats_full`.
29. `src/features/coride-sync/components/BoardingSequenceController.tsx` — تتابع زر «بداية الرحلة» والجرس والبوبب للركاب `1..N` بالترتيب الفعلي و`requestId` وبوبب التحقق بعد `10` دقائق واستمرارية النزول التراكمية (`dropoffHistory`) وتنسيق العملة الديناميكي (`F5-03`/`RC-F5-04`).
30. `src/features/coride-sync/components/ManualShortTripJoinButton.tsx` — زر التفعيل اليدوي للرحلة القصيرة ضمن `150` مترًا (يظهر بعد بدء الرحلة القصيرة فقط مع الشروط الأربعة وتوحيد رموز الأخطاء وقفل إعادة الضغط بعد التفعيل و`0%` خصومات).
31. `src/features/coride-sync/components/ScheduledSyncWindowCard.tsx` — بطاقة الحجز المسبق للمزامنة (`6–72` ساعة → تأكيد الراكب `90–60` دقيقة → قفل الكابتن `45–30` دقيقة بلا تجميد مبكر وخاضع لتصفية `72` ساعة الموحّدة، مع تقييد الأزرار بدور العارض `viewerRole`).
32. `src/features/coride-sync/components/SharedRideDiscountAccordion.tsx` — منسدلة أكورديون «خصم الرحلات المشتركة» المغلقة مزدوجاً للكابتن المعلن، مقيدة بضبط مقاعد المركبة (`PEND-CORIDE-01`) ومصفّرة ابتداءً (`0%`) وديناميكية `S×S` على المسافات المشتركة بإرادة الكابتن الحرة.
33. `src/features/coride-sync/components/CorideSovereignStatementCard.tsx` — البطاقة الموحّدة لكشف الحساب المرجعي لمقاطع المزامنة (`CAPTAIN`/`RIDER`/`AUDIT_SUMMARY`) المغلقة مزدوجاً والمحصّنة بـ `mountedRef` مع نسخ محلي للملخص وبصفر عمولة (`0%`).

### ج. مسارات Next.js App Router المغلقة مزدوجاً (`src/app/api/coride-sync/**` — `11` مساراً إجمالاً مع بنود `93`، `105`، `112`، `113`، موحّدة البوابة عبر `server-contract.ts`)
34. `src/app/api/coride-sync/health/route.ts` (`GET` — تشمل أدوار المراقبة `ADMIN`/`OWNER`)
35. `src/app/api/coride-sync/reservations/route.ts` (`POST`)
36. `src/app/api/coride-sync/reservations/release/route.ts` (`POST` — تحرير/إلغاء المقعد بـ `Idempotency-Key` و`501`)
37. `src/app/api/coride-sync/match/candidates/route.ts` (`POST` — كابتن فقط)
38. `src/app/api/coride-sync/manual-join/route.ts` (`POST` — كابتن فقط، انضمام يدوي `150م` بالشروط الأربعة وصفر خصومات نظامية و`501`)
39. `src/app/api/coride-sync/scheduled-pool/route.ts` (`POST` — حوض `6–72` ساعة خاضع لتصفية `72` ساعة الموحّدة و`501`)
40. `src/app/api/coride-sync/statement/route.ts` (`GET` — كشف الحساب المرجعي لقراءة المشارك/التدقيق ضمن نافذة `72` ساعة بلا `PII` وبصفر عمولة و`501`)

### د. حزمة الاختبارات الشاملة (`136` حالة اختبار عبر `37` ملف اختبار شاملةً البنود اللاحقة `91..130` + عزل واتساب `?wg=`)
41. `src/features/coride-sync/services/coride-sync-phase1-2.test.ts` (`9/9`)
42. `src/features/coride-sync/services/coride-sync-phase3-and-b15.test.ts` (`7/7`)
43. `src/features/coride-sync/services/coride-sync-phase4.test.ts` (`6/6`)
44. `src/features/coride-sync/services/coride-sync-phase5-acceptance.test.ts` (`5/5`)
45. `src/features/coride-sync/services/coride-sync-hardening-b3.test.ts` (`4/4`)
46. `src/app/api/coride-sync/coride-sync-routes.test.ts` (`7/7` — تغطي مسارات الـ `App Router`: `403`, `401`, `429`, `400`, `413`, `501`)
47. `src/features/coride-sync/components/coride-sync-ui.test.ts` (`6/6` — تغطي الإغلاق المزدوج للمكوّنات وإخفاء المسافات القصيرة وتتابع الصعود و`150م` والحجز المسبق وسلامة المتصفح)
48. `src/features/coride-sync/services/coride-sync-audit-fixes.test.ts` (`4/4`)
49. `src/features/coride-sync/services/coride-sync-op0018-hardening.test.ts` (`3/3`)
50. `src/features/coride-sync/services/coride-sync-op0019-boarding.test.ts` (`3/3`)
51. `src/features/coride-sync/services/coride-sync-op0020-controls.test.ts` (`3/3`)
52. `src/features/coride-sync/services/coride-sync-op0021-phase45-gate.test.ts` (`3/3`)
53. `src/features/coride-sync/services/coride-sync-op0022-hardening.test.ts` (`3/3`)
54. `src/features/coride-sync/services/coride-sync-op0023-forensic.test.ts` (`4/4`)
55. `src/features/coride-sync/services/coride-sync-op0024-forensic.test.ts` (`4/4`)
56. `src/features/coride-sync/services/coride-sync-op0025-spatial-hardening.test.ts` (`4/4`)
57. `src/features/coride-sync/services/coride-sync-op0026-pool-and-options-hardening.test.ts` (`4/4`)
58. `src/features/coride-sync/services/coride-sync-op0027-doctrine.test.ts` (`4/4`)
59. `src/features/coride-sync/services/coride-sync-op0028-atomic-tracking.test.ts` (`6/6`)
60. `src/features/coride-sync/services/coride-sync-op0029-capacity-and-matrix.test.ts` (`7/7`)
61. `src/features/coride-sync/services/coride-sync-cmd06-pipeline.test.ts` (`4/4`)
62. `src/features/coride-sync/services/coride-sync-op0045-purge-and-hardening.test.ts` (`5/5`)
63. `src/features/coride-sync/services/coride-sync-phase2-hardening.test.ts` (`5/5`)
64. `src/features/coride-sync/services/coride-sync-phase3-readiness-audit.test.ts` (`5/5` — تدقيق حتمي لسقف `<= 350` سطراً عبر الملفات الـ `130`، المسارات الـ `11`، الهجرات الـ `22` و`ROLLBACK`، وعزل `contract.ts` و`coride-api-client.ts` و`coride-overlap-route-engine.ts`)
65. `src/features/coride-sync/services/coride-sync-phase4-f3-hardening.test.ts` (`6/6` — `CMD-HARDENING-PHASE4-F3-04`)
66. `src/features/coride-sync/services/coride-sync-phase5-f4-hardening.test.ts` (`6/6` — `CMD-HARDENING-PHASE5-F4-05`)
67. `src/features/coride-sync/services/coride-sync-phase6-f5-statement.test.ts` (`6/6` — `CMD-HARDENING-PHASE6-F5-06`: تغطي `F5-01..F5-08` و`RC-F5-01..RC-F5-05` وكشف الحساب المرجعي وتدقيق `b14.sql` و`verify_coride_sync_b14.sql`)

### هـ. ملفات الهجرة والتحقق والتوثيق للتنصيب البشري (لم تُطبَّق على البيئة الحية)
68. `supabase/migrations/20261203050000_coride_sync_init.sql` (الهجرة التأسيسية المسطّحة #1)
69. `supabase/migrations/20261203060000_coride_sync_hardening_b15.sql` (هجرة التحصين #2)
70. `supabase/migrations/20261203070000_coride_sync_hardening_b3.sql` (هجرة الإصلاحات الفورية #3)
71. `supabase/migrations/20261203080000_coride_sync_hardening_b4.sql` (هجرة التحصين الجنائي #4)
72. `supabase/migrations/20261203090000_coride_sync_hardening_b5.sql` (هجرة التحصين الجنائي #5)
73. `supabase/migrations/20261203100000_coride_sync_hardening_b6.sql` (هجرة التحصين المكاني #6)
74. `supabase/migrations/20261203110000_coride_sync_hardening_b7.sql` (هجرة تحصين الحوض المجدول #7)
75. `supabase/migrations/20261206120000_coride_sync_hardening_b8.sql` (هجرة التطهير الدستوري وتحصين المحطة 2 #8)
76. `supabase/migrations/20261206130000_coride_sync_hardening_b9.sql` (هجرة تحصين المرحلة الثانية #9)
77. `supabase/migrations/20261206140000_coride_sync_hardening_b10.sql` (هجرة التحصين الجنائي الثالث #10)
78. `supabase/migrations/20261206150000_coride_sync_hardening_b11.sql` (هجرة التحصين الجنائي الثالث #11)
79. `supabase/migrations/20261207100000_coride_sync_hardening_b12.sql` (هجرة التحصين الجنائي الرابع #12)
80. `supabase/migrations/20261207110000_coride_sync_hardening_b13.sql` (هجرة التحصين الجنائي الرابع #13)
81. `supabase/migrations/20261208100000_coride_sync_hardening_b14.sql` (هجرة كشف الحساب المرجعي والمحاسبة الموحّدة #14 — `CMD-HARDENING-PHASE6-F5-06`: أعمدة المحاسبة في `coride_legs`، `coride_compute_leg_fare_minor`، `coride_upsert_leg_statement_atomic`، حارس `INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM`، و`coride_get_participant_statement_atomic`)
82. `docs/coride-sync/verify_coride_sync_migration.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرات `init..b9`)
83. `docs/coride-sync/verify_coride_sync_b10_b11.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرتين `b10..b11`)
84. `docs/coride-sync/verify_coride_sync_b12_b13.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرتين `b12..b13`)
85. `docs/coride-sync/verify_coride_sync_b14.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرة `b14`)
86. `docs/coride-sync/CORIDE_OPERATIONS_ARCHIVE.md` (أرشيف عمليات قطاع المزامنة المعزول — مرجعية التوثيق والتدقيق)
87. `docs/coride-sync/PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md` (دليل التنفيذ البشري لبيئة `Staging` و`Canary` و`Kill Switch`)
88. `docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md` (هذا الدليل) + متغيرات `.env.example` المغلقة مزدوجاً (`"false"`).
89. `supabase/migrations/20261208110000_coride_sync_hardening_b15_spatial.sql` (هجرة التحصين المكاني `H3` وبصمة المسار والفرز الخادمي بلا `PII` وإغلاق المسح عند `0` مقاعد #15 — `CMD-HARDENING-P13-SPATIAL-07`)
90. `docs/coride-sync/verify_coride_sync_b15_spatial.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرة `b15_spatial`)
91. `src/features/coride-sync/services/coride-sync-p13-spatial-hardening.test.ts` (اختبارات التحصين المكاني `H3` وخصوصية ما قبل التثبيت وإغلاق المسح عند تعبئة المقاعد)
92. `src/features/coride-sync/services/coride-osrm-verify-handler.ts` (معالج التحقق الهندسي المقيد عبر `OSRM` للكابتن — Dual Fail-Closed، إغلاق مباشر عند `0` مقاعد، وبوابة `501 SANDBOX_MODE_LIVE_DB_UNBOUND` — `CMD-HARDENING-P13-ACTIVE-OSRM-08`)
93. `src/app/api/coride-sync/osrm/verify/route.ts` (مسار `POST /api/coride-sync/osrm/verify` المغلق مزدوجاً بحارس `403 CORIDE_SYNC_DISABLED`)
94. `src/features/coride-sync/components/ActiveSessionOpportunitiesCard.tsx` (بطاقة فرص المسار النشط الموحّدة على جهاز الكابتن — `Article 100`، واجهة أمامية فقط عبر `visibilitychange` بلا عمل خلفي، ترتيب محلي حتمي بلا `PII` وبلا `LLM`، وحالة `OSRM Fail-Closed`)
95. `src/features/coride-sync/services/coride-sync-p13-active-osrm.test.ts` (اختبارات `S6-A..S6-F` للجلسة النشطة، والترتيب المحلي الدفعي، وذاكرة منع التكرار `TTL`، وبوابة `OSRM`، وبطاقة الواجهة الأمامية)
96. `supabase/migrations/20261208120000_coride_sync_hardening_b16_manual_join.sql` (هجرة تحصين المسار اليدوي للرحلات القصيرة `150`م #16 — `CMD-HARDENING-P13-MANUAL-JOIN-09`: مرجعية المسار، عضوية `H3`، تسجيل الوقت والموقع في الحجز والتدقيق، و`auto_sync_allowed=false`)
97. `docs/coride-sync/verify_coride_sync_b16_manual_join.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرة `b16_manual_join`)
98. `src/features/coride-sync/services/coride-sync-p13-manual-join.test.ts` (اختبارات `M7-A..M7-E` للانضمام اليدوي `150`م وتسجيل الوقت والموقع وإغلاق ثغرة `passengerId` و`autoSyncAllowed: false`)
99. `src/features/coride-sync/services/coride-boarding-helpers.ts` (مساعدات تجميد الوحدات الصغرى، إصلاح انحراف خطوة الراكب الثالث، تحديد الراكب الأول، واستمرارية أجرة المقاطع المنفردة/المشتركة — صالحة للمتصفح `100%` — `CMD-HARDENING-P13-PRICING-BOARDING-10`)
100. `src/features/coride-sync/components/CaptainPricingFreezeCard.tsx` (البطاقة الموحّدة لتسعير الكابتن وتجميد الوحدات الصغرى ومرجع أجرة ما قبل الصعود دون خصم `0%` مع تثبيت الاتفاق الشفوي خارج النظام بلا بوابة موافقة إلكترونية — `Article 100`)
101. `supabase/migrations/20261208130000_coride_sync_hardening_b17_pricing_boarding.sql` (هجرة تجميد الوحدات الصغرى وتتابع الصعود والنزول الذري وبقاء الراكب الأول حتى إنزال آخر راكب #17 للتصدير فقط — `CMD-HARDENING-P13-PRICING-BOARDING-10`)
102. `docs/coride-sync/verify_coride_sync_b17_pricing_boarding.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرة `b17_pricing_boarding`)
103. `src/features/coride-sync/services/coride-sync-p13-pricing-boarding.test.ts` (اختبارات `P8-A..P8-E` للوحدات الصغرى، والاتفاق الشفوي خارج النظام، وإصلاح خطوة الراكب الثالث، وبقاء الراكب الأول حتى آخر نزول)
104. `src/features/coride-sync/services/coride-state-and-schedule-handlers.ts` (معالجات حالات المركبة واستعادة `OFFLINE_PRIVATE_TRIP` وجرس الـ `10` دقائق وبوابتي `90–60` و`45–30` دقيقة والتذكير الداخلي `IN_APP_ONLY` بلا كلفة خارجية — `CMD-HARDENING-P13-CAPACITY-STATE-SCHEDULE-11`)
105. `src/app/api/coride-sync/captain-state/route.ts` (مسار `POST /api/coride-sync/captain-state` المغلق مزدوجاً بحارس `403 CORIDE_SYNC_DISABLED` لحالات المركبة واستعادة الرحلة الخاصة وجرس الـ `10` دقائق)
106. `src/features/coride-sync/components/CaptainVehicleStateAndTimerCard.tsx` (البطاقة الموحّدة لحالات المركبة وبوابة استعادة `OFFLINE_PRIVATE_TRIP` ومؤقت/جرس الـ `10` دقائق غير القسري — `Article 100`، صالحة للمتصفح `100%`)
107. `supabase/migrations/20261208140000_coride_sync_hardening_b18_state_schedule.sql` (هجرة تكافؤ استعادة الرحلة الخاصة وتدقيق جرس الـ `10` دقائق وترقية بوابات التذكير الداخلية `90–60` و`45–30` دقيقة #18 للتصدير فقط)
108. `docs/coride-sync/verify_coride_sync_b18_state_schedule.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرة `b18_state_schedule`)
109. `src/features/coride-sync/services/coride-sync-p13-capacity-state-schedule.test.ts` (اختبارات `V9-A, V9-C..V9-G` للسعة التراكمية وإلغاء `75%` وحالات المركبة والـ `10` دقائق وبوابتي `90–60` و`45–30` دقيقة ضمن نافذة `6–72` ساعة المعتمدة)
110. `src/features/coride-sync/services/coride-live-executor-port.ts` (منفذ الحقن المجرد `CorideLiveExecutorPort` وموزّع `dispatchLiveOrSandbox501` بـ `Fail-Closed` وبصفر استيراد لـ `supabase-admin` — `CMD-PATH-A-LIFECYCLE-PORT-13`)
111. `src/features/coride-sync/services/coride-lifecycle-handlers.ts` (معالجات دورة حياة الرحلة والصعود والنزول وكشف المقطع: `handleCreateTripRequest`، `handleTransitionTripStatusRequest`، `handleBoardingActionRequest` — `CMD-PATH-A-LIFECYCLE-PORT-13`)
112. `src/app/api/coride-sync/trips/route.ts` (مسار `POST`/`PATCH /api/coride-sync/trips` المغلق مزدوجاً بحارس `403 CORIDE_SYNC_DISABLED` لإنشاء الرحلة الأم وتبديل حالتها)
113. `src/app/api/coride-sync/boarding/route.ts` (مسار `POST /api/coride-sync/boarding` المغلق مزدوجاً بحارس `403 CORIDE_SYNC_DISABLED` لتتابع الصعود والنزول وتسجيل كشف المقطع)
114. `src/features/coride-sync/services/coride-sync-path-a-lifecycle-port.test.ts` (اختبارات `PathA-1..PathA-6` لمساري `trips` و`boarding` وتكافؤ `LOCK_CAPTAIN` وعزل منفذ `CorideLiveExecutorPort` بصفر `supabase-admin`)
115. `supabase/migrations/20261209100000_coride_sync_hardening_b19_sql_integrity.sql` (هجرة الإصلاحات الجنائية للأولوية `0` #19 للتصدير فقط — `CMD-FORENSIC-FIX-P0-14`: تصحيح `v_trip.polyline` في دالتي الانضمام اليدوي `150`م، واسترداد `available_passenger_seats` ذرياً عند إنزال الراكب في `coride_dropoff_passenger_atomic`)
116. `supabase/migrations/20261209110000_coride_sync_hardening_b20_spatial_purge_owner.sql` (هجرة الإصلاحات الجنائية للأولوية `0` #20 للتصدير فقط — `CMD-FORENSIC-FIX-P0-14`: إعادة دمج حراس `b15_spatial` و`route_signature` مع تجميد الوحدات الصغرى في `coride_create_trip_atomic`، سد فجوات تصفية `72` ساعة لـ `CONFIRMED` و`OPEN`/`DRAFT` المهجورة، وتوقيع `17` وسيطاً بملكية `p_captain_id` في `coride_upsert_leg_statement_atomic`)
117. `docs/coride-sync/verify_coride_sync_b19_b20_forensic.sql` (أداة تحقق مرحلي `BEGIN ... ROLLBACK` للهجرتين `b19` و`b20` تثبت إغلاق العيوب الخمسة على `Staging PostgreSQL`)
118. `src/features/coride-sync/services/coride-sync-b19-forensic-fixes.test.ts` (اختبارات `P0-1..P0-4` لعقود `b19`/`b20` ورفض الزاوية `360` وملكية الكابتن وإعفاء إعادة الإرسال المتطابق وتوحيد `ROLE_FORBIDDEN` و`RATE_LIMITED` وبوابة `503 USER_BLOCKS_UNBOUND` على `OSRM`)
119. `src/features/coride-sync/services/coride-rpc-executor-adapter.ts` (محوّل التنفيذ المحقون المجرّد `createCorideRpcExecutorAdapter` وبيان التواقيع المجمّد `CORIDE_RPC_SIGNATURE_MANIFEST` للدوال الذرية الـ `17` + `verifyOsrmRoute` بـ `Fail-Closed` وبصفر استيراد لـ `supabase-admin` أو `@supabase/*` — `CMD-PRIORITY1-RPC-MAPPER-PORT-15`)
120. `src/features/coride-sync/services/coride-sync-p1-rpc-parity.test.ts` (اختبارات `P1-1..P1-5`: فحص تطابق تلقائي `SQL ≡ TS` لوسطاء الدوال الذرية الـ `17` ورصد التواقيع المكررة `CREATE/DROP` عبر الهجرات `init..b21`، والتحقق من تحويل رموز `HTTP` ومنع تسريب أخطاء القاعدة، وحراسة عزل `supabase-admin`)
121. `supabase/migrations/20261212100000_coride_sync_hardening_b21_arterial_fixes.sql` (هجرة إغلاق التمزقات الشريانية #21 للتصدير فقط — `CMD-ARTERIAL-REMEDIATION-B21-16`: إسقاط التواقيع القديمة الأربعة، تفعيل مصفوفة `S×S` وشرط الراكب الثاني في `coride_resolve_shared_discount_percent`، إغلاق ثغرة `COMPLETED`/`NO_SHOW` في `coride_release_seat_atomic`، والقفل الذري التلقائي `p_reservation_id default null` في `coride_lock_scheduled_captain_atomic`)
122. `docs/coride-sync/verify_coride_sync_b21_arterial.sql` (أداة تحقق مرحلي #10 `BEGIN ... ROLLBACK` للهجرة `b21_arterial_fixes`: فحص صفر تواقيع مكررة في `pg_proc`، `USE_DROPOFF_FOR_COMPLETION`، `UNAUTHORIZED_CAPTAIN`، خصم `0%` المنفرد مقابل `20%` المشترك، والقفل الذري بلا `reservationId`)
123. `src/features/coride-sync/services/coride-rpc-response-mapper.ts` (محوّل الاستجابات ورموز `409 Conflict` الحتمي وتطبيع `snake_case → camelCase` العميق مع حظر تلوث النموذج الأولي وتوحيد `rider_atomic_ref → riderAtomicRefLabel`)
124. `src/features/coride-sync/services/coride-live-route-wiring.ts` (مصنع الحقن الموحّد بنقطة اتصال واحدة `createCorideLiveRouteDeps` لربط جميع مسارات القطاع الـ `11` بـ `liveDbBound: true` و`isBlockedPair` و`resolveTrip*` و`resolveScheduledPoolState` و`osrmConfig.resolveTripRouteContext` بصفر استيراد لـ `supabase-admin`)
125. `src/features/coride-sync/services/coride-api-client.ts` (عميل `HTTP` الموحّد الصالح للمتصفح `100%` `createCorideApiClient` لربط البطاقات الـ `9` بجميع المسارات الـ `11` مع `Authorization: Bearer` و`Idempotency-Key` و`cache: 'no-store'` و`Fail-Closed`)
126. `src/features/coride-sync/services/coride-sync-b21-arterial-remediation.test.ts` (اختبارات `B21-1..B21-5`: عقود `b21.sql`، رموز `409` وتطبيع `camelCase`، مصنع `createCorideLiveRouteDeps` و`health` الحي، منع `COMPLETED` في التحرير، وعميل المتصفح `createCorideApiClient`)
127. `src/features/coride-sync/services/coride-overlap-route-engine.ts` (محرك دمج المسارات المستقلة وتجزئة مقاطع التقاطع المتعددة `CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17` — يحفظ رابط مسار كل راكب وبدايته ونهايته وقيمته المنفصلة ويطبّق نسب خصم الكابتن حصراً على المقاطع المتقاطعة `k >= 2` مع إبقاء المقطع المنفرد `k = 1` بخصم `0%` ومنع أي عرض أو تفاوض سعري من الراكب، صالح للمتصفح `100%`، `0%` عمولة)
128. `supabase/migrations/20261212110000_coride_sync_hardening_b22_overlap_independence.sql` (هجرة استقلالية روابط مسارات الركاب واحتساب مقاطع التقاطع المتعددة #22 للتصدير فقط — `CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17`: أعمدة `rider_route_link` و`overlap_segments_json` على `coride_legs`، توسعة `coride_jsonb_has_forbidden_pricing_key` لحظر مفاتيح التسعير والتفاوض من الراكب، ودالة `coride_compute_overlap_segments_fare_minor`)
129. `docs/coride-sync/verify_coride_sync_b22_overlap_independence.sql` (أداة تحقق مرحلي #11 `BEGIN ... ROLLBACK` للهجرة `b22_overlap_independence`: صفر تواقيع مكررة في `pg_proc`، رفض مفاتيح تقديم/تفاوض السعر من الراكب، ومطابقة حساب مسارات `P1→P5` و`P1→P3` و`P2→P4`)
130. `src/features/coride-sync/services/coride-sync-b22-overlap-independence.test.ts` (اختبارات `B22-1..B22-5`: مسار التقاطع القياسي الثلاثي والترجمة العربية، رفض مفاتيح التفاوض والتسعير من الراكب، ثوابت العقيدة المجمّدة، جسر كشف الحساب الموحّد، والتدقيق الساكن لـ `b22.sql` وأداة التحقق #11)

---

## 2) القياسات الفعلية في البيئة شبه الافتراضية (`50` تكرار — صفر أرقام مخمّنة — بعد دفعة الإصلاحات الفورية `OP-CORIDE-0011`)

| العملية المقاسة (`performance.now()`) | الوسيط (`median`) | المئين 95 (`p95`) | الحد الأقصى (`max`) |
| :--- | :---: | :---: | :---: |
| بناء ممر `H3` الدقة 9 المستمر (`k=1`، استيفاء `200م`) | `1.1423 ms` | `3.7467 ms` | `22.6388 ms` |
| فلترة الخادم بترتيب حتمي (`50` مرشح خام → `5` بلا `PII`) | `0.4502 ms` | `0.7625 ms` | `0.9614 ms` |
| المطابقة الهندسية المحلية بزاوية المقطع في جلسة الكابتن | `0.0107 ms` | `0.0479 ms` | `0.2149 ms` |
| حجز مقعد ذري + تحرير آمن + تدقيق `Append-Only` | `0.0315 ms` | `0.1679 ms` | `0.5517 ms` |
| التسعير بالوحدات الصغرى + البوبب + دورة الحجز المسبق | `0.0057 ms` | `0.0760 ms` | `0.1202 ms` |

### حجم البيانات المنقولة المقاس (`UTF-8 Bytes`) وعدد عمليات القراءة/الكتابة المحاكاة
* **دفعة `5` مرشحين بلا `PII`:** `1,550` بايت (`308` بايت للمرشح الواحد).
* **حمولة طلب الحجز (متضمنةً `passengerId` و`tripId` في `consentSnapshot` — قياس `OP-CORIDE-0022`):** `325` بايت | **استجابة نجاح الحجز:** `110` بايت | **حدث سجل التدقيق:** `372` بايت.
* **عمليات قاعدة البيانات المتوقعة لكل تدفق:**
  * استعلام المرشحين الخادمي: `3` قراءات / `0` كتابات (فهرس `GIN` على `corridor_h3_cells` + حالة الكابتن + `user_blocks`).
  * الحجز الذري (`coride_reserve_seat_atomic`): `5` قراءات / `3` كتابات + `1` سجل تدقيق (بترتيب أقفال موحّد مانع للتشابك).
  * التحرير الذري (`coride_release_seat_atomic`): `2` قراءات / `2` كتابات + `1` سجل تدقيق (بترتيب الأقفال الموحّد `captain_states → trips → reservations` وإعادة `idempotent_replay`).
  * سحب دفعة الحوض المجدول (`coride_claim_due_scheduled_pool`): `1` قراءة / `1` كتابة عبر `FOR UPDATE SKIP LOCKED` بحارس `service_role`.
* **استدعاءات الذكاء الاصطناعي (`LLM`):** **`0` استدعاء (`0` توكن — صفر تكلفة LLM)**.

---

## 3) بنود التكلفة التشغيلية الواجب قياسها بشرياً في بيئة الاختبار (`Staging`) قبل الإطلاق
*(لا تُدرج أي أرقام دولارية مخمّنة؛ تُقاس هذه البنود فعلياً على البنية التحتية الحقيقية قبل فتح المفاتيح)*:
1. **قاعدة البيانات (`Supabase PostgreSQL`):** زمن تنفيذ الـ RPC الحقيقي، استهلاك التخزين/WAL لجداول `coride_*` وسجل التدقيق التراكمي، وحجم الـ Egress لـ PostgREST.
2. **خادم التوجيه المستقل (`Self-Hosted OSRM` — خريطة الأردن):** استهلاك المعالج والذاكرة وزمن الـ RTT عبر Nginx/HTTPS تحت الضغط المستهدف.
3. **البنية التحتية للتطبيق (`Railway / Next.js`):** استهلاك الذاكرة وزمن استجابة مسارات `/api/coride-sync/**` عند التفعيل التدريجي.
4. **الذكاء الاصطناعي (`LLM`):** صفر تكلفة دائماً (المطابقة حتمية بالكامل).

---

## 4) قائمة التحقق الإلزامية للمبرمج البشري والضوابط التشغيلية المحسومة لبيئة `Staging`

* [x] **عقيدة شبكة بينكم الإعلانية الرقمية السيادية (`OP-CORIDE-0027` — `BINKOM-AD-NETWORK-DOCTRINE-V1.0`):**
  * شبكة بينكم شبكة إعلانات رقمية لنشر إعلانات تفرّغ الكباتن وطلبات الركاب وإتاحة الاطلاع على بورصة أسعار الكباتن؛ لا تفرض أسعارًا، لا تأخذ عمولات (`0%`)، لا تتدخل في فض النزاعات، لا تفرض قيودًا تشغيلية على المستخدم، لا تعاقب ولا تحجب ولا تلزم أي مستخدم بالالتزام، ويتم رفع الطلب واستقباله والموافقة بين الكابتن والراكب ذاتيًا ضمن المنظومة الإلكترونية، ويبقى `public.user_blocks` خيار حظر شخصي متبادل يبادر به المستخدم لا حجبًا من الشبكة.
* [x] **التتبّع الذري لتعدد طلبات الراكب وحسم الموافقات المعلّقة بالخيار «ب» (`OP-CORIDE-0028`):**
  * ربط طلبات الراكب بمرجع ذري رتيب (`rider_atomic_id` + `atomicSeq`) ومقارنة إحداثيات المسار والاتجاه ومدة/وقت التنفيذ؛ وإغلاق أي ارتباط معلّق عند الكابتن غير المختار أو غير المتوافق فوراً بسبب تقني ظاهر ومحايد (`SESSION_STATE_SUPERSEDED` / `ROUTE_OR_TIME_WINDOW_MISMATCH` / `STALE_OFFER_STATE`) لحماية الكابتن من التعليق دون أي تدخل تنظيمي أو فض نزاع أو عقوبة أو عمولة، مع إبقاء الطلبات المنفصلة زمنياً مستقلة.
* [x] **مبدّل سعة الركاب المتتابعة وبوابة مقاعد المركبة وجدول «خصم الرحلات المشتركة» `S×S` (`OP-CORIDE-0029` + التطهير الدستوري `OP-CORIDE-0045`):**
  * اشتراط ضبط عدد مقاعد المركبة (`1..8`) للكابتن المعلن قبل فتح جدول «خصم الرحلات المشتركة» (`PEND-CORIDE-01`)، وتوليد مصفوفة مثلّثية ديناميكية `S×S` مصفّرة ابتداءً (`0%` — `buildZeroSharedDiscountMatrix` بعد إزالة أي نسب استرشادية غير صفرية نهائياً) تُطبّق على المسافة المشتركة فقط بإرادة الكابتن (`0%` عمولة/خصم/عقوبة من الشبكة)، ومزامنة مبدّل المقاعد بالمتبقي الفعلي التراكمي للراكب الأول والثاني والثالث حتى `seats_full` مع حماية ذرية مانعة للسباق على آخر مقعد، وإبقاء التكامل مع `src/features/auth/components/steps/vehicle-step.tsx` و`src/features/captain/components/price-per-km-setup-modal.tsx` جاهزاً للتنصيب البشري ضمن البند المقدس وأولوية البناء القائم.
* [x] **الضوابط التشغيلية المحسومة (`OP-CORIDE-0017` + `OP-CORIDE-0020`):**
  1. **الـ `9` خيارات بالواجهة مقابل دفعة الخادم (`3–5` مرشحين بلا `PII`):** سقف عرض حتمي بالواجهة بحد أقصى `9` خيارات بلا `PII` وبلا `LLM` ولا يُنشئ حجزاً أو التزاماً مالياً، مع بقاء دفعة الخادم مقيدة حصراً بـ `3–5` مرشحين مؤهلين بلا `PII` بعد فرز `H3` الدقة `9` (`k=1`).
  2. **تعافي انقطاع الاتصال أو نسيان إنهاء `OFFLINE_PRIVATE_TRIP`:** تعليق تشغيلي بلا عودة تلقائية للرادار، وطلب تأكيد صريح (`مكتملة/منتهية` أم `ما زالت جارية`) مع تسجيل في `coride_audit_events`، وعدم السماح بإنشاء رحلة أو استقبال طلبات أو العودة إلى `AVAILABLE` إلا بعد التأكيد الصريح وخلوّ الموانع وإقرار الجاهزية.
  3. **منطقة `H3` الدقة `9` ومؤقّت الـ `10` دقائق لبوبب إنهاء الرحلة:** اعتماد `H3` الدقة `9` (`k=1`، مع استبعاد الطبقة المقصاة ودون الاستغناء عن فحص المسار و`OSRM`)، وتفعيل تنبيه/جرس مع بوبب إنهاء الرحلة بعد `10` دقائق من الوقت المرجعي للإحداثيات دون أي إنهاء قسري صامت أو إضرار ببقية الركاب أو خصم/عقوبة آلية، مع تسجيل الحدث في `coride_audit_events`.
* [x] **إلزاميات إغلاق الفجوات المرصودة قبل التثبيت (`OP-CORIDE-0018`, `OP-CORIDE-0025`, `OP-CORIDE-0038`, `OP-CORIDE-0043`, `OP-CORIDE-0045`, `SYNC-CMD-01..10`):**
  1. فرض اكتمال وصلاحية حقول الموافقة (`agreementVersion`, `consentRecordedAt`, `baseFareBeforeDiscount`, ومطابقة `passengerId`/`tripId`) + التجميد العميق (`Object.freeze`) لـ `passengerConsentSnapshot` عند الحفظ (`reserveSeatAtomic`) والاسترجاع (`getReservationsForTrip`) في `semi-virtual-store.ts` + الفحص الصارم (`Fail-Closed`) على كامل جسم الحجز ضد مفاتيح التسعير والخصم/الغرامة المحظورة وتجاوز عمق التداخل (`> 8`).
  2. التحقق من تطابق `captainId` وصلاحية القيم وتاريخ التجميد وتطبيق `Object.freeze` عند إنشاء الرحلة (`createMasterTrip`).
  3. تحصين مكوّنات الواجهة (`TripModeSelectorModal.tsx`, `BoardingSequenceController.tsx`, `ManualShortTripJoinButton.tsx`) ضد `NaN` والقيم غير المنتهية أو السالبة، وعرض `agreementVersion` و`frozenAt` وحماية عرض المسافة (`150م`).
  4. **التمييز الزمني الصريح:** هجرات التصدير في `Supabase` تعتمد `created_at` (و`occurred_at` في سجل التدقيق) المميّز صراحةً عن `createdAt` في بنية `Firebase` القديمة.
* [x] **مطابقة بروتوكول 16 والتطهير الدستوري والمراحل الثلاث (`OP-CORIDE-0044..0048`):**
  1. **التطهير الدستوري (`CMD-PURGE-AUDIT-01` + `CMD-CONSTITUTION-PURGE-01`):** تصفير مصفوفة `S×S` ابتداءً إلى `0%` (`buildZeroSharedDiscountMatrix`)؛ حذف `noShowOrCancelRuleNote` كلياً وإلغاء وإغلاق `PEND-CORIDE-FIN` أرشيفياً (`0%` لا غرامات أو التزامات مالية — `CORR-CORIDE-0045`)؛ وتوحيد سقف الحوض المجدول عند `6–72` ساعة (`CORIDE_SCHEDULED_MAX_HOURS = 72`, `subjectTo72hPurge: true`, `coride_pool_lead_window_6_72h`).
  2. **إغلاق ثغرات المحطة 2 والمرحلة الثانية والتهيئة الثالثة (`INT-FORENSIC-CORIDE-2026-12-06-001` & `-002` + `CMD-PHASE3-STAGING-HANDOVER-03`):** إغلاق `F-02`/`F-03`/`F-04`/`F-09`، وإغلاق `F2-01/C-01`، `F2-02`، `F2-04/F2-05`، `C-04/F2-07`، `F2-08`، و`F2-11`، وإضافة بوابة التدقيق الآلي الحتمي `coride-sync-phase3-readiness-audit.test.ts` ودليل التنفيذ البشري `docs/coride-sync/PHASE3_HUMAN_STAGING_AND_CANARY_RUNBOOK.md`.
  3. **قاعدة حزمة التصدير المحدّثة (إلزامي قبل `Staging`):** أُزيلت جميع اللقطات المضغوطة المتقادمة (`13` ملفاً: `coride-sync-export-op0015.zip` و`op0018..op0029.zip`) من جذر المستودع؛ ويجب على المبرمج البشري حزم **الملفات الـ `130` الحالية المحدّثة من مساحة العمل** وتشغيل `node --test` (`37` ملف اختبار / `136` اختباراً) وأدوات التحقق الإحدى عشرة (`verify_coride_sync_migration.sql` حتى `verify_coride_sync_b22_overlap_independence.sql`) وتوليد بصمة `SHA-256` جديدة في بيئة التسليم.
  4. **تحصين التقارير الجنائية والأولويات `(0)` و`(1)` وإغلاق التمزقات الشريانية واستقلالية مسارات التقاطع (`CMD-HARDENING-PHASE5-F4-05` & `PHASE6-F5-06` & `P0-14` & `P1-15` & `CMD-ARTERIAL-REMEDIATION-B21-16` & `CMD-OVERLAP-ROUTE-INDEPENDENCE-B22-17`):** إغلاق `F4-01..06` (`b12..b13`)، `F5-01..08` (`b14`)، عيوب الأولوية `(0)` (`b19..b20`)، محوّل `RPC` (`P1-15`)، التمزقات الشريانية (`b21_arterial_fixes`)، ومحرك وهجرة استقلالية روابط مسارات الركاب ودمج خصومات التقاطع الحصرية للكابتن (`b22_overlap_independence` و`coride-overlap-route-engine.ts`).
* [ ] **بنود معلّقة موسومة رسمياً كـ «قيد قرار قيادي / تنصيب بشري» (لا يُجتهَد فيها داخل AI Studio):**
  1. **البوابة الإعلانية** وربطها بالواجهة الأمامية الإنتاجية (`قيد قرار قيادي / تنصيب بشري`).
  2. **حوكمة التصفية الموحّدة `72` ساعة وجسر الرحلة الخاصة وكشف دقائق الرادار الخارجي (`F3-01`/`RC-CORIDE-06`/`F5-05`/`F5-06`):** تظل جميع التوصيلات الخارجية (`purge-72h-ledger.ts`، `consume_captain_radar_minutes`، الرحلات الخاصة) **«قيد قرار قيادي / تنصيب بشري»** صوناً للعزل القطعي `[99]`.
  3. **التنصيب البشري (`Staging`) وتطبيق الهجرات الـ `21` بالترتيب (`قيد قرار قيادي / تنصيب بشري`):** تطبيق `20261203050000_coride_sync_init.sql` حتى `20261212100000_coride_sync_hardening_b21_arterial_fixes.sql`، ثم تشغيل أدوات التحقق العشر (`verify_coride_sync_migration.sql` حتى `verify_coride_sync_b21_arterial.sql`) في `Staging`.
* [ ] **ربط مسارات App Router الإحدى عشرة بـ Supabase RPC ومحوّل OSRM عبر حقن `createCorideLiveRouteDeps` في بيئة Staging فقط (`قيد قرار قيادي / تنصيب بشري`):** استدعاء واحد لـ `createCorideLiveRouteDeps({ callRpc, isBlockedPair, lookupTripById, lookupScheduledPoolById, osrmConfig, ... })` قبل رفع الإغلاق المزدوج.
* [ ] **الإطلاق التدريجي المراقب (`Canary` + `Kill Switch` — `قيد قرار قيادي / تنصيب بشري`):** فتح `CORIDE_SYNC_ENABLED="true"` و`NEXT_PUBLIC_CORIDE_SYNC_ENABLED="true"` على شريحة محدودة مع زر إغلاق فوري (`Kill Switch`).
