/* ═══════════════════════════════════════════════════════════════
   توليد مفاتيح VAPID لإشعارات الهاتف — مرة واحدة لكل منصة.
   المخرَج vapid-keys.json يُرفع سرًّا إلى المنصة (Sites → Secrets باسم VAPID_KEYS)
   ولا يُرفع مع ملفات الموقع ولا يُوضع في الكود.

   الاستعمال:  node scripts/make-vapid.js [بريد المسؤول]
   ═══════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

(async function main() {
  const subject = process.argv[2] || 'mairie@ouled-bessam.dz';
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);

  const payload = {
    publicKey: b64url(publicRaw),
    privateJwk: { kty: 'EC', crv: 'P-256', d: privateJwk.d, x: privateJwk.x, y: privateJwk.y },
    subject: subject.indexOf('mailto:') === 0 || subject.indexOf('https://') === 0 ? subject : 'mailto:' + subject
  };

  const target = path.join(__dirname, '..', 'vapid-keys.json');
  fs.writeFileSync(target, JSON.stringify(payload, null, 2) + '\n');
  console.log('كُتب ' + target);
  console.log('المفتاح العام: ' + payload.publicKey);
  console.log('ارفعه سرًّا باسم VAPID_KEYS ثم أعد النشر. لا تشاركه ولا تُدخله في الكود.');
})().catch(function (error) {
  console.error('فشل التوليد:', error && error.message ? error.message : error);
  process.exit(1);
});
