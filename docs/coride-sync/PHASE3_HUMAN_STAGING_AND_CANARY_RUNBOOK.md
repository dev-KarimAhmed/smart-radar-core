# دليل التنفيذ البشري للمرحلة الثالثة — `Staging` و`Canary` (`Co-Ride Sync`)

* **المرجعيات:** `CMD-PHASE3-STAGING-HANDOVER-03` + `CMD-HARDENING-PHASE4-F3-04` + `CMD-HARDENING-PHASE5-F4-05` + `CMD-HARDENING-PHASE6-F5-06` + `OP-CORIDE-0045..0048+` + `INT-FORENSIC-CORIDE-2026-12-06-001..003` + `INT-FORENSIC-CORIDE-2026-12-07-004` + `INT-FORENSIC-CORIDE-2026-12-08-005` + `BINKOM-AD-NETWORK-DOCTRINE-V1.0` (`0%`) + `CORIDE-DECISIVE-REF-V1.0`.
* **نطاق هذه الوثيقة:** فصل قطعي بين **العمل المعزول المكتمل داخل مساحة التطوير** وبين **أعمال التنصيب والتحقق البشري في `Staging` و`Canary`** (الموسومة أدناه كـ **«قيد قرار قيادي / تنصيب بشري»**).
* **الوضع الراهن للقطاع:** مغلق مزدوجاً (`CORIDE_SYNC_ENABLED="false"` و`NEXT_PUBLIC_CORIDE_SYNC_ENABLED="false"` ← `HTTP 403`) ومفصول تماماً عن قواعد البيانات الحية (`501 SANDBOX_MODE_LIVE_DB_UNBOUND`) مع عزل `100%` للرحلات الخاصة ومجموعات `?wg=` وتجميد كامل لـ `CSS` والهوية البصرية.

---

## 1) ما أُنجِز فعلياً داخل البيئة المعزولة (جاهز للتسليم البشري)
1. **اكتمال الملفات الـ `130` المعزولة للقطاع (`<= 350` سطراً لكل ملف دون استثناء):**
   * النواة والخدمات ومنفذ الحقن المجرد `CorideLiveExecutorPort` ومحوّل `createCorideRpcExecutorAdapter` (`SQL ≡ TS`) ومصنع الربط الموحّد `createCorideLiveRouteDeps` وعميل المتصفح `createCorideApiClient` ومحرك دمج مسارات التقاطع المستقلة `coride-overlap-route-engine.ts` ومكوّنات الواجهة المغلقة مزدوجاً (`9` مكوّنات بلا تعديل `CSS` على القائم) + مسارات `App Router` الـ `11` + حزمة الاختبارات الشاملة (`37` ملف اختبار / `136` حالة اختبار) + الهجرات المسطّحة الـ `22` للتصدير فقط (`init..b22`) + ملفات التحقق والأرشيف والتوثيق الـ `14` في `docs/coride-sync/`.
2. **التطهير الدستوري والتحصين الجنائي المكتمل (`OP-CORIDE-0045..0048+` + `CMD-HARDENING-PHASE4-F3-04` + `CMD-HARDENING-PHASE5-F4-05` + `CMD-HARDENING-PHASE6-F5-06`):**
   * مصفوفة خصم الرحلات المشتركة `S×S` صفريّة ابتداءً (`0%`)، وإلغاء `PEND-CORIDE-FIN` نهائياً (`0%` بلا غرامات أو عمولات أو حجب)، وتوحيد نافذة الحوض المجدول عند `6–72` ساعة الخاضعة للتصفية الموحّدة (`subjectTo72hPurge: true`).
   * إغلاق فجوات التقارير الجنائية الخمسة (`F-02..F-09`، `F2-01..F2-11`، `F3-01..F3-07`/`RC-CORIDE-01..06`، `F4-01..F4-06`/`RC-F4-01..06`، و`F5-01..F5-08`/`RC-F5-01..05` عبر `b14.sql` ومحرك وبطاقة ومسار كشف الحساب المرجعي).
3. **التحقق الساكن والبنائي المكتمل داخل مساحة التطوير:**
   * اجتياز البناء الإنتاجي (`next build` + `esbuild`) وفحص الأنواع الساكن (`tsc --noEmit`) بصفر أخطاء.

---

## 2) خطوات التنصيب والتحقق البشري الإلزامية في بيئة `Staging` («قيد قرار قيادي / تنصيب بشري»)
*(لا يُنفَّذ أي بند من البنود التالية من داخل بيئة التطوير المعزولة؛ يُنفّذها المهندس البشري حصراً على بيئة `Staging` معزولة عن الإنتاج)*:

