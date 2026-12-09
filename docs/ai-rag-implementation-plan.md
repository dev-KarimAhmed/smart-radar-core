# خطة التنفيذ الكاملة والأمنية (Implementation Plan): ربط `smart-radar-core` مع `rag-system` و Supabase

هذه الوثيقة تضع خطة التنفيذ الهندسية والأمنية لربط مشروع الرادار (`smart-radar-core`) بمحرك `rag-system` وقاعدة بيانات **Supabase**، مع تمكين **الأدمن** من رفع وتحديث ملفات الـ PDF الخاصة بالبيزنس مباشرة من لوحة التحكم ليقرأ منها المساعد الذكي فوراً.

---

## 1. كيف يتكامل `rag-system` مع Supabase؟ (توضيح معماري مهم)

لفهم الربط بدقة، يجب التمييز بين **قاعدتي بيانات** في معمارية الـ RAG:

### أ) قاعدة البيانات العلائقية وسجل المحادثات (`Supabase PostgreSQL`) — مدعومة جاهزة
محرك `rag-system` مبني على `SQLAlchemy`، ولذلك يتكامل مباشرة مع **Supabase (PostgreSQL)** بدون تعديل في كود `rag-system` في مسارين:
1. **تخزين سجل المحادثات والرفوعات (`HISTORY_STORE=postgres`):**
   - عبر ضبط `HISTORY_DB_URL` على رابط اتصال Supabase PostgreSQL، تُحفظ سجلات المحادثات وعمليات رفع الـ PDF داخل Supabase بدلاً من MongoDB/SQLite.
2. **الوضع الحي للاستعلام عن البيانات (`mode: "database"` عبر `DATABASE_URL`):**
   - يستطيع المحرك قراءة الجداول المسموحة في Supabase (مثل جداول الأسئلة أو الباقات العامة أو البيانات المصرح بها) عبر طبقة `stores/sql_reader.py` المحمية بـ `SELECT` فقط.

> **متطلب تقني وحيد في بيئة تشغيل `rag-system`:** تثبيت تعريف PostgreSQL `psycopg2-binary` داخل الـ `venv` الخاص بـ `rag-system`.

### ب) قاعدة بيانات المتجهات (`Vector Database`) — أين تُخزَّن مقاطع الـ PDF؟
محرك `rag-system` يدعم حالياً مدمجاً (`out-of-the-box`) خيارين عبر `BaseVectorStore`:
1. **`VECTOR_STORE=qdrant` (Qdrant Cloud أو Self-Hosted):** جاهز فوراً دون أي تعديل كود.
2. **`VECTOR_STORE=chroma` (محلي على سيرفر `rag-system`):** جاهز فوراً بتكلفة `$0` ودون اشتراك خارجي.
3. **خيار مستقبلي (`Supabase pgvector`):** إذا أردت لاحقاً أن تكون المتجهات نفسها داخل Supabase أيضاً (لتصبح قاعدة واحدة لكل شيء)، يمكن إضافة محوّل واحد جديد في `rag-system/stores/pgvector_store.py` يرث من `BaseVectorStore` مع تفعيل `CREATE EXTENSION vector` في Supabase.

**التوصية العملية للبدء السريع والآمن:**
- استخدام **Supabase** كقاعدة بيانات للبيزنس وسجلات الـ RAG (`DATABASE_URL` + `HISTORY_DB_URL`) + تخزين نسخ الـ PDF المرفوعة في **Supabase Storage**.
- واستخدام **`qdrant`** (أو `chroma`) لتخزين متجهات الـ PDF داخل `rag-system` حتى لا نُجري تعديلات غير ضرورية على محرك `rag-system` في المرحلة الأولى.

---

## 2. المعمارية الأمنية الكاملة (`Zero-Trust Architecture`)

```text
[المتصفح: الراكب / الكابتن / الأدمن]
        │  (جلسة Supabase / Admin Auth فقط — لا توجد مفاتيح RAG هنا)
        ▼
[Next.js API Proxy في smart-radar-core]
  ├── POST /api/admin/ai-knowledge/upload  (محمي بـ verifyAdminCaller + فحص %PDF-)
  └── POST /api/ai-assistant/chat          (محمي بـ Rate Limit + فرض role/sector من السيرفر)
        │  (اتصال Server-to-Server مع Header سري: X-API-Key)
        ▼
[خادم rag-system (FastAPI)]
  ├── PLAYGROUND_MODE=false   (إيقاف وضع التجربة المفتوح)
  ├── ENABLE_UI=false         (إغلاق الواجهة العامة و Swagger في الإنتاج)
  ├── API_ACCESS_KEY=...      (مفتاح سري مشترك يرفض أي طلب بدونه)
  ├── Vector Store (Qdrant/Chroma) ◄── فهرسة مقاطع الـ PDF
  └── Supabase Read-Only Role (rag_readonly) ◄── SELECT فقط على جداول محددة
```

