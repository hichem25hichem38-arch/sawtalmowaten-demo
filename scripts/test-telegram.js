/* اختبار تنبيه تلغرام: يتحقق من صياغة الرسالة وحدودها بلا شبكة.
   لإرسال رسالة حقيقية: TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=... node scripts/test-telegram.js --send */
const path = require('path');
const { pathToFileURL } = require('url');

let failures = 0;
function check(name, ok, detail) {
  if (ok) console.log('✅ ' + name);
  else {
    failures += 1;
    console.log('❌ ' + name + (detail ? '\n   ' + detail : ''));
  }
}

function applied(record, existing) {
  return { name: 'complaints', record: record, existing: existing || null };
}

const base = {
  id: 'c1', referenceNo: 'OB-2026-00042', type: 'roads', status: 'new',
  description: 'حفرة كبيرة في منتصف الطريق تعيق حركة السيارات',
  location: 'حي 8 ماي', department: 'الطرقات', comments: [], solutionApproval: null
};

(async function main() {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'workers', 'api.js')).href);
  const tg = mod.__telegram;
  check('التصدير متاح للاختبار', !!tg && typeof tg.buildTelegramDigest === 'function');

  const mayor = { userId: 'u1', role: 'mayor' };

  // 1) التكوين معطّل من غير السرّين
  check('بلا سرّين: معطّل بهدوء', tg.telegramConfig({}) === null);
  check('توكن بلا معرّف محادثة: معطّل', tg.telegramConfig({ TELEGRAM_BOT_TOKEN: '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }) === null);
  check('سرّان صحيحان: مفعّل', !!tg.telegramConfig({
    TELEGRAM_BOT_TOKEN: '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    TELEGRAM_CHAT_ID: '-1001234567890'
  }));

  // 2) طلب جديد
  let text = tg.buildTelegramDigest(mayor, [applied(Object.assign({}, base))]);
  check('طلب جديد: عنوان وتصنيف وموقع ووصف',
    text.indexOf('🆕 طلب جديد OB-2026-00042 — الطرقات') >= 0 &&
    text.indexOf('📍 حي 8 ماي') >= 0 &&
    text.indexOf('حفرة كبيرة') >= 0, text);

  // 3) قبول وتوجيه
  text = tg.buildTelegramDigest(mayor, [applied(
    Object.assign({}, base, { status: 'in_progress' }),
    Object.assign({}, base)
  )]);
  check('قبول الطلب يذكر المصلحة', text.indexOf('▶️ قُبل الطلب OB-2026-00042') >= 0 && text.indexOf('الطرقات') >= 0, text);

  // 4) إعادة إلى المصلحة بسبب
  text = tg.buildTelegramDigest(mayor, [applied(
    Object.assign({}, base, { status: 'in_progress', redoReason: 'الصورة لا تُظهر المشكلة' }),
    Object.assign({}, base, { status: 'resolved' })
  )]);
  check('الإعادة تذكر السبب', text.indexOf('↩️') >= 0 && text.indexOf('الصورة لا تُظهر') >= 0, text);

  // 5) إنجاز بانتظار المصادقة
  text = tg.buildTelegramDigest(mayor, [applied(
    Object.assign({}, base, { status: 'resolved', solutionApproval: 'pending' }),
    Object.assign({}, base, { status: 'in_progress' })
  )]);
  check('الإنجاز يذكر انتظار المصادقة', text.indexOf('🛠️') >= 0 && text.indexOf('بانتظار مصادقة') >= 0, text);

  // 6) اعتماد الحل دون تغيّر الحالة
  text = tg.buildTelegramDigest(mayor, [applied(
    Object.assign({}, base, { status: 'resolved', solutionApproval: 'approved', solution: 'أُصلحت الحفرة' }),
    Object.assign({}, base, { status: 'resolved', solutionApproval: 'pending' })
  )]);
  check('اعتماد الحل يصل ولو لم تتغيّر الحالة', text.indexOf('🏁 اعتُمد حل الطلب') >= 0, text);

  // 7) رفض
  text = tg.buildTelegramDigest(mayor, [applied(
    Object.assign({}, base, { status: 'rejected', rejectedReason: 'خارج اختصاص المصلحة' }),
    Object.assign({}, base, { status: 'new' })
  )]);
  check('الرفض يذكر السبب', text.indexOf('⛔') >= 0 && text.indexOf('خارج اختصاص') >= 0, text);

  // 8) ملاحظة جديدة من صاحب الجلسة فقط
  const withComment = Object.assign({}, base, {
    comments: [{ userId: 'u2', text: 'تأكدت من الموقع' }]
  });
  text = tg.buildTelegramDigest({ userId: 'u2', role: 'technical' }, [applied(withComment, Object.assign({}, base))]);
  check('ملاحظة الموظف تُرسل بدورها', text.indexOf('💬 رئيس المصلحة') >= 0 && text.indexOf('تأكدت من الموقع') >= 0, text);
  text = tg.buildTelegramDigest({ userId: 'u9', role: 'mayor' }, [applied(withComment, Object.assign({}, base))]);
  check('لا تُرسل ملاحظة كتبها شخص آخر في نفس الدفعة', text === '', text);

  // 9) بلا أحداث: لا رسالة (فلا رسائل فارغة)
  check('لا تغيير ⇒ لا رسالة', tg.buildTelegramDigest(mayor, [applied(Object.assign({}, base), Object.assign({}, base))]) === '');

  // 10) الحدود: 20 حدثًا في رسالة واحدة تُختصر
  const many = [];
  for (let i = 0; i < 20; i += 1) {
    many.push(applied(Object.assign({}, base, { id: 'c' + i, referenceNo: 'OB-2026-' + String(i).padStart(5, '0') })));
  }
  text = tg.buildTelegramDigest(mayor, many);
  const events = (text.match(/🆕/g) || []).length;
  check('لا يزيد عن 12 حدثًا ويذكر الباقي', events === 12 && text.indexOf('تحديثًا آخر') >= 0, String(events));
  check('تحت حد تلغرام', text.length <= 3500, String(text.length));

  if (process.argv.indexOf('--send') >= 0) {
    const result = await tg.sendTelegram(process.env, 'اختبار تنبيهات «صوت المواطن» — المصلحة ✅');
    check('إرسال حقيقي إلى تلغرام', result.ok === true, JSON.stringify(result));
  }

  console.log(failures ? '\n' + failures + ' فحصًا فاشلًا' : '\nكل الفحوص ناجحة');
  process.exit(failures ? 1 : 0);
})();
