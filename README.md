# صوت المواطن — منصة الشكاوى والخدمات
### المصلحة | Al-Maslaha

<div align="center">

![Version](https://img.shields.io/badge/version-1.0.0-blue?style=for-the-badge)
![Phase](https://img.shields.io/badge/phase-1%20%E2%80%94%20HTML%20Single%20File-orange?style=for-the-badge)
![Language](https://img.shields.io/badge/language-Arabic%20RTL-green?style=for-the-badge)
![License](https://img.shields.io/badge/license-Internal%20Use-red?style=for-the-badge)

**A desktop application for managing citizen complaints, commissioned by the Head of Al-Maslaha (مدير المصلحة).**

[Requirements Document (Arabic)](https://static.teamily.ai/sites/2677688b-40d2-46df-9def-7edf177b619d/webpages/requirements-doc/index.html) · [Phase 1 Demo](#phase-1-single-html-file) · [Roadmap](#development-phases)

</div>

## تنفيذ المرحلتين 2 و3

تم الآن ربط التطبيق بقاعدة RealmDB محلية عند تشغيله من Electron. تحفظ قاعدة البيانات في:

```text
%APPDATA%/ouled-bessam-citizen-complaints/citizen-complaints.realm
```

طبقة `DataLayer` في `phase1index.html` تستخدم Realm عبر `preload.js` وIPC عند التشغيل المكتبي، وتعود إلى `localStorage` عند فتح الملف مباشرةً في المتصفح. إذا وُجدت بيانات قديمة في `localStorage` فسيتم ترحيلها تلقائيًا عند أول تشغيل مكتبي.

### التشغيل

```bash
npm install
npm start
```

للتطوير مع أدوات المطور:

```bash
npm run dev
```

لبناء حزمة Windows أو macOS أو Linux:

```bash
npm run dist
```

ملفات Electron الأساسية هي `electron/main.js` و`electron/preload.js` و`electron/realm-store.js`. لا يتم تفعيل Node.js داخل الواجهة، وتُحصر عمليات قاعدة البيانات في قناة IPC محددة.

---

## مصدر بيانات واحد: المحلي والسحابة

`data/db.json` لم يعد نسخة معزولة. عند تشغيل `node server.js` يفتح الخادم المحلي جسر مزامنة مع قاعدة D1 السحابية كل 5 ثوانٍ:

- يسحب من السحابة كل سجل أحدث ويدمجه محليًا.
- يرفع إلى السحابة كل سجل أحدث محليًا أو غير موجود هناك.
- عند تساوي الوقت (`updatedAt`) تُعتمد نسخة السحابة كمرجع.
- كلمات المرور المشفّرة تبقى محلية ولا تُستبدل بنسخة السحابة (التي لا ترسلها أبدًا).
- مقارنة المحتوى تتجاهل `updatedAt` (وطابعًا كذلك `lastLogin` غير المعني)، فلا يُرفع سجل مطابق لمجرّد اختلاف وقت الحفظ.
- تسجيل دخول الجسر يرسل الترويسة `X-Sync-Bridge: 1`، فلا يحدّث `lastLogin` ولا يرفع `rev` عند كل إعادة تشغيل؛ أما تسجيل دخول المستخدم الحقيقي فيحدّثه كما هو.

تظهر الحالة للمستخدم في شارة أسفل الصفحات: «☁️ متزامن مع السحابة» مع وقت آخر مزامنة عند المرور عليها، و«⚠️ غير متصل — حفظ محلي» عند انقطاع الاتصال. ويعرض `GET /api/health` حالة الجسر في الحقل `cloud`.

| متغير البيئة | الافتراضي | الوظيفة |
| --- | --- | --- |
| `CLOUD_SYNC` | `1` | `0` يعطّل الجسر ويُبقي العمل محليًا بالكامل |
| `CLOUD_BASE` | `https://site-skeo79.freebuff.site` | عنوان المنصة السحابية |
| `SAWT_USER` / `SAWT_PASS` | `admin` / `123456` | حساب الخادم الذي يسجّل الدخول للمزامنة |
| `CLOUD_INTERVAL` | `5000` | دور المزامنة بالمللي ثانية (أدنى قيمة 2000) |

مثال تعطيل الجسر: `CLOUD_SYNC=0 node server.js`

### ملف `.env` المحلي

يقرأ `server.js` المتغيرات تلقائيًا من ملف `.env` بجواره: `HOST` و`PORT` و`NODE_ENV` و`CLOUD_SYNC` و`CLOUD_BASE` و`SAWT_USER` و`SAWT_PASS` و`CLOUD_INTERVAL` و`CLOUD_MAX_INTERVAL` و`MAX_COMPLAINTS_PER_YEAR`.
الصيغة: سطر لكل متغير `KEY=value`، مع دعم `export` والاقتباس `"..."` أو `'...'` والتعليقات `#`.
المتغيرات المضبوطة في البيئة لها الأولوية، فلا يكتب فوقها الملف.
الملف `.env` مستبعد من Git عبر `.env*` في `.gitignore`، فلا يُرفع مع الكود. اجعله محليًا فقط.

> الوضع المحلي مخصص لشبكة المصلحة الداخلية (بلا مصادقة، كما كان). للوصول من الإنترنت استخدم رابط السحابة حيث تسجيل الدخول وتصفية البيانات على الخادم.

## أسماء الأحياء: القائمة الافتراضية والتعديل والمزامنة

أسماء الأحياء قابلة للتعديل من لوحة مدير النظام، ولها قائمة افتراضية واحدة على الخادم وقائمة احتياط واحدة في الواجهة.

### أين توجد القائمة

| الموضع | الدور |
| --- | --- |
| `workers/api.js` → `DISTRICTS` | **المرجع الرسمي على الخادم** (30 اسمًا). وبجانبه `MAX_DISTRICTS = 40` و`MAX_DISTRICT_NAME = 40` ودوال `cleanDistricts()` و`planDistrictChanges()` و`districtRenameFor()`. تُصدَّر هذه الدوال/القائمة في أسفل الملف ليستوردها الخادم المحلي. |
| `assets/js/districts.js` → `window.SAWT_DISTRICTS` | **الاحتياط الوحيد في الواجهة**، يُحمَّل قبل `portal-core.js` في `citizen.html` وقبل السكربت المضمّن في `index.html`. لا يُستعمل إلا إذا تعذّر الوصول إلى `/api/districts`. |
| جدول `meta` في D1، المفتاح `districts` | القائمة المحفوظة بعد أول تعديل (JSON array). ما دام الصف غير موجود تُعاد القائمة الافتراضية من الكود. |
| `data/db.json` → `districts` | نسخة الخادم المحلي، تُملأ من الافتراضية عند أول تشغيل ثم تُزامن مع D1. |

`server.js` لا يكرّر القائمة ولا التحقق: يستوردها من `workers/api.js` عبر `require` (‏Node ≥ 22.12). ملف `workers/package.json` يحمل `"type": "module"` لهذا الغرض فقط؛ وحدة `workers/api.js` هي نفسها التي تُنسخ إلى `site/worker.js` عند البناء.

### المسارات

**`GET /api/districts`** — عام بلا جلسة:

```json
{ "ok": true, "districts": ["حي 8 ماي", "حي أول نوفمبر", "..."] }
```

يعيد القائمة المحفوظة بعد التحقق منها، أو القائمة الافتراضية إن لم يوجد صف أو كان تالفًا.

**`POST /api/districts`** — لمدير النظام وحده (`role === 'admin'`)، من نفس الأصل فقط:

```json
{ "changes": [{ "from": "حي الرمال", "to": "حي الرمال الجديدة" }] }
```

- الحفظ **ذرّي في كتابة واحدة**: تُطبَّق كل التغييرات أو لا شيء.
- لا يضيف/يحذف أحياء: عدد الأسماء ثابت (التعديل إعادة تسمية فقط).
- يرفض: 401 بلا جلسة، 403 لدور غير مدير أو مصدر أجنبي، 415 لنوع محتوى غير JSON، 400 لصيغة غير صحيحة أو اسم فارغ/مكرر/أطول من 40 حرفًا أو `from` غير موجود.
- عند النجاح: يحفظ القائمة في `meta.districts`، ينقل حجز الحي `district:<الاسم القديم>` إلى الاسم الجديد (حتى لا يتحرّر الحي ويُسمح برئيس حي ثانٍ)، ويحدّث `address` في بطاقات المواطنين، ويحدّث مراجع الحي في الطلبات القديمة: بداية `location` بالصيغة «اسم الحي — تفصيل» ولقطة `citizenData.address`. **لا يمسّ** `description` ولا الملاحظات ولا `updatedAt` حفاظًا على السجل التاريخي، ولا يغيّر طلبًا لا يطابق الاسم تمامًا (مثل «حي الرمال 2»).
- يُسجّل في سجل التدقيق قيدًا لكل حي (`action: 'district_renamed'`) يحمل `oldValue` و`newValue` و`affectedCitizens` و`affectedComplaints` واسم المنفّذ، ويظهر في بطاقة «سجل التدقيق» بلوحة مدير النظام.
- الاستجابة: `{ ok, changed, rev, districts, updatedCitizens, updatedComplaints }`.

واجهة الاستعمال: الإعدادات ← بطاقة «🏘️ أسماء الأحياء» في `index.html` (30 حقلًا وزر حفظ واحد يرسل كل التغييرات في طلب واحد). قراءة القائمة في بوابة رئيس الحي والطلبات تتم عبر `P.loadDistricts()` في `assets/js/portal-core.js`، التي تستبدل `P.DISTRICTS` في مكانه فتبقى المراجع صالحة.

### التزامن بين الخادم المحلي و D1

قائمة الأحياء ليست ضمن السجلات المزامَنة في `/api/state` و`/api/push`، لذا يزامنها `server.js` في كل دورة (5 ثوانٍ افتراضيًا) عبر `GET /api/districts`، مع حفظ آخر قائمة سحابية معروفة في `cloud.districts`:

| الحالة | التصرف |
| --- | --- |
| السحابة تغيّرت والمحلي لم يتغيّر | تُعتمد قائمة السحابة محليًا (ويُحدَّث `rev` ويُحفظ `data/db.json`). |
| المحلي تغيّر والسحابة لم تتغيّر | يُرفع الفرق إلى السحابة عبر `POST /api/districts` (بجلسة `SAWT_USER`). |
| تغيّر الطرفان | تُعتمد نسخة السحابة ويُسجَّل تحذير. |
| السحابة نسخة أقدم بلا المسار (404) | يبقى التعديل محليًا، ويُسجَّل تحذير مرة واحدة، ولا تُفشل بقية المزامنة. |

بعد أي حفظ محلي تُستدعى دورة مزامنة فورًا. أما نصوص الطلبات والمواطنين المرتبطة بالاسم فتصل عبر مزامنة السجلات العادية لأن الـWorker يحدّثها في نفس عملية إعادة التسمية.

### ملاحظات لمن يعدّل لاحقًا

- لإضافة/حذف حي: عدّل `DISTRICTS` في `workers/api.js` **و**`window.SAWT_DISTRICTS` في `assets/js/districts.js` (وزِد `MAX_DISTRICTS` عند الحاجة)، ثم أعد البناء والنشر. إن كان الصف `meta.districts` موجودًا في D1 فسيبقى هو المرجع، لذا يجب تعديل الأسماء من لوحة الإدارة أو حذف الصف يدويًا.
- لإعادة التسمية استخدم لوحة الإدارة لا الكود؛ الكود لا يعرف الأسماء المحفوظة مسبقًا.
- تغيير القائمة لا يرفع `rev` (فهي ليست سجلًا)، لذا لا تنتظر تحديثًا تلقائيًا في صفحة مفتوحة: تُقرأ عند تحميل الصفحة أو عبر جسر المزامنة.
- لفحص سريع: `curl https://<النطاق>/api/districts`. وللتعديل من الطرفية يلزم كوكي جلسة مدير وترويسة `Origin` مطابقة للنطاق.

## الحصة السنوية للطلبات ورفض الإدراج عند الامتلاء

حصة الطلبات **سنوية وتتجدد تلقائيًا**، وتُحتسب طلبات السنة الحالية فقط:

| الموضع | القيمة |
| --- | --- |
| `workers/api.js` → `MAX_COMPLAINTS_PER_YEAR` | **15000 طلب في السنة** (40 حيًا × 365 يومًا كأقصى استخدام)، ويقرأ الـWorker تجاوزًا اختياريًا من متغيّر البيئة `MAX_COMPLAINTS_PER_YEAR` |
| `server.js` → `MAX_COMPLAINTS_PER_YEAR` | يستورد القيمة نفسها من `workers/api.js`، ويقبل تجاوزًا من متغيّر البيئة `MAX_COMPLAINTS_PER_YEAR` |
| السنة المرجعية | سنة `createdAt` بتوقيت UTC (ونفس التوقيت المستعمل في قاعدة «طلب واحد يوميًا»). السجلات القديمة بلا `createdAt` تُحتسب بسنة `updatedAt` |

السلوك عند بلوغ حصة السنة (لا يُحفظ أي طلب جديد، ولا يُحذف أي طلب قديم):

1. يردّ `/api/push` بالرمز `507` والجسم `{ ok: false, code: 'COMPLAINT_CAP', scope: 'year', year, error, limit, used, remaining, complaintId }`، فلا يُنشأ رقم مرجعي ولا سجل.
2. يُسجَّل للمواطن إشعار دائم في `notifications` بمعرّف ثابت (`n-cap-<year>-<complaintId>-<userId>`) فلا يتكرر عند إعادة المحاولة، ويظهر في صفحة «الإشعارات» في بوابة رئيس الحي.
3. تتعامل `assets/js/cloud-sync.js` مع الرمز: تُظهر سبب الرفض في نافذة «⛔ رُفض تقديم الطلب»، وتزيل الطلب من الجهاز وصندوق الصادر.
4. تُعرض الحصة في لوحة مدير النظام: «💾 مساحة التخزين» ← «حصة طلبات سنة YYYY» مع **المتبقي** والمستعمل والنسبة.

**التجديد:** مع بداية كل سنة (UTC) يبدأ العدّ من صفر تلقائيًا، فلا حاجة لأي إجراء يدوي، وطلبات السنوات السابقة تبقى محفوظة وقابلة للعرض والمعالجة لكنها لا تُحتسب من حصة السنة الجديدة. الطلبات المؤرشفة من **السنة الحالية** تبقى محتسبة؛ حذف طلب من السنة الحالية يحرّر مقعدًا، وحذف طلب من سنة سابقة لا يغيّر حصة السنة الحالية. أرقام D1 وR2 تبقى مراقبة على حدة مع تنبيه تلقائي لمدير المصلحة عند 80%.

### قاعدة «طلب واحد يوميًا» ورفض الطلب الثاني

- تُطبَّق على حساب رئيس الحي، واليوم بتوقيت UTC (نفس توقيت سنة الحصة).
- الطلب الجديد الثاني في اليوم نفسه لم يُعد يُسقط بصمت: يردّ `/api/push` بالرمز `507` والجسم `{ ok: false, code: 'DAILY_LIMIT', scope: 'day', date, error, limit: 1, complaintId, rev }`، ولا يُحفظ أي سجل ولا رقم مرجعي.
- يُسجَّل إشعار دائم للمواطن بمعرّف ثابت `n-daily-<YYYYMMDD>-<complaintId>-<userId>`، فلا يتكرر عند إعادة المحاولة، ويظهر في صفحة «الإشعارات».
- تتعامل `assets/js/cloud-sync.js` مع `DAILY_LIMIT` مثل `COMPLAINT_CAP`: تعرض رسالة الرفض في نافذة «⛔ رُفض تقديم الطلب»، وتزيل الطلب من الجهاز وصندوق الصادر.
- الرفض يخصّ الدفعة كلها كما في سقف الحصة: إن حملت الدفعة طلبين جديدين، لا يُحفظ أي منهما؛ يُزال المرفوض من الجهاز ويُعاد إرسال الأول وحده فيُقبل. الخادم المحلي يطبّق القاعدة نفسها على السجلات التي ينشئها حساب مواطن.
- **الحماية من التزامن:** الفحص وحده لا يكفي، لأن طلبين قد يقرآن قبل أن يُحفظ أي منهما. لذلك يُدرَج حجز فريد في `records` تحت `collection='daily_claims'` (المعرّف `daily-<YYYYMMDD>-<الحي أو الحساب>`) بـ`INSERT OR IGNORE` قبل الكتابة؛ طلب واحد فقط يفوز بالحجز، والخاسر يأخذ `DAILY_LIMIT` نفسه. الحجز المرتبط بطلب حُذف يُحرَّر تلقائيًا، ويُحرَّر أيضًا إن فشلت كتابة الطلب. الخادم المحلي يحفظ الحجوزات في `dailyClaims` داخل `data/db.json` بنفس القاعدة وبنفس المفتاح.
- **تقليم الحجوزات:** الحجز لا قيمة له بعد انتهاء يومه، لذا يُحذف كل حجز ليس ليوم الحجز الحالي (UTC) عند كل حجز جديد — في D1 يُحذف من `daily_claims` بمقارنة معرّف الحجز `daily-<YYYYMMDD>-…` دون تحليل بيانات JSON، وفي الخادم المحلي من `dailyClaims` بمقارنة بادئة المفتاح — فلا تتراكم الحجوزات، وتبقى حجوزات اليوم (بما فيها حجز المواطن أثناء محاولته) كما هي. التقليم لا يحتاج مهمة مجدولة.

## إشعارات الهاتف (Web Push)

تصل الإشعارات إلى هاتف رئيس الحي أو الموظف **بعد إغلاق التطبيق**، فلا يحتاج فتحه ليتفقّد الطلبات — وهذا يقلّل الاستطلاع الدوري.

### كيف تعمل

| الخطوة | الموضع |
| --- | --- |
| توليد مفاتيح VAPID مرة واحدة | `node scripts/make-vapid.js mairie@ouled-bessam.dz` ← يكتب `vapid-keys.json` (مستثنى من git) |
| حفظ المفاتيح سرًّا | Sites → Secrets باسم `VAPID_KEYS` (أو `sites_set_secret`)، ثم إعادة النشر |
| الاشتراك | `assets/js/push-client.js`: زر «📱 إشعارات الهاتف» في صفحة الإشعارات بالبوابتين |
| الإرسال | الـWorker عند إنشاء إشعار جديد بمسار `/api/push` (عبر `ctx.waitUntil` بعد الرد) |
| العرض | `sw.js` (`push` + `notificationclick`) — الضغط يفتح البوابة نفسها |

### المسارات

| المسار | الصلاحية | الوظيفة |
| --- | --- | --- |
| `GET /api/push/key` | عام | `{ ok, enabled, publicKey }` — المفتاح العام لـVAPID؛ `enabled:false` يعني الخادم بلا سرّ فتخفي الواجهة الزر |
| `POST /api/push/subscribe` | جلسة + نفس الأصل | يحفظ اشتراك الجهاز (endpoint + p256dh + auth) في مجموعة `push_subs`؛ حد **5 أجهزة** لكل حساب (الأقدم يُحذف) |
| `POST /api/push/unsubscribe` | جلسة + نفس الأصل | يحذف اشتراك الحساب (جهاز واحد إن حُدّد `endpoint`) |

### تفاصيل التنفيذ

- التشفير **aes128gcm** (RFC 8291) والتوقيع **ES256** (RFC 8292) بالويب كريبتو داخل `workers/api.js`، بلا أي حزمة خارجية ولا تعديل على البناء (يبقى الـWorker ملفًا واحدًا).
- الاشتراكات في مجموعة `push_subs` **خارج `COLLECTIONS`**، فلا تُرسل في `/api/state` ولا تدخل النسخة الاحتياطية ولا إحصاء `/api/health`.
- اشتراك انتهى (404/410 من خدمة الدفع) يُحذف تلقائيًا عند أول إرسال فاشل، فلا تتراكم اشتراكات ميتة.
- `TTL` يوم واحد: هاتف مغلق لا يجعل الإشعارات القديمة تتراكم.
- لا يُطلب الإذن إلا بضغط المستخدم على «تفعيل»، ويُعاد الاشتراك تلقائيًا إن كان الإذن ممنوحًا سابقًا (بلا نافذة).
- الإشعار الذي يولّده المستخدم لنفسه لا يُرسل إليه (`.add()` في `buildNotifications` يتخطى صاحب الجلسة).

### الاختبار

```bash
node scripts/test-webpush.js      # يفكّ التشفير كما يفعل المتصفح ويتحقّق من توقيع VAPID
curl -s https://<النطاق>/api/push/key
```

> إشعارات الويب تحتاج HTTPS (أو `localhost`) وتعمل على التطبيق المثبّت؛ على iOS تبدأ من 16.4 بعد «إضافة إلى الشاشة الرئيسية».

## تنبيهات تلغرام

رسالة فورية إلى محادثة المصلحة على تلغرام عند كل حدث مهم، فيصل الخبر إلى مدير المصلحة ورؤساء المصالح دون فتح التطبيق، ويُشكّل سجلًا جماعيًا للمتابعة.

### الإعداد (مرة واحدة)

| الخطوة | التفصيل |
| --- | --- |
| 1. البوت | `@BotFather` ← `/newbot` ← اسم ومعرّف ← يُعطيك التوكن |
| 2. المحادثة | افتح البوت واضغط **Start** (أو أضفه إلى مجموعة وأرسل رسالة فيها) |
| 3. معرّف المحادثة | `curl -s "https://api.telegram.org/bot<TOKEN>/getUpdates"` ← قيمة `chat.id` في `message.chat` |
| 4. السرّان | Sites → Secrets: `TELEGRAM_BOT_TOKEN` و`TELEGRAM_CHAT_ID`، ثم إعادة النشر |

### ما يُرسل

طلب جديد (النوع والموقع وأول الوصف) · قبول الطلب والمصلحة المعنية · إعادة الطلب إلى مصلحته بسبب · إنجاز المصلحة بانتظار مصادقة مدير المصلحة · رفض الطلب وسببه · اعتماد الحل · ملاحظة جديدة على الطلب مع دور كاتبها.

### تفاصيل التنفيذ

- `deliverTelegram` في `workers/api.js` يُستدعى بـ`ctx.waitUntil` بعد الرد، مثل الإشعارات الفورية، فلا يبطئ حفظ الطلب.
- رسالة واحدة لكل دفعة كتابة، بحد **12 حدثًا** و**3500 حرفًا** (حد تلغرام 4096) مع سطر «… وN تحديثًا آخر» لما زاد.
- نص عادي (بلا `parse_mode`) فلا تتعطل الرسالة بسبب رموز في وصف المواطن.
- بلا مكتبات: نداء `fetch` واحد إلى `sendMessage` بمهلة 8 ثوانٍ، وأي فشل يُسجَّل ولا يُفشل حفظ الطلب.
- إن غاب أحد السرّين يبقى التنبيه معطّلًا بهدوء، ولا يظهر أي خطأ للمستخدم.

### الاختبار

```bash
node scripts/test-telegram.js        # صياغة الرسائل وحدودها بلا شبكة
TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=... node scripts/test-telegram.js --send
```

## الدخول بحساب Google والتسجيل الموحّد (بوابة المواطن)

بوابة المواطن فيها **مسار تسجيل واحد** (استمارة «حساب جديد») و**دخول واحد بضغطة**
بحساب Gmail للحسابات المسجّلة. دخول الموظفين والإدارة بكلمة المرور كما هو.

### قاعدة أساسية: الاسم يكتبه المواطن لا Google

المواطن يملأ بنفسه: الاسم الكامل، اسم المستخدم، الهاتف، الحي، كلمة المرور، والصورة (اختياري).
زر Google داخل الاستمارة وظيفته الوحيدة **إثبات أن البريد ملك صاحبه**، ولا يملأ غير البريد.
لذلك لا يُستعمل `name` من رمز Google في التسجيل إطلاقًا.

### كيف تعمل

1. `GET /api/auth/providers` → هل `GOOGLE_CLIENT_ID` مضبوط؟ إن لا، يبقى الدخول باسم المستخدم فقط.
2. تبويب «تسجيل الدخول»: زر Google **للدخول فقط**. إن لم يكن للحساب وجود يُرجع الخادم
   `404 NOT_REGISTERED` وتُفتح استمارة التسجيل. ولا يُنشأ أي حساب من هذه النافذة.
3. تبويب «حساب جديد»: الاستمارة كاملة + زر Google اختياري يتحقّق من البريد، يملأه للقراءة
   فقط، ويترك الاسم كما كتبه المواطن.
4. عند الإرسال: `POST /api/register` ومعه `credential` (إن وُجد). الخادم يتحقّق من الرمز
   ويرفض إن كان بريد الرمز لا يطابق البريد المكتوب، ثم يُنشئ **طلبًا معلّقًا**: لا جلسة،
   ولا حجز حي، ولا دخول قبل الاعتماد.
5. مدير النظام يعتمد الطلب من صفحة «طلبات رؤساء الأحياء»: لحظة الاعتماد يُحجز الحي ذرّيًا
   ويُفعّل الحساب. الرفض يبقي السجل للأثر ولا يمسّ الحي.

### منع التكرار (خادم + واجهة)

| ما يُمنع تكراره | طريقة المقارنة | الرد |
|---|---|---|
| اسم المستخدم | حروف لاتينية صغيرة | 409 |
| رقم الهاتف | `normalizePhone` (+213 / 00213) | 409 |
| البريد الإلكتروني (حساب Google) | مقارنة غير حسّاسة لحالة الأحرف | 409 |
| الاسم الكامل | `normalizeName`: بلا تشكيل/تطويل، همزات موحّدة، مسافات مضغوطة | 409 |
| حساب Google نفسه | `sub` المستقر من الرمز | 409 |

قاعدة «حي واحد لكل رئيس حي» تُحرس عند الاعتماد، لا عند التسجيل.

### اعتماد مدير النظام لرئيس الحي

التسجيل لا يُنشئ رئيس حي، بل طلبًا: `user.status` و`citizen.status` = `pending`، و`isActive:false`،
بلا جلسة وبلا `Set-Cookie`، وبلا حجز `district:<name>`. عدد من الأشخاص قد يتقدّمون للحي نفسه،
والمدير يختار واحدًا.

| المسار | من ينفّذه | الأثر |
|---|---|---|
| `POST /api/admin/mayor-applications/approve` | مدير النظام | يحجز `district:<name>` ذرّيًا، يُفعّل الحساب والبطاقة، ويشعر رئيس الحي |
| `POST /api/admin/mayor-applications/reject` | مدير النظام | `status:'rejected'` + إشعار يحمل السبب، وسجل التدقيق هو مرجع السبب، بلا مساس بالحي ولا بحجزه |

- كلاهما يشترط جلسة `admin` و`sameOrigin` و`Content-Type: application/json`؛ غيره 403.
- الاعتماد لحي صار له رئيس حي: 409. اعتماد حساب غير معلّق: 400. طلب مجهول: 404.
- الدخول بحساب معلّق: `403 PENDING_APPROVAL`، وبمرفوض: `403 REJECTED` (رمز مميّز عن التعطيل الإداري)،
  ومعه حقل `reason` يحمل سبب الرفض من قيد التدقيق فيراه صاحب الطلب في شاشة الدخول
  (`cloud-sync.login` يمرّره، وصفحتا الدخول تضيفانه إلى الرسالة).
- الإشعار عند التسجيل يذهب إلى مدير النظام وحده، وعند القرار يُشعر صاحب الطلب: رسالة اعتماد،
  أو رسالة رفض تحمل السبب.
- في لوحة المدير صفحة مستقلة «طلبات رؤساء الأحياء»، وجدول المستخدمين يعرض الحالتين
  «بانتظار الموافقة» و«مرفوض»، والحساب المعلّق لا يُفعّل بزر التعطيل (الاعتماد مساره الوحيد).
- الطلب المرفوض **قابل لإعادة التقديم** بعد تصحيح البيانات: إذا طابق التسجيل الجديد هاتف
  حساب مرفوض أو بريده أو اسم المستخدم، يُحدَّث سجلاه (المستخدم والبطاقة) بالبيانات الجديدة
  ويعودان `pending` بلا سطر ثالث. المعرّفان و`createdAt` يبقيان، و`updatedAt` يتقدّم،
  وقيود التدقيق السابقة — وسبب الرفض — لا تُمسّ. لا يُطابق بالاسم وحده (حتى لا يقرأ أحد سبب
  رفض غيره)، فمن غيّر هواتفه وبريده كليهما يُرشد إلى إعادة التقديم برقمه أو بريده المسجّل.
  الهاتف والبريد والاسم يبقون محجوزين على غير صاحبهما ما دام الطلب معلّقًا.
- بطاقة الطلب المعلّق تعرض «↺ أُعيد التقديم بعد رفض» مع سبب الرفض السابق، فيقرّر المدير وهو يرى
  الأثر، وبطاقة «⛔ طلبات مرفوضة» تعود لتُظهره إن رُفض ثانية.
- في الصفحة نفسها بطاقة «⛔ طلبات مرفوضة» تعرض كل حساب `status:'rejected'` مع سبب رفضه
  ومن قرّر ومتى، مقروءة من قيد التدقيق `mayor_application_rejected` — فيبقى الأثر بعد اختفاء
  البطاقة من قائمة الانتظار، ومعها زر «📄 الملف».

### ربط بريد حساب قديم بحساب Google لاحقًا

من سجّل بكلمة مرور ولم يوثّق بريده، يجد داخل البوابة شريطًا اختياريًا
«ربط بريدك بحساب Google» (يظهر إذا كان `GOOGLE_CLIENT_ID` مضبوطًا، ويختفي بعد الربط أو بزر «لاحقًا»).

1. الزر يفتح نافذة Google ويُرجع `credential` (ID token) في الذاكرة فقط.
2. `POST /api/account/link-google` بجلسة المواطن: يتحقّق من التوقيع و`aud` و`iss` و`exp`
   و`iat` و`email_verified` عبر `verifyGoogleCredential` نفسه.
3. شروط الربط: بريد الرمز **هو نفسه بريد الحساب** (غير حسّاس لحالة الأحرف)، و`sub` غير مرتبط
   بحساب آخر، والحساب غير مرتبط سلفًا بـ`sub` مختلف — وإلا 400/409.
4. عند النجاح: يُضبط في `users` و`citizens`: `authProvider:'google'`, `emailVerified:true`, `googleSub`،
   ويُكتب في `audit` سجل `citizen_link_google`، وتُصدر جلسة جديدة.

**الاسم لا يُمسّ:** الربط لا يقرأ `name` من Google ولا يكتبه في أي حقل؛ الاسم يبقى ما كتبه المواطن.
وحساب الموظّف لا يستعمل هذا المسار (403)، والربط بلا جلسة 401.

**تهيئة واحدة لـ Google Identity Services:** الأزرار الثلاثة (الدخول، إثبات البريد في التسجيل، الربط)
تتشارك استدعاء `initialize` واحدًا و`callback` واحدًا يوزّع العمل حسب الحالة (جلسة؟ تسجيل؟ دخول؟)،
لأن استدعاء `initialize` ثانيًا يستبدل `callback` الأول فيصير زرٌّ بعمل زرّ آخر.
ويُعاد رسم زر لا يزيد عن مرة، وعند ظهور حاويته لا وهو مخفي.

### الإعداد (مرة واحدة)

```text
1. console.cloud.google.com → APIs & Services → Credentials → Create credentials
   → OAuth client ID → Web application
2. Authorized JavaScript origins:  https://site-skeo79.freebuff.site
                                  https://site-skeo79-preview.freebuff.site
                                  http://localhost:8787   (للتجربة المحلية)
3. انسخ Client ID (ينتهي بـ .apps.googleusercontent.com) وضعه في:
   Sites → Secrets → الاسم: GOOGLE_CLIENT_ID
4. أعد النشر (Deploy) حتى يصل المتغيّر إلى الـWorker.
```

الـClient ID ليس سرًّا (يظهر في الصفحة)، لكنه يُضبط في Secrets حتى لا يُثبَّت في الكود.
**لا يُستعمل أي client secret** — التدفّق يعتمد على توقيع Google والتحقّق منه من جهة الخادم.

### أمان بيانات المواطنين

- كل رمز يتحقّق من التوقيع (RS256) و`aud === GOOGLE_CLIENT_ID` و`iss` و`exp`
  و`email_verified` **وعمر الرمز** (`iat` لا يتجاوز 10 دقائق) لتضييق إعادة الاستعمال.
- رمز Google يبقى في ذاكرة الصفحة فقط ويُمسح بعد التسجيل؛ لا `localStorage` ولا كوكي.
- البريد المسجّل بكلمة مرور ولم يُوثَّق بحساب Google لا يُفتح بزر Google (منع الاستيلاء على الحساب).
- كلمة المرور تُحفظ **PBKDF2-SHA256** (60 ألف تكرار، ملح عشوائي لكل حساب)، وأي تجزئة
  قديمة تُرقّى تلقائيًا عند أول دخول ناجح بلا تغيير كلمة المرور.
- الجلسة: `HttpOnly; Secure; SameSite=Lax`. الـ`passwordHash` و`googleSub` لا يخرجان في أي رد.
- مستخدمون من Google في بوابة المواطن فقط؛ حساب موظّف بذلك البريد يُرفض بـ403.
- `POST /api/auth/google`: **8 محاولات فاشلة / 15 دقيقة لكل IP** ثم 429.
- `POST /api/register`: **5 حسابات / ساعة لكل IP** ثم 429 (يحدّ أيضًا من استكشاف الحسابات).
- هذه الحدود في ذاكرة العامل الواحد (طبقة أولى)؛ للحماية القصوى يُضاف Rate Limiting
  على مستوى Cloudflare (WAF) لأنه يعمل قبل وصول الطلب إلى الـWorker.
- ملاحظة خصوصية: رسائل منع التكرار تكشف أن بريدًا/هاتفًا/اسمًا مسجّل مسبقًا — هذا ثمن
  مانع التكرار المطلوب؛ للتخفيف تبقى الرسائل بلا أي بيانات عن صاحب الحساب الأصلي.

### سجل التدقيق

كل دخول بحساب Google يُحفظ في مجموعة `audit`:
`{ action: 'citizen_login_google', userId, userName, provider, email, timestamp }`،
وكذلك كل ربط بريد بـ`action: 'citizen_link_google'`، وكل قرار على طلب رئيس حي:

| القيد | الحقول |
|---|---|
| `mayor_application_approved` | `userId`/`userName` للمدير، `district`، `applicantId`، `applicantName`، `timestamp` |
| `mayor_application_rejected` | نفسها + `reason` (سبب الرفض أو `null`) |

القيد يُكتب في **الدفعة نفسها** مع تحديث الحساب والبطاقة، فلا يقع قرار بلا أثر. المجموعة تُصدَّر مع `GET /api/export` وتدخل في اللقطات الأسبوعية في R2.

سبب الرفض يُقرأ عند الدخول باستعلام مباشر على قيد صاحب الحساب (`json_extract` على `records` ثم `ORDER BY timestamp DESC LIMIT 1`)، لا بتحميل مجموعة `audit` كاملة: المجموعة تكبر مع كل دخول Google، والقرار يحتاج قيدًا واحدًا. يخدم الاستعلام فهرس `idx_audit_applicant` (فهرس تعبيري جزئي على `json_extract(data, '$.applicantId')` لقيد الرفض وحده) الذي يُنشأ مع المخطط.

### الاختبار

```bash
node scripts/test-google-auth.js       # 21 فحصًا: توقيع صالح/مُتلاعب، aud، iss، exp، iat، email_verified، sub، alg=none…
node scripts/test-password-hash.js     # 15 فحصًا: PBKDF2 وملح لكل حساب، توافق التجزئة القديمة وترقيتها، توحيد الأسماء
node scripts/test-account-link-google.js # 19 فحصًا: مسار /api/account/link-google على D1 وهمية
node scripts/test-register-district-claim.js # 32 فحصًا: الطلب المعلّق، الاعتماد والرفض، إعادة تقديم المرفوض، حجز الحي ورقم النسخة، قيد التدقيق، إشعار ورسالة الرفض
node scripts/test-register-ip-limit.js # 7 فحوص: 5 حسابات لكل IP ونافذة الساعة
```

ولا يحتاج أي منها إلى D1 حقيقية ولا إلى شبكة: يُحقن مفتاح اختبار مكان مفاتيح Google، وتُستورد دوال الخادم مباشرة.
وتشغيلها كلها بأمر واحد: `npm run test:api` (بالترتيب، ويتوقف عند أول فشل).
`test-account-link-google.js` يمرّر الطلبات عبر `fetch` الـWorker نفسه بقاعدة D1 وهمية في الذاكرة،
ويغطّي: 401 بلا جلسة، 400 لبريد مختلف، رفض الدخول بزر Google قبل الربط، نجاح الربط مع بقاء
الاسم، 409 لإعادة الربط بـ`sub` آخر ولحساب Google مرتبط بحساب آخر، ثم نجاح الدخول بزر Google
بعد الربط بنفس الحساب واسمه. الدالة الوهمية تنفّذ العبارات التي يستعملها المسار فقط، وأي
عبارة SQL أخرى ترمي خطأً فلا يمرّ سلوك غير محاكى بصمت. والقاعدة الوهمية نفسها مشتركة في
`scripts/fake-d1.js`: `test-register-district-claim.js` يزرع مديرًا ورئيس حي فعّالًا، ويتأكد أن
التسجيل يُنشئ طلبًا معلّقًا بلا كوكي ولا حجز حي، وأن الدخول قبله 403 `PENDING_APPROVAL`، وأن
الاعتماد محصور بالمدير ويحجز `district:<الحي>` ذرّيًا ويُفعّل الدخول، وأن طلبًا ثانيًا للحي نفسه
يُقبل معلّقًا ويُرفض اعتماده بـ409، وأن الرفض يحفظ السبب ولا يمسّ الحجز، وأن الطلب المرفوض
يُعاد تقديمه على السجل نفسه ببيانات مصحّحة فيعود معلّقًا وقيد الرفض الأول باقٍ، وأن رفضًا ثانيًا
يُضيف قيدًا ويُعرض سببه الأحدث، وأن `failNextWrite` عند حفظ الطلب يُبلَّغ بـ500 بلا أثر.

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Tech Stack](#2-tech-stack)
3. [Project Structure](#3-project-structure)
4. [Getting Started](#4-getting-started)
5. [Development Guide](#5-development-guide)
6. [Data Layer](#6-data-layer)
7. [Phase 1 — Single HTML File](#7-phase-1--single-html-file)
8. [Phase 2 — RealmDB Integration](#8-phase-2--realmdb-integration)
9. [Phase 3 — Electron Packaging](#9-phase-3--electron-packaging)
10. [Design Guidelines](#10-design-guidelines)
11. [Deployment](#11-deployment)
12. [Contributing](#12-contributing)
13. [License](#13-license)

---

## 1. Project Overview

| Field | Value |
|---|---|
| **App Name (Arabic)** | تطبيق إدارة شكاوى المواطنين |
| **App Name (English)** | Citizen Complaints Management Application |
| **Owning Entity** | إدارة (Administrator) |
| **Executive Sponsor** |  إدارة  (Administrator) |
| **App Type** | Desktop Application (cross-platform) |
| **Primary Language** | Arabic (RTL — Right-to-Left) |
| **Target OS** | Windows 10+, macOS 12+, Ubuntu 20.04+ |
| **SRS Version** | v1.0.0 — August 2026 |
| **Status** | Phase 1 — Active Development |

### Purpose

This application digitizes and streamlines the citizen complaint lifecycle at Al-Maslaha. It replaces paper-based workflows with a structured, role-based desktop system that allows reception staff to register complaints, technical officers to process them, and the Head of Al-Maslaha to monitor performance through real-time dashboards and reports.

### Strategic Goals

- **Improve public service quality** — reduce complaint response time
- **Transparency & accountability** — full audit trail for every complaint
- **Operational efficiency** — eliminate paper forms, automate archiving
- **Data-driven governance** — statistical reports for the Head's office

### User Roles

| Role (Arabic) | Role (English) | Key Permissions |
|---|---|---|
| مدير المصلحة | Service Head | Read-all, reports, user management, system settings |
| موظف الاستقبال | Reception Officer | Register complaints, search, basic updates |
| المسؤول التقني | Technical Officer | Process assigned complaints, update status, add comments |
| مدير النظام | System Administrator | Full system access, DB management, backups |

---

## 2. Tech Stack

### Phase 1 (Current)

| Layer | Technology | Notes |
|---|---|---|
| **UI** | HTML5 + CSS3 | Single file, embedded styles |
| **Logic** | JavaScript ES6+ | Embedded `<script>` block |
| **Data** | `localStorage` API | Browser/Electron storage, JSON serialization |
| **Icons** | Unicode Emoji + CSS | Apple SF Symbols-inspired, ≥48×48px |
| **Fonts** | Google Fonts — Cairo / Tajawal | Arabic-optimized, loaded via CDN or embedded |
| **Charts** | Vanilla JS Canvas API | No external chart library dependency |
| **Runtime** | Any modern browser or Electron shell | Chrome 90+, Firefox 88+, Edge 90+ |

### Phase 2 (Planned)

| Layer | Technology | Notes |
|---|---|---|
| **Database** | [Realm JavaScript SDK](https://www.mongodb.com/docs/realm/sdk/node/) | Local-first, offline-capable |
| **ORM** | Realm Schema definitions | Typed models replacing localStorage |
| **Sync** | Realm Device Sync (optional) | Cloud sync if multi-device needed |

### Phase 3 (Planned)

| Layer | Technology | Notes |
|---|---|---|
| **Desktop Shell** | [Electron](https://www.electronjs.org/) v28+ | Chromium + Node.js runtime |
| **Packaging** | `electron-builder` | Generates `.exe`, `.dmg`, `.AppImage` |
| **Auto-update** | `electron-updater` | OTA updates from a file server |
| **Native APIs** | Electron IPC | File system, notifications, print |

---

## 3. Project Structure

The repository evolves across three phases. Below is the full target structure:

```
citizen-complaints-app/
│
├── README.md                        ← This file
├── CHANGELOG.md                     ← Version history
├── .gitignore
│
├── phase1/                          ← Phase 1: Single HTML file
│   ├── index.html                   ← THE application (all-in-one)
│   ├── assets/                      ← Optional external assets
│   │   ├── logo.png                 ← Service logo
│   │   └── favicon.ico
│   └── tests/
│       └── data-layer.test.js       ← Unit tests for DataLayer module
│
├── phase2/                          ← Phase 2: RealmDB integration
│   ├── index.html                   ← UI layer (extracted from phase1)
│   ├── src/
│   │   ├── db/
│   │   │   ├── realm.config.js      ← Realm app configuration
│   │   │   ├── schemas/
│   │   │   │   ├── Complaint.js     ← Complaint schema
│   │   │   │   ├── Citizen.js       ← Citizen schema
│   │   │   │   ├── User.js          ← User schema
│   │   │   │   ├── Attachment.js    ← Attachment schema
│   │   │   │   ├── AuditLog.js      ← Audit log schema
│   │   │   │   └── Comment.js       ← Comment schema
│   │   │   └── migrations/
│   │   │       └── v1_to_v2.js      ← Migration from localStorage to Realm
│   │   ├── services/
│   │   │   ├── ComplaintService.js  ← CRUD operations for complaints
│   │   │   ├── UserService.js       ← User management
│   │   │   ├── ReportService.js     ← Report generation
│   │   │   └── NotificationService.js
│   │   └── utils/
│   │       ├── validators.js        ← Input validation helpers
│   │       ├── formatters.js        ← Date/number formatters (Arabic)
│   │       └── exporters.js         ← PDF/CSV export utilities
│   └── package.json
│
├── phase3/                          ← Phase 3: Electron desktop app
│   ├── main.js                      ← Electron main process
│   ├── preload.js                   ← Context bridge (security layer)
│   ├── renderer/                    ← Renderer process (phase2 UI)
│   │   └── index.html
│   ├── src/                         ← Shared with phase2/src/
│   ├── build/                       ← electron-builder output
│   │   ├── win/                     ← Windows installer (.exe)
│   │   ├── mac/                     ← macOS disk image (.dmg)
│   │   └── linux/                   ← Linux AppImage
│   ├── electron-builder.yml         ← Build configuration
│   └── package.json
│
└── docs/
    ├── requirements-ar.html         ← Arabic SRS document
    ├── data-model.md                ← Entity-relationship descriptions
    ├── api-reference.md             ← DataLayer API reference
    └── screenshots/                 ← UI screenshots per phase
```

---

## 4. Getting Started

### Prerequisites

#### Phase 1 (Zero dependencies)
- Any modern web browser **or** Node.js ≥18 (for Electron preview)
- A text editor (VS Code recommended with Arabic language support)

#### Phase 2 & 3
```bash
node --version   # ≥ 18.0.0
npm --version    # ≥ 9.0.0
```

### Installation

#### Phase 1 — Open directly in browser
```bash
# Clone the repository
git clone https://github.com/ouled-bessam-municipality/citizen-complaints-app.git
cd citizen-complaints-app

# Open Phase 1 directly — no build step needed
open phase1/index.html          # macOS
start phase1/index.html         # Windows
xdg-open phase1/index.html      # Linux
```

#### Phase 2 — Install dependencies
```bash
cd phase2
npm install
npm run dev          # Opens index.html with live-reload (via browser-sync or similar)
```

#### Phase 3 — Electron development mode
```bash
cd phase3
npm install
npm run electron:dev    # Launches Electron in development mode with DevTools
```

### Running Tests
```bash
# Phase 1 data layer unit tests (Node.js required)
cd phase1
node tests/data-layer.test.js

# Phase 2 full test suite
cd phase2
npm test
```

---

## 5. Development Guide

### Code Architecture

The application follows a **layered architecture** even within the single HTML file of Phase 1. This discipline ensures a clean migration path to Phase 2 and 3.

```
┌─────────────────────────────────────────┐
│           Presentation Layer            │  HTML + CSS (UI components, RTL layout)
├─────────────────────────────────────────┤
│           Application Layer             │  JS — event handlers, routing, state
├─────────────────────────────────────────┤
│            Service Layer                │  JS — business logic (ComplaintService, etc.)
├─────────────────────────────────────────┤
│            Data Layer                   │  JS — DataLayer abstraction (localStorage ↔ Realm)
└─────────────────────────────────────────┘
```

### Single HTML File Internal Structure (Phase 1)

```html
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <!-- Meta, title, Google Fonts (Cairo/Tajawal) -->
  <style>
    /* ── 1. CSS Variables (color palette, spacing, typography) ── */
    /* ── 2. Reset & Base Styles ── */
    /* ── 3. Layout (sidebar, main content, grid) ── */
    /* ── 4. Components (cards, buttons, forms, tables, modals) ── */
    /* ── 5. Page-specific styles (dashboard, complaints list, etc.) ── */
    /* ── 6. Animations & Transitions ── */
    /* ── 7. Dark Mode overrides ── */
    /* ── 8. Print styles ── */
  </style>
</head>
<body>
  <!-- ── App Shell ── -->
  <div id="app">
    <nav id="sidebar">...</nav>
    <main id="content">
      <!-- Pages injected here by the router -->
    </main>
  </div>

  <!-- ── Page Templates (hidden, cloned by router) ── -->
  <template id="tpl-dashboard">...</template>
  <template id="tpl-complaints">...</template>
  <template id="tpl-new-complaint">...</template>
  <template id="tpl-reports">...</template>
  <template id="tpl-users">...</template>
  <template id="tpl-settings">...</template>

  <script>
    // ── 1. Configuration & Constants ──────────────────────────────
    const APP_CONFIG = { version: '1.0.0', ... };

    // ── 2. DataLayer (localStorage abstraction — swap for Realm in Phase 2) ──
    const DataLayer = { ... };

    // ── 3. Services (business logic) ─────────────────────────────
    const ComplaintService = { ... };
    const UserService      = { ... };
    const ReportService    = { ... };
    const NotificationService = { ... };

    // ── 4. Router (SPA navigation) ────────────────────────────────
    const Router = { ... };

    // ── 5. UI Components (reusable render functions) ──────────────
    const UI = { ... };

    // ── 6. Page Controllers ───────────────────────────────────────
    const Pages = { dashboard, complaints, newComplaint, reports, users, settings };

    // ── 7. App Bootstrap ──────────────────────────────────────────
    document.addEventListener('DOMContentLoaded', () => App.init());
  </script>
</body>
</html>
```

### Naming Conventions

| Element | Convention | Example |
|---|---|---|
| **CSS classes** | `kebab-case` | `.complaint-card`, `.status-badge` |
| **CSS variables** | `--prefix-name` | `--color-primary`, `--spacing-md` |
| **JS functions** | `camelCase` | `registerComplaint()`, `updateStatus()` |
| **JS constants** | `UPPER_SNAKE_CASE` | `COMPLAINT_STATUS`, `MAX_ATTACHMENTS` |
| **JS classes** | `PascalCase` | `ComplaintService`, `DataLayer` |
| **HTML IDs** | `kebab-case` | `#complaint-form`, `#dashboard-stats` |
| **HTML templates** | `tpl-` prefix | `#tpl-dashboard`, `#tpl-new-complaint` |
| **Data attributes** | `data-` prefix | `data-complaint-id`, `data-status` |
| **localStorage keys** | `app_` prefix | `app_complaints`, `app_users`, `app_settings` |

### RTL / Arabic Support

All UI must be built with RTL as the **default**, not an afterthought.

```css
/* Always set on <html> — never override to LTR */
html {
  direction: rtl;
  lang: ar;
}

/* Use logical CSS properties — they flip automatically with RTL */
.card {
  margin-inline-start: 1rem;   /* = margin-right in RTL */
  padding-inline-end: 1.5rem;  /* = padding-left in RTL */
  border-inline-start: 3px solid var(--color-primary);
}

/* Flexbox row direction is auto-reversed in RTL — no manual flip needed */
.flex-row { display: flex; }

/* For icons that must NOT flip (arrows, chevrons), use: */
.icon-no-flip { transform: scaleX(-1); }  /* or use dir-aware SVG */
```

**Arabic font stack:**
```css
:root {
  --font-arabic: 'Cairo', 'Tajawal', 'Segoe UI', 'Arial', sans-serif;
  --font-size-base: 15px;   /* minimum 14px for Arabic readability */
  --line-height-base: 1.7;  /* Arabic needs more line height than Latin */
}
body { font-family: var(--font-arabic); }
```

**Date & number formatting:**
```javascript
// Always use Arabic-locale formatting
const formatDate = (isoString) =>
  new Date(isoString).toLocaleDateString('ar-DZ', {
    year: 'numeric', month: 'long', day: 'numeric'
  });

const formatNumber = (n) =>
  n.toLocaleString('ar-DZ');
```

---

## 6. Data Layer

### Design Principle

The `DataLayer` object is the **single point of contact** between the application and storage. All reads and writes go through it. This makes the Phase 1 → Phase 2 migration a matter of **swapping the DataLayer implementation** without touching any service or UI code.

```javascript
// Phase 1 implementation (localStorage)
const DataLayer = {
  // ── Complaints ──────────────────────────────────────────────────
  getComplaints:      ()         => JSON.parse(localStorage.getItem('app_complaints') || '[]'),
  getComplaintById:   (id)       => DataLayer.getComplaints().find(c => c.id === id),
  saveComplaint:      (complaint)=> { /* upsert into array, persist */ },
  deleteComplaint:    (id)       => { /* filter out, persist */ },

  // ── Citizens ────────────────────────────────────────────────────
  getCitizens:        ()         => JSON.parse(localStorage.getItem('app_citizens') || '[]'),
  saveCitizen:        (citizen)  => { /* upsert */ },

  // ── Users ───────────────────────────────────────────────────────
  getUsers:           ()         => JSON.parse(localStorage.getItem('app_users') || '[]'),
  saveUser:           (user)     => { /* upsert */ },
  deleteUser:         (id)       => { /* filter out */ },

  // ── Audit Log ───────────────────────────────────────────────────
  appendAuditLog:     (entry)    => { /* push to app_audit_log array */ },
  getAuditLog:        (filters)  => { /* filter by complaintId, userId, date */ },

  // ── Settings ────────────────────────────────────────────────────
  getSetting:         (key)      => JSON.parse(localStorage.getItem(`app_setting_${key}`) || 'null'),
  setSetting:         (key, val) => localStorage.setItem(`app_setting_${key}`, JSON.stringify(val)),

  // ── Backup / Export ─────────────────────────────────────────────
  exportAll:          ()         => JSON.stringify({ /* all keys */ }),
  importAll:          (json)     => { /* restore all keys */ },
};
```

### Data Models

All models are plain JavaScript objects in Phase 1. They map 1:1 to Realm schemas in Phase 2.

#### Complaint
```javascript
{
  id:            String,   // UUID v4 — e.g. "c-20260801-0001"
  referenceNo:   String,   // Human-readable — "OB-2026-00001"
  status:        String,   // "new" | "in_progress" | "resolved" | "rejected" | "archived"
  priority:      String,   // "normal" | "urgent" | "critical"
  type:          String,   // complaint category (see complaint types list)
  subType:       String,   // sub-category
  description:   String,   // full text description
  location:      String,   // neighborhood / district
  citizenId:     String,   // FK → Citizen.id
  assignedTo:    String,   // FK → User.id (technical officer)
  attachments:   Array,    // Array of Attachment objects (max 5)
  comments:      Array,    // Array of Comment objects
  createdAt:     String,   // ISO 8601 timestamp
  updatedAt:     String,   // ISO 8601 timestamp
  resolvedAt:    String,   // ISO 8601 timestamp | null
  createdBy:     String,   // FK → User.id
}
```

#### Citizen
```javascript
{
  id:            String,   // UUID v4
  fullName:      String,   // الاسم الكامل (required)
  nationalId:    String,   // رقم الهوية الوطنية (required, unique)
  phone:         String,   // رقم الهاتف (required)
  email:         String,   // البريد الإلكتروني (optional)
  address:       String,   // العنوان / الحي السكني
  createdAt:     String,   // ISO 8601
}
```

#### User
```javascript
{
  id:            String,   // UUID v4
  username:      String,   // login username (unique)
  passwordHash:  String,   // SHA-256 hash (Phase 1: simple hash; Phase 2: bcrypt)
  fullName:      String,   // display name
  role:          String,   // "mayor" | "reception" | "technical" | "admin"
  isActive:      Boolean,
  lastLogin:     String,   // ISO 8601 | null
  createdAt:     String,
}
```

#### Attachment
```javascript
{
  id:            String,   // UUID v4
  complaintId:   String,   // FK → Complaint.id
  fileName:      String,   // original file name
  fileType:      String,   // MIME type — "image/jpeg", "application/pdf", etc.
  fileSize:      Number,   // bytes (max 10 MB = 10_485_760)
  dataUrl:       String,   // base64 data URL (Phase 1 localStorage storage)
  // Phase 2: replace dataUrl with filePath (Realm stores path, not blob)
  uploadedAt:    String,   // ISO 8601
  uploadedBy:    String,   // FK → User.id
}
```

#### AuditLog
```javascript
{
  id:            String,   // UUID v4
  complaintId:   String,   // FK → Complaint.id
  userId:        String,   // FK → User.id (who performed the action)
  action:        String,   // "created" | "status_changed" | "assigned" | "commented" | "archived"
  oldValue:      String,   // previous value (JSON string) | null
  newValue:      String,   // new value (JSON string) | null
  timestamp:     String,   // ISO 8601
  ipAddress:     String,   // Phase 3 only (Electron can read local IP)
}
```

#### Comment
```javascript
{
  id:            String,   // UUID v4
  complaintId:   String,   // FK → Complaint.id
  userId:        String,   // FK → User.id
  text:          String,   // comment body (Arabic)
  isInternal:    Boolean,  // true = staff-only note; false = visible in citizen report
  createdAt:     String,   // ISO 8601
}
```

### localStorage Key Map

| Key | Type | Description |
|---|---|---|
| `app_complaints` | `JSON Array` | All complaint records |
| `app_citizens` | `JSON Array` | All citizen records |
| `app_users` | `JSON Array` | All user accounts |
| `app_audit_log` | `JSON Array` | All audit log entries |
| `app_session` | `JSON Object` | Current logged-in user session |
| `app_setting_theme` | `String` | `"light"` or `"dark"` |
| `app_setting_notifications` | `JSON Object` | Notification preferences |
| `app_setting_municipality` | `JSON Object` | Service name, logo, etc. |

> **⚠️ Storage Limit:** `localStorage` is capped at ~5–10 MB per origin. For Phase 1, avoid storing large base64 attachments. Recommend storing only file metadata and prompting users to keep attachments small. Phase 2 (Realm) removes this constraint entirely.

---

## 7. Phase 1 — Single HTML File

### Development Workflow

```
phase1/
└── index.html    ← Edit this file directly
```

1. **Open** `phase1/index.html` in your browser (or VS Code Live Server)
2. **Edit** the file — CSS in `<style>`, JS in `<script>`, HTML in `<body>`
3. **Refresh** the browser to see changes (no build step)
4. **Test** using the browser's DevTools console
5. **Commit** the single file to Git

### Seeding Test Data

On first load, the app checks if `app_complaints` is empty and seeds demo data:

```javascript
function seedDemoData() {
  if (DataLayer.getComplaints().length > 0) return; // already seeded

  const demoComplaints = [
    {
      id: 'c-demo-001',
      referenceNo: 'OB-2026-00001',
      status: 'new',
      priority: 'urgent',
      type: 'infrastructure',
      description: 'انهيار جزئي في الرصيف أمام المدرسة الابتدائية',
      location: 'حي النصر',
      citizenId: 'cit-demo-001',
      // ...
    },
    // more demo records...
  ];

  demoComplaints.forEach(c => DataLayer.saveComplaint(c));
}
```

### Resetting Data

Open the browser console and run:
```javascript
// Clear all app data (development only)
Object.keys(localStorage)
  .filter(k => k.startsWith('app_'))
  .forEach(k => localStorage.removeItem(k));
location.reload();
```

### Complaint Status Flow

```
  ┌─────────┐    Reception     ┌─────────────┐    Technical     ┌──────────┐
  │   NEW   │ ─────────────►  │ IN_PROGRESS │ ─────────────►  │ RESOLVED │
  │  جديدة  │                 │ قيد المعالجة│                  │ محلولة   │
  └─────────┘                 └─────────────┘                  └──────────┘
       │                             │                               │
       │ (invalid/duplicate)         │ (cannot resolve)              │ (after 90 days)
       ▼                             ▼                               ▼
  ┌──────────┐              ┌──────────────┐               ┌──────────────┐
  │ REJECTED │              │   REJECTED   │               │   ARCHIVED   │
  │ مرفوضة  │              │   مرفوضة    │               │   مؤرشفة    │
  └──────────┘              └──────────────┘               └──────────────┘
```

### SLA Targets (الآن على الخادم)

| Priority | Response Target | Resolution Target |
|---|---|---|
| Critical (حرجة) | 2 hours | 24 hours |
| Urgent (عاجلة) | 24 hours | 72 hours |
| Normal (عادية) | 48 hours | 7 days |

### SLA والتصعيد (البند 2)

- `workers/api.js` → `SLA_HOURS` + `ensureComplaintSla`: عند إنشاء طلب يُحسب `slaResponseDueAt` و`slaResolutionDueAt` حسب الأولوية (2/24 · 24/72 · 48/168 ساعة).
- `maybeEscalateSla` (throttle 5 دقائق): يفحص `/api/state` و`/api/push`، ويُنشئ إشعارات تصعيد (معرّف يومي `n-sla-<kind>-<complaintId>-<userId>-<day>`) لمدير المصلحة ورئيس المصلحة المعنية عند تجاوز الاستجابة (طلب «جديدة») أو الإنجاز («قيد المعالجة»).

---

## 8. Phase 2 — RealmDB Integration

### Overview

Phase 2 replaces `localStorage` with [Realm JavaScript SDK](https://www.mongodb.com/docs/realm/sdk/node/) for persistent, structured, offline-capable local storage. The UI layer remains unchanged — only the `DataLayer` object is swapped.

### Prerequisites

```bash
npm install realm          # Realm JS SDK
npm install uuid           # UUID generation
npm install bcryptjs       # Password hashing (replaces SHA-256)
```

### Realm Schema Setup

Create `phase2/src/db/schemas/Complaint.js`:

```javascript
// Complaint Realm Schema
export const ComplaintSchema = {
  name: 'Complaint',
  primaryKey: 'id',
  properties: {
    id:           'string',
    referenceNo:  'string',
    status:       'string',   // indexed for fast filtering
    priority:     'string',
    type:         'string',
    subType:      { type: 'string', optional: true },
    description:  'string',
    location:     'string',
    citizenId:    'string',
    assignedTo:   { type: 'string', optional: true },
    attachments:  'Attachment[]',
    comments:     'Comment[]',
    createdAt:    'date',
    updatedAt:    'date',
    resolvedAt:   { type: 'date', optional: true },
    createdBy:    'string',
  },
};
```

### Opening the Realm Database

```javascript
// phase2/src/db/realm.config.js
import Realm from 'realm';
import { ComplaintSchema } from './schemas/Complaint.js';
import { CitizenSchema }   from './schemas/Citizen.js';
import { UserSchema }      from './schemas/User.js';
import { AttachmentSchema } from './schemas/Attachment.js';
import { AuditLogSchema }  from './schemas/AuditLog.js';
import { CommentSchema }   from './schemas/Comment.js';

let realmInstance = null;

export async function openRealm() {
  if (realmInstance) return realmInstance;

  realmInstance = await Realm.open({
    path: 'ouled-bessam-complaints.realm',   // stored in app data dir
    schema: [
      ComplaintSchema, CitizenSchema, UserSchema,
      AttachmentSchema, AuditLogSchema, CommentSchema,
    ],
    schemaVersion: 1,
  });

  return realmInstance;
}

export const getRealm = () => realmInstance;
```

### Phase 2 DataLayer Implementation

```javascript
// Swap this in for the localStorage DataLayer — same API surface
const DataLayer = {
  getComplaints: () => {
    const realm = getRealm();
    return Array.from(realm.objects('Complaint').sorted('createdAt', true));
  },

  saveComplaint: (complaint) => {
    const realm = getRealm();
    realm.write(() => {
      realm.create('Complaint', complaint, Realm.UpdateMode.Modified);
    });
  },

  deleteComplaint: (id) => {
    const realm = getRealm();
    const obj = realm.objectForPrimaryKey('Complaint', id);
    if (obj) realm.write(() => realm.delete(obj));
  },

  // ... same method signatures as Phase 1
};
```

### Migration from localStorage to Realm

Run the migration script once after installing Phase 2:

```javascript
// phase2/src/db/migrations/v1_to_v2.js
import { openRealm } from '../realm.config.js';

export async function migrateFromLocalStorage() {
  const realm = await openRealm();

  const keys = ['app_complaints', 'app_citizens', 'app_users', 'app_audit_log'];

  for (const key of keys) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;

    const records = JSON.parse(raw);
    const schemaName = key.replace('app_', '').replace(/s$/, ''); // naive singularize

    realm.write(() => {
      records.forEach(record => {
        // Convert ISO strings to Date objects
        if (record.createdAt) record.createdAt = new Date(record.createdAt);
        if (record.updatedAt) record.updatedAt = new Date(record.updatedAt);
        realm.create(schemaName, record, Realm.UpdateMode.Modified);
      });
    });

    console.log(`✅ Migrated ${records.length} records from ${key}`);
  }

  console.log('🎉 Migration complete. You can now clear localStorage.');
}
```

---

## 9. Phase 3 — Electron Packaging

### Overview

Phase 3 wraps the Phase 2 application in an [Electron](https://www.electronjs.org/) shell, producing native desktop installers for Windows, macOS, and Linux. Electron provides access to native OS features: file system, system notifications, printing, and auto-updates.

### Project Setup

```bash
cd phase3
npm init -y
npm install --save-dev electron electron-builder
npm install --save electron-updater
```

### Main Process (`main.js`)

```javascript
// phase3/main.js
const { app, BrowserWindow, ipcMain, Notification } = require('electron');
const path = require('path');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 768,
    title: 'تطبيق إرة شكاوى المواطنين — إدارة',
    icon: path.join(__dirname, 'assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,    // Security: isolate renderer from Node.js
      nodeIntegration: false,    // Security: no direct Node.js in renderer
    },
  });

  mainWindow.loadFile('renderer/index.html');

  // Remove default menu bar (app has its own navigation)
  mainWindow.setMenuBarVisibility(false);
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// IPC: Native system notification
ipcMain.handle('show-notification', (event, { title, body }) => {
  new Notification({ title, body }).show();
});

// IPC: Print current window
ipcMain.handle('print', () => {
  mainWindow.webContents.print({ silent: false, printBackground: true });
});
```

### Preload Script (`preload.js`)

```javascript
// phase3/preload.js — Context Bridge (security layer)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  showNotification: (title, body) =>
    ipcRenderer.invoke('show-notification', { title, body }),

  print: () =>
    ipcRenderer.invoke('print'),

  getAppVersion: () =>
    ipcRenderer.invoke('get-app-version'),
});
```

### Build Configuration (`electron-builder.yml`)

```yaml
# phase3/electron-builder.yml
appId: dz.maslaha.citizen-complaints
productName: "تطبيق إدارة شكاوى المواطنين"
copyright: "© 2026 إدارة"

directories:
  output: build

files:
  - renderer/**/*
  - src/**/*
  - main.js
  - preload.js
  - package.json

win:
  target:
    - target: nsis
      arch: [x64]
  icon: assets/icon.ico

mac:
  target:
    - target: dmg
      arch: [x64, arm64]
  icon: assets/icon.icns
  category: public.app-category.productivity

linux:
  target:
    - target: AppImage
      arch: [x64]
  icon: assets/icon.png
  category: Office

nsis:
  oneClick: false
  allowToChangeInstallationDirectory: true
  installerLanguages: [Arabic, English]
  language: 1025   # Arabic (Algeria)
```

### Build Commands

```bash
# Development — run with hot reload
npm run electron:dev

# Build for current platform
npm run build

# Build for all platforms (requires macOS for .dmg)
npm run build:all

# Build Windows only (can run on Linux/macOS with Wine)
npm run build:win

# Build Linux only
npm run build:linux
```

### `package.json` Scripts

```json
{
  "scripts": {
    "electron:dev":  "electron .",
    "build":         "electron-builder",
    "build:win":     "electron-builder --win",
    "build:mac":     "electron-builder --mac",
    "build:linux":   "electron-builder --linux",
    "build:all":     "electron-builder --win --mac --linux"
  }
}
```

---

## 10. Design Guidelines

### Color Palette

All colors are defined as CSS custom properties in `:root`. **Never use hardcoded hex values** in component styles.

```css
:root {
  /* Primary */
  --color-primary:        #1A5276;   /* الأزرق الأساسي — main brand blue */
  --color-primary-light:  #2E86C1;   /* أزرق فاتح — hover states, accents */

  /* Status Colors */
  --color-success:        #1E8449;   /* أخضر النجاح — resolved status */
  --color-danger:         #C0392B;   /* أحمر التنبيه — rejected, errors */
  --color-warning:        #CA6F1E;   /* برتقالي التحذير — urgent, warnings */
  --color-info:           #2471A3;   /* أزرق المعلومات — in-progress status */

  /* Neutrals */
  --color-bg:             #F4F6F9;   /* خلفية رمادية — app background */
  --color-surface:        #FFFFFF;   /* أبيض السطح — cards, panels */
  --color-text-primary:   #1C2833;   /* النص الأساسي */
  --color-text-secondary: #566573;   /* نص ثانوي — labels, captions */
  --color-border:         #D5D8DC;   /* حدود — dividers, input borders */

  /* Dark Mode (applied via [data-theme="dark"] on <html>) */
  --color-bg-dark:        #1A1A2E;
  --color-surface-dark:   #16213E;
  --color-text-dark:      #E8E8E8;
}
```

### Icon System

Icons use Unicode emoji as a zero-dependency, cross-platform solution in Phase 1. They are styled to meet the ≥48×48px Apple SF Symbols-inspired requirement.

```css
.nav-icon {
  font-size: 2rem;        /* ~32px — scales with user font settings */
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 12px;    /* Apple-style rounded square */
  background: var(--color-primary-light);
  color: white;
  transition: transform 0.2s ease, background 0.2s ease;
}

.nav-icon:hover {
  transform: scale(1.08);
  background: var(--color-primary);
}
```

**Icon Map:**

| Feature | Icon | Arabic Label |
|---|---|---|
| Dashboard | 📊 | لوحة التحكم |
| New Complaint | 📝 | شكوى جديدة |
| Complaints List | 📋 | قائمة الشكاوى |
| Reports | 📈 | التقارير |
| Users | 👥 | المستخدمون |
| Settings | ⚙️ | الإعدادات |
| Archive | 🗃️ | الأرشيف |
| Notifications | 🔔 | الإشعارات |
| Search | 🔍 | البحث |
| Print | 🖨️ | طباعة |

### Transitions & Animations

```css
/* Standard transition — apply to all interactive elements */
:root {
  --transition-fast:   150ms ease;
  --transition-normal: 250ms ease;
  --transition-slow:   400ms ease;
}

/* Page transition (SPA navigation) */
.page-enter {
  opacity: 0;
  transform: translateX(20px);   /* slides in from right (RTL: left) */
  animation: pageEnter var(--transition-normal) forwards;
}

@keyframes pageEnter {
  to { opacity: 1; transform: translateX(0); }
}

/* Status badge pulse (for urgent/critical complaints) */
@keyframes urgentPulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(192, 57, 43, 0.4); }
  50%       { box-shadow: 0 0 0 8px rgba(192, 57, 43, 0); }
}
.badge-critical { animation: urgentPulse 2s infinite; }
```

### Accessibility (WCAG 2.1 AA)

- **Color contrast:** All text must meet 4.5:1 ratio against its background
- **Focus indicators:** Visible `:focus` ring on all interactive elements
- **ARIA labels:** All icon-only buttons must have `aria-label` in Arabic
- **Keyboard navigation:** Full Tab/Enter/Escape support for all modals and forms
- **Screen reader:** Use semantic HTML (`<button>`, `<nav>`, `<main>`, `<section>`, `<table>`)

```html
<!-- ✅ Correct — accessible icon button -->
<button class="icon-btn" aria-label="طباعة الشكوى">
  <span aria-hidden="true">🖨️</span>
</button>

<!-- ❌ Wrong — no accessible label -->
<div onclick="print()">🖨️</div>
```

---

## 11. Deployment

### قبل النشر

`npm run predeploy` هو أمر ما قبل النشر: `npm run build:site` ثم فحص تشغيل المخرج على workerd.
وشغّل `npm run build:site` وحده إن أردت البناء فقط: يشغّل `npm run test:api` أولًا (94 فحصًا) ويتوقف عند أول فحص فاشل، فلا يُبنى `site/` ولا يُنشر شيء قبل نجاحها. ثم يفحص المخرج نفسه بـ`scripts/test-site-build.js` (4 فحوص: مطابقة `site/worker.js` لـ`workers/api.js`، ومطابقة `manifest.json`، وخدمة `/api/register`، وكتابة المواطن على القاعدة الوهمية)؛ ويرفض المخرج القديم، وإن كان `site/` غير مبني قال ذلك صراحةً.

وفحص التشغيل على workerd (`npm run test:site:preview`): يقرأ `site/manifest.json` الحقيقي ويترجمه إلى إعداد Wrangler مؤقت (مدخل، تاريخ توافق، مجلد أصول) في مجلد مؤقت، يشغّل `wrangler dev --local` مع D1 محلية فارغة (يُنشئ الجداول بنفسه عند أول كتابة)، ثم يتحقق من: الصفحة الرئيسية HTML، وأصل داخل `assets/` يُخدم كـJavaScript، و`POST /api/register` يعيد 200، ومسار `/api` مجهول يعيد JSON لا صفحة. يوقف الخادم وينظف المجلد في كل المسارات. يستعمل `wrangler` المثبّت في المشروع (`devDependency` بإصدار مقفل `4.170.0`) لا `npx`، فيعمل دون إنترنت وبنفس إصدار workerd في كل مرة؛ يحتاج `npm install` مرة واحدة ولا يحتاج أي Cloudflare account.
الحد الأدنى للإصدار: **`wrangler ≥ 4.157.0`** — لأن workerd المرافق له يدعم حتى `2026-11-10`، بينما `4.156.0` يتوقف عند `2026-10-30` فيرفض `compatibilityDate: 2026-11-01` الموجود في `site/manifest.json`.

ملاحظة بناء: `site/worker.js` يُولَّد بـ`export default` وحده (`scripts/deploy-worker-transform.js`) لأن workerd يرفض أي تصدير مسمّى ليس معالجًا — التصديرات المسمّاة في `workers/api.js` للفحوص وNode فقط.

### Phase 1 — Static File Distribution

Phase 1 requires no server. Distribute `index.html` directly:

```bash
# Option A: USB drive / shared folder
cp phase1/index.html /path/to/shared/drive/

# Option B: Internal web server (read-only access)
python3 -m http.server 8080 --directory phase1/

# Option C: Electron preview (no install required)
npx electron phase1/index.html
```

### Phase 3 — Building Installers

```bash
cd phase3

# 1. Bump version in package.json
npm version patch   # 1.0.0 → 1.0.1

# 2. Build installers
npm run build:win    # → build/win/تطبيق-إدارة-شكاوى-المواطنين-Setup-1.0.1.exe
npm run build:linux  # → build/linux/تطبيق-إدارة-شكاوى-المواطنين-1.0.1.AppImage

# 3. Distribute
# Copy installer to the service's internal file server or USB
```

### Windows Installer Notes

- The NSIS installer supports Arabic (Algeria) locale — `language: 1025`
- Installation directory defaults to `C:\Program Files\المصلحة\`
- A desktop shortcut and Start Menu entry are created automatically
- The app data (Realm DB) is stored in `%APPDATA%\ouled-bessam-complaints\`

### Data Backup (Phase 2 & 3)

```bash
# Realm database file location (Windows)
%APPDATA%\ouled-bessam-complaints\ouled-bessam-complaints.realm

# Backup script (run daily via Windows Task Scheduler)
copy "%APPDATA%\ouled-bessam-complaints\*.realm" "D:\Backups\complaints-%date%\"
```

---

## 12. Contributing

### Branching Strategy

```
main          ← stable, production-ready
├── develop   ← integration branch
│   ├── feature/dashboard-charts
│   ├── feature/complaint-form-validation
│   ├── fix/rtl-table-alignment
│   └── phase2/realm-integration
```

### Commit Message Format

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <short description in English or Arabic>

Types:
  feat     — new feature
  fix      — bug fix
  style    — CSS/UI changes (no logic change)
  refactor — code restructuring
  docs     — documentation only
  test     — adding or fixing tests
  chore    — build, config, dependencies

Examples:
  feat(complaints): add priority filter to complaints list
  fix(rtl): correct icon flip direction in sidebar
  style(dashboard): update stat card colors to match palette
  feat(شكاوى): إضافة حقل الموقع الجغرافي لنموذج الشكوى
```

### Pull Request Checklist

Before opening a PR, verify:

- [ ] Code follows naming conventions (see [Section 5](#5-development-guide))
- [ ] All Arabic text uses proper RTL markup (`dir="rtl"`, logical CSS properties)
- [ ] No hardcoded colors — use CSS variables only
- [ ] `DataLayer` is the only code that touches `localStorage` or Realm
- [ ] New features have corresponding entries in `CHANGELOG.md`
- [ ] Tested in Chrome, Firefox, and Edge (Phase 1)
- [ ] Tested on Windows 10+ (Phase 3)
- [ ] No `console.log` statements left in production code

### Code Review Standards

| Area | Requirement |
|---|---|
| **RTL** | All new UI components tested with Arabic text |
| **Accessibility** | ARIA labels on all icon-only controls |
| **Performance** | No synchronous operations blocking the UI thread |
| **Security** | No user input rendered as raw HTML (use `textContent`, not `innerHTML`) |
| **Data Layer** | All storage access through `DataLayer` — no direct `localStorage` calls |

---

## 13. License

```
INTERNAL USE LICENSE

Copyright © 2026 إدارة (Administrator)
All rights reserved.

This software and its source code are the exclusive property of
Al-Maslaha (المصلحة) and are intended
solely for internal service operations under the authority of
مدير المصلحة (the Head of Al-Maslaha).

RESTRICTIONS:
- This software may NOT be distributed, sold, or sublicensed
  to any third party without explicit written authorization from
  the Head's office.
- Modifications are permitted only by authorized service IT staff
  or contracted developers under a signed agreement.
- The software may NOT be used for any purpose outside of
  Al-Maslaha's official operations.

DISCLAIMER:
This software is provided "as is" for internal use.
The service assumes full responsibility for data security,
backups, and compliance with Algerian data protection regulations.
```

---

<div align="center">

**تطبيق إدارة شكاوى المواطنين — إدارة**

Built with ❤️ for better public service | في خدمة المواطن

*Requirements Document (Arabic SRS):*
[View Online](https://static.teamily.ai/sites/2677688b-40d2-46df-9def-7edf177b619d/webpages/requirements-doc/index.html)

</div>