### ضوابط الأمان الإلزامية (Security Hardening Checklist)
1. **عزل خادم `rag-system`:**
   - لا يتواصل المتصفح مع `rag-system` مباشرة أبداً.
   - في الإنتاج: تفعيل `API_ACCESS_KEY` قوي (32+ بايت عشوائي)، وضبط `PLAYGROUND_MODE=false` و `ENABLE_UI=false`.
   - حظر الوصول الخارجي المباشر لمنفذ `rag-system` عبر جدار الحماية (Firewall / Private Network) بحيث لا يقبل الاتصال إلا من سيرفر `smart-radar-core` فقط.
2. **حساب قراءة فقط معزول في Supabase (`rag_readonly`):**
   - إنشاء Role مستقل في Postgres لا يملك إلا صلاحية `USAGE` على `public` و `SELECT` فقط على الجداول أو الـ Views العامة المحددة في `DB_ALLOWED_TABLES`.
   - منع وصوله نهائياً إلى `auth.*` أو جداول بيانات المستخدمين الحساسة (`phone`, `email`, `tokens`, `wallets`, `contracts`).
   - فرض `statement_timeout = '5s'` و `DB_MAX_ROWS=50`.
3. **حماية بوابة رفع الـ PDF للأدمن:**
   - التحقق الصارم عبر `verifyAdminCaller(req)` واقتصار الرفع على `GENERAL_ADMIN` (أو المشرفين المصرح لهم).
   - فحص الملف على السيرفر قبل تمريره: الامتداد `.pdf` + التحقق من التوقيع الثنائي للملف (Magic Bytes `%PDF-`) + حد أقصى للحجم (مثلاً `15 MB`).
4. **حماية نقطة المحادثة (`/api/ai-assistant/chat`):**
   - تطبيق `consumeRateLimit` لكل مستخدم / IP لمنع استنزاف حصة Gemini.
   - فرض طول أقصى للسؤال (مثلاً `500` حرف).
   - **فرض الـ `sector` من السيرفر** حسب دور الجلسة (`rider` أو `captain`) حتى لا يطلب الراكب أسئلة خاصة بالكابتن أو العكس.

---

## 3. مراحل التنفيذ خطوة بخطوة (Implementation Phases)

### المرحلة الأولى: تجهيز Supabase و `rag-system` (البنية التحتية)
1. **في Supabase:**
   - إنشاء Role `rag_readonly` ومنحه `SELECT` فقط على الجداول/الـ Views المسموحة (مثل `quick_faq_items` أو Views ملخصة للباقات).
   - إنشاء Bucket خاص (Private) باسم `ai-knowledge-pdfs` في Supabase Storage لحفظ نسخ ملفات الـ PDF المرفوعة من الأدمن للرجوع إليها.
   - إنشاء جدول تدقيق في Supabase (`ai_knowledge_uploads`) لتسجيل: `id`, `filename`, `sector`, `chunks_indexed`, `pages_parsed`, `storage_path`, `uploaded_by`, `created_at`.
2. **في `rag-system` (إعدادات `.env` فقط):**
   - تثبيت `psycopg2-binary` داخل `rag-system/venv`.
   - ضبط `LLM_PROVIDER=gemini` و `GEMINI_API_KEY` و `GEMINI_MODEL`.
   - ضبط `VECTOR_STORE=qdrant` (أو `chroma`) و `HISTORY_STORE=postgres` مع `HISTORY_DB_URL`.
   - ضبط `DATABASE_URL` باستخدام حساب `rag_readonly` و `DB_ALLOWED_TABLES`.
   - ضبط `API_ACCESS_KEY` و `PLAYGROUND_MODE=false` و `ENABLE_UI=false`.

---