### الخطوة 2.1 — التحقق البرمجي والاختبارات الشاملة على جهاز التسليم البشري
```bash
npx tsc --noEmit
npm run build
node --import tsx --test \
  src/features/coride-sync/services/*.test.ts \
  src/features/coride-sync/components/coride-sync-ui.test.ts \
  src/app/api/coride-sync/coride-sync-routes.test.ts
```
* **معيار النجاح الإلزامي:** اجتياز جميع ملفات الاختبار الـ `37` (`136` اختباراً) شاملةً `coride-sync-phase3-readiness-audit.test.ts` و`coride-sync-p1-rpc-parity.test.ts` و`coride-sync-b21-arterial-remediation.test.ts` و`coride-sync-b22-overlap-independence.test.ts` وحزم `p13-*` بنسبة `100%` (صفر فشل).

### الخطوة 2.2 — تطبيق الهجرات الـ `22` بالترتيب على `Staging PostgreSQL` فقط
تُطبّق الهجرات الـ `22` التالية بالترتيب الزمني الدقيق على قاعدة `Staging` فقط (وبعد التحقق من وجود جدول `public.user_blocks` ومطابقة أنواع المعرّفات و`auth.users`/`profiles`):
1. `supabase/migrations/20261203050000_coride_sync_init.sql`
2. `supabase/migrations/20261203060000_coride_sync_hardening_b15.sql`
3. `supabase/migrations/20261203070000_coride_sync_hardening_b3.sql`
4. `supabase/migrations/20261203080000_coride_sync_hardening_b4.sql`
5. `supabase/migrations/20261203090000_coride_sync_hardening_b5.sql`
6. `supabase/migrations/20261203100000_coride_sync_hardening_b6.sql`
7. `supabase/migrations/20261203110000_coride_sync_hardening_b7.sql`
8. `supabase/migrations/20261206120000_coride_sync_hardening_b8.sql`
9. `supabase/migrations/20261206130000_coride_sync_hardening_b9.sql`
10. `supabase/migrations/20261206140000_coride_sync_hardening_b10.sql`
11. `supabase/migrations/20261206150000_coride_sync_hardening_b11.sql`
12. `supabase/migrations/20261207100000_coride_sync_hardening_b12.sql`
13. `supabase/migrations/20261207110000_coride_sync_hardening_b13.sql`
14. `supabase/migrations/20261208100000_coride_sync_hardening_b14.sql`
15. `supabase/migrations/20261208110000_coride_sync_hardening_b15_spatial.sql`
16. `supabase/migrations/20261208120000_coride_sync_hardening_b16_manual_join.sql`
17. `supabase/migrations/20261208130000_coride_sync_hardening_b17_pricing_boarding.sql`
18. `supabase/migrations/20261208140000_coride_sync_hardening_b18_state_schedule.sql`
19. `supabase/migrations/20261209100000_coride_sync_hardening_b19_sql_integrity.sql`
20. `supabase/migrations/20261209110000_coride_sync_hardening_b20_spatial_purge_owner.sql`
21. `supabase/migrations/20261212100000_coride_sync_hardening_b21_arterial_fixes.sql`
22. `supabase/migrations/20261212110000_coride_sync_hardening_b22_overlap_independence.sql`

### الخطوة 2.3 — تشغيل أدوات التحقق المرحلي الـ `11` (`BEGIN ... ROLLBACK`) في `Staging`
```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_migration.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b10_b11.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b12_b13.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b14.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b15_spatial.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b16_manual_join.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b17_pricing_boarding.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b18_state_schedule.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b19_b20_forensic.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b21_arterial.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b22_overlap_independence.sql
```
* **معيار النجاح الإلزامي:** انتهاء السكربتات الإحدى عشرة بـ `ROLLBACK` دون أي خطأ (صفر أثر متبقٍ في الجداول)، وتأكيد خلو `pg_proc` من التواقيع المكررة والتحقق من `RLS` وسجل التدقيق و`b8..b22_overlap_independence`.

### الخطوة 2.4 — توليد حزمة التصدير `.zip` وبصمة `SHA-256` الرسمية بشرياً
* **تنظيف الجذر مكتمل:** تم حذف جميع اللقطات المضغوطة المتقادمة (`13` ملفاً: `op0015.zip` و`op0018..op0029.zip`) منعاً لأي التباس.
* يُولّد المهندس البشري أرشيفاً جديداً يضم **الملفات الـ `130` المدرجة في `docs/coride-sync/PHASE5_EXPORT_READINESS_AND_ZIP_CHECKLIST.md`** ويحسب بصمة `SHA-256` رسمياً (`sha256sum`) ويقيّدها في محضر التسليم البشري.

