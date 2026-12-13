/* ═══════════════════════════════════════════════════════════════
   اختبار تشفير إشعارات الهاتف (aes128gcm) وتوقيع VAPID (ES256)
   يفكّ جسم الرسالة كما يفعل المتصفح، ويتحقّق من توقيع JWT بمفتاح VAPID العام.
   الاستعمال: node scripts/test-webpush.js
   ═══════════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const nodeCrypto = require('node:crypto');

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(value) {
  return new Uint8Array(Buffer.from(String(value).replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
}
function ok(name) { console.log('✔ ' + name); }
function fail(name, detail) { console.error('✘ ' + name + (detail ? ' — ' + detail : '')); process.exitCode = 1; }

(async function main() {
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'workers', 'api.js')).href);
  const push = mod.__webpush;
  if (!push) return fail('تصدير أدوات الإشعارات', 'لم يُعثر على __webpush');

  // ── 1) مفاتيح VAPID كما تُحفظ في السرّ ──
  const vapid = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const vapidPublic = new Uint8Array(await crypto.subtle.exportKey('raw', vapid.publicKey));
  const vapidJwk = await crypto.subtle.exportKey('jwk', vapid.privateKey);
  const config = push.vapidConfig({
    VAPID_KEYS: JSON.stringify({
      publicKey: b64url(vapidPublic),
      privateJwk: { kty: 'EC', crv: 'P-256', d: vapidJwk.d, x: vapidJwk.x, y: vapidJwk.y },
      subject: 'mailto:test@example.dz'
    })
  });
  config ? ok('قراءة مفاتيح VAPID من السرّ') : fail('قراءة مفاتيح VAPID');
  push.vapidConfig({}) === null ? ok('الخادم بلا سرّ = معطّل بهدوء') : fail('تعطيل بلا سرّ');

  // ── 2) توقيع VAPID يتحقق منه خادم الدفع ──
  const endpoint = 'https://push.example.dz/send/abc123';
  const header = await push.vapidAuthHeader(config, endpoint);
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  if (!match) return fail('صيغة ترويسة VAPID', header.slice(0, 40));
  const token = match[1];
  const parts = token.split('.');
  const claims = JSON.parse(decoder.decode(fromB64url(parts[1])));
  const key = await crypto.subtle.importKey('raw', fromB64url(match[2]),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const verified = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
    fromB64url(parts[2]), encoder.encode(parts[0] + '.' + parts[1]));
  verified ? ok('توقيع VAPID صحيح (ES256)') : fail('توقيع VAPID');
  claims.aud === 'https://push.example.dz' ? ok('aud = مصدر نقطة الدفع') : fail('aud', claims.aud);
  claims.exp > Date.now() / 1000 ? ok('exp في المستقبل') : fail('exp');
  claims.sub === 'mailto:test@example.dz' ? ok('sub = بريد المسؤول') : fail('sub', claims.sub);
  match[2] === b64url(vapidPublic) ? ok('k = المفتاح العام') : fail('k');

  // ── 3) تشفير الرسالة ثم فكّها كما يفعل المتصفح ──
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const plaintext = encoder.encode(JSON.stringify({ title: 'صوت المواطن', body: 'تم قبول طلبك OB-2026-00007 ✅' }));
  const body = await push.encryptPushPayload(uaPublic, auth, plaintext);

  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0, false);
  const idLen = body[20];
  const senderPublic = body.slice(21, 21 + idLen);
  const cipher = body.slice(21 + idLen);
  idLen === 65 ? ok('طول مفتاح المرسل 65 بايت') : fail('طول مفتاح المرسل', String(idLen));
  recordSize >= cipher.length ? ok('حجم السجل كافٍ') : fail('حجم السجل', String(recordSize));

  const senderKey = await crypto.subtle.importKey('raw', senderPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = Buffer.from(await crypto.subtle.deriveBits({ name: 'ECDH', public: senderKey }, ua.privateKey, 256));
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(uaPublic), Buffer.from(senderPublic)]);
  const ikm = nodeCrypto.hkdfSync('sha256', shared, Buffer.from(auth), keyInfo, 32);
  const cek = nodeCrypto.hkdfSync('sha256', Buffer.from(ikm), Buffer.from(salt),
    Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = nodeCrypto.hkdfSync('sha256', Buffer.from(ikm), Buffer.from(salt),
    Buffer.from('Content-Encoding: nonce\0'), 12);

  const aes = await crypto.subtle.importKey('raw', new Uint8Array(cek), { name: 'AES-GCM' }, false, ['decrypt']);
  const opened = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(nonce), tagLength: 128 }, aes, cipher));
  const text = decoder.decode(opened.slice(0, opened.length - 1));
  opened[opened.length - 1] === 2 ? ok('فاصل السجل 0x02 في مكانه') : fail('فاصل السجل', String(opened[opened.length - 1]));
  text === decoder.decode(plaintext) ? ok('النص الأصلي يُستعاد كاملًا') : fail('النص', text.slice(0, 60));

  // ── 4) اشتراكات مرفوضة لا تُرسل ──
  const gone = await push.sendPushMessage(config, { endpoint: 'http://127.0.0.1/x', p256dh: b64url(uaPublic), auth: b64url(auth) },
    { body: 'x' });
  gone === 'gone' ? ok('اشتراك غير HTTPS يُهمَل') : fail('اشتراك غير HTTPS', gone);

  console.log(process.exitCode ? '\nفشل الاختبار' : '\nكل اختبارات إشعارات الهاتف ناجحة');
})().catch(function (error) {
  console.error('خطأ في الاختبار:', error && error.stack ? error.stack : error);
  process.exit(1);
});