### المرحلة الثانية: بوابة رفع الـ PDF في لوحة الأدمن (`smart-radar-core`)
1. **مسار السيرفر الآمن (`src/app/api/admin/ai-knowledge/upload/route.ts`):**
   - `POST`: يستقبل `FormData` (`file`, `sector`) -> يتحقق من `verifyAdminCaller(req)` -> يتحقق من أن الملف `%PDF-` وأصغر من `15 MB` -> يرفع نسخة أرشيفية إلى Supabase Storage (`ai-knowledge-pdfs`) -> يرسل الملف عبر `fetch` إلى `${process.env.RAG_SERVICE_URL}/api/upload-pdf/` مع Header `X-API-Key: process.env.RAG_API_ACCESS_KEY` -> يسجل النتيجة (`pages_parsed`, `chunks_indexed`, `sectors_detected`) في جدول `ai_knowledge_uploads` -> يرجع الاستجابة للأدمن.
   - `GET`: يرجع سجل الملفات المرفوعة سابقاً من `ai_knowledge_uploads` لعرضها في لوحة الأدمن.
2. **واجهة الأدمن (`src/features/admin/components/admin/panels/ai-knowledge-upload-card.tsx` — ≤ 180 سطراً):**
   - تُعرض داخل تبويب **«المستشار الذكي»** في `/admin`.
   - تحتوي على: حقل اختيار ملف PDF، اختيار النطاق/القطاع (`عام / راكب / كابتن / تلقائي`)، زر **«رفع وتحديث قاعدة المعرفة»**، وجدول مصغر يعرض آخر الملفات المرفوعة وتاريخ تحديثها وعدد المقاطع المفهرسة.

> **ملاحظة مهمة عند تحديث الـ PDF:** عند رفع نسخة محدثة من ملف البيزنس، يُنصح بتنظيف المقاطع القديمة لنفس الملف/القطاع في `rag-system` (أو إعادة فهرسة المجموعة) حتى لا يخلط الذكاء الاصطناعي بين السياسة القديمة والسياسة الجديدة.

---

### المرحلة الثالثة: ربط الدردشة الذكية للراكب والكابتن (`smart-radar-core`)
1. **مسار المحادثة الآمن (`src/app/api/ai-assistant/chat/route.ts`):**
   - يستقبل `{ query, sessionId?, mode? }` (حيث `mode` يكون `'pdf'` أو `'database'` أو `'auto'`).
   - يطبق `consumeRateLimit` لحماية الحصة.
   - يحدد الـ `sector` والـ `tenant_id` من جلسة السيرفر الموثقة (وليس من المتصفح).
   - يرسل الطلب إلى `${process.env.RAG_SERVICE_URL}/api/chat/` مع `X-API-Key`.
   - يعيد `{ answer, sources, session_id }` للواجهة.
2. **دمج الواجهة مع «المستشار الذكي» الحالي:**
   - الحفاظ على الأسئلة السريعة الجاهزة (Quick FAQ) كطبقة أولى سريعة ومجانية (0 Tokens).
   - إضافة خيار/تبويب **«اسأل المستشار الذكي (محادثة حرة)»** داخل نافذة [quick-faq-widget.tsx](file:///d:/freelance/Radar/smart-radar-core/src/features/quick-faq/components/quick-faq-widget.tsx) (مع الالتزام بسقف `250` سطراً بفصل مكون المحادثة في ملف مستقل مثل `quick-faq-ai-chat.tsx`).

---

### المرحلة الرابعة: الاختبار والتحقق قبل الإطلاق (`Verification Checklist`)
1. **اختبار الأمان:**
   - التأكد من أن استدعاء `rag-system` بدون `X-API-Key` يُرفض فوراً (`401/403`).
   - التأكد من أن حساب `rag_readonly` في Supabase يفشل عند محاولة تنفيذ أي `INSERT / UPDATE / DELETE` أو قراءة جدول غير موجود في `DB_ALLOWED_TABLES`.
   - التأكد من رفض أي ملف غير PDF حقيقي (مثل ملف نصي مغير امتداده إلى `.pdf`) في بوابة الأدمن.
2. **اختبار تدفق الأدمن:**
   - رفع ملف PDF تجريبي من لوحة `/admin` -> التأكد من ظهوره في سجل الرفوعات وفي استجابة `rag-system` (`chunks_indexed > 0`) -> سؤال المستشار الذكي عن معلومة موجودة حصراً داخل هذا الـ PDF والتأكد من استرجاع الإجابة مع المصدر.
3. **اختبار الأداء والنوعية:**
   - تشغيل `.\node_modules\.bin\tsc.cmd --noEmit` والتأكد من أن جميع الملفات الجديدة لا تتجاوز سقف `250` سطراً حسب ميثاق المشروع.