### الخطوة 2.5 — ضوابط الربط الحي في `Staging` قبل رفع `501`
عند استبدال بوابة المحاكاة `501 SANDBOX_MODE_LIVE_DB_UNBOUND` بالربط الفعلي مع `Supabase RPC` وخادم `OSRM` المستقل في `Staging`، يُلزم المهندس البشري بالتالي:
1. استدعاء مصنع الربط الموحّد `createCorideLiveRouteDeps({ callRpc, isBlockedPair, lookupTripById, lookupScheduledPoolById, osrmConfig, ... })` (الذي يفعّل `liveDbBound: true` و`liveExecutor: createCorideRpcExecutorAdapter(...)` وجميع دوال التحقق الخادمي و`resolveTripRouteContext` بنقطة حقن واحدة بصفر استيراد لـ `supabase-admin` داخل القطاع)؛ وأي نقص في الحقن يُغلق المسار تلقائياً بـ `503` أو `501` (`Fail-Closed`).
2. تمرير قائمة سماح صريحة `allowedHosts` لخادم `OSRM` المستقل عبر HTTPS (منع `SSRF` والعناوين الخاصة، سقف استجابة `256 KiB`، مع `autoAcceptAllowed: false` دائماً)، واستخدام `createCorideApiClient` من `contract.ts` في الواجهة الأمامية لربط البطاقات الـ `9` مع `cache: 'no-store'`.
3. إغلاق فحوصات التكامل البشري في `Staging` (`F-01` و`F-05` وقياس كلفة DB/OSRM/Railway الفعلية وتأكيد عزل الرحلات الخاصة ومجموعات `?wg=` بنسبة `100%`).

---

## 3) بوابات الإطلاق التدريجي (`Canary`) وزر الإغلاق الفوري (`Kill Switch`) — «قيد قرار قيادي / تنصيب بشري»
1. **عدم الفتح دون قرار قيادي مكتوب:** لا يُفتح القطاع في الإنتاج إلا بعد اجتياز جميع خطوات القسم (2) وصدور قرار قيادي صريح.
2. **شروط `Canary`:** تفعيل المفتاحين معاً (`CORIDE_SYNC_ENABLED="true"` و`NEXT_PUBLIC_CORIDE_SYNC_ENABLED="true"`) على شريحة تجريبية محدودة مع مراقبة لحظية لأخطاء `4xx/5xx`، وزمن `OSRM RTT`، وحجم القراءات/الكتابات في `PostgreSQL`، وخلوّ السجلات من أي `PII`.
3. **إجراء `Kill Switch` الفوري (أقل من 60 ثانية):** عند رصد أي انحراف أو تعارض، يُعاد فوراً أيٌّ من المفتاحين (أو كلاهما) إلى `"false"` (`CORIDE_SYNC_ENABLED="false"` و`NEXT_PUBLIC_CORIDE_SYNC_ENABLED="false"`):
   * تُغلق جميع مسارات `/api/coride-sync/**` الإحدى عشرة فوراً بـ `HTTP 403 CORIDE_SYNC_DISABLED`، وتختفي مكوّنات الواجهة المعزولة التسعة فوراً (`return null`) دون أي أثر على الرحلات الخاصة أو مجموعات `?wg=`.

---

## 4) البنود المعلّقة الموسومة رسمياً كـ «قيد قرار قيادي / تنصيب بشري»
* **`PEND-CORIDE-01` (ربط سعة مقاعد المركبة الإجباري):** جاهز داخل القطاع المعزول (`1..8` مقاعد)، بينما ربطه بالملفات القائمة خارج القطاع (`src/features/auth/components/steps/vehicle-step.tsx` و`src/features/captain/components/onboarding/captain-vehicle-step.tsx` و`src/features/captain/components/price-per-km-setup-modal.tsx`) يظل **«قيد قرار قيادي / تنصيب بشري»** صوناً للبند المقدس وأولوية البناء القائم.
* **البوابة الإعلانية وربطها بالواجهة الإنتاجية:** **«قيد قرار قيادي / تنصيب بشري»**.
* **حوكمة وجدولة التصفية `72` ساعة وجسر الرحلة الخاصة (`CR-CORIDE-04` / `PEND-CORIDE-LEGAL` / `F3-01` / `F5-06`):** دالة التصفية الآمنة `coride_purge_expired_72h_records` جاهزة في `b10.sql`، بينما ربطها الخارجي بـ `trips_72h_ledger` و`purge-72h-ledger.ts` ومطابقة `auth.users`/`profiles` وربط جسر `OFFLINE_PRIVATE_TRIP` (`RC-CORIDE-06`) بالرحلات الخاصة تظل **«قيد قرار قيادي / تنصيب بشري»**.
* **فصل كشف دقائق الرادار المدفوعة الخارجي (`F5-05` — `consume_captain_radar_minutes`):** يقع خارج قطاع المزامنة؛ أي تعديل على دفتر دقائق الرادار أو المحفظة الخارجية يظل **«قيد قرار قيادي / تنصيب بشري»** التزاماً بقاعدة العزل القطعي `[99]`.
* **تنويه أرشيفي ثابت (`CORR-CORIDE-0045`):** البند التاريخي `PEND-CORIDE-FIN` **ملغى ومغلق نهائياً (`ABOLISHED — 0%`)**؛ لا غرامات ولا عمولات ولا خصومات آلية ولا تدخل في النزاعات.
