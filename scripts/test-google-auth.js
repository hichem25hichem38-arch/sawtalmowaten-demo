/* فحص التحقّق من رمز Google الموقّع (بدون D1 وبدون اتصال):
   يولّد مفتاح RSA محليًا ويحقنه مكان مفاتيح Google العامة، ثم يوقّع رموزًا
   حقيقية ويختبر الحالات الصحيحة والخاطئة التي يرفضها الخادم. */
import { __google } from '../workers/api.js';

const { googleClientId, verifyGoogleCredential, primeCerts } = __google;
const CLIENT_ID = '1234567890-abcdefg.apps.googleusercontent.com';
const KID = 'test-key-1';

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

function b64url(value) {
  const buf = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify']
);
const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
primeCerts([{ kid: KID, kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig' }]);

const now = Math.floor(Date.now() / 1000);
function claims(overrides) {
  return Object.assign({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '109876543210987654321',
    email: 'Resident@Gmail.com',
    email_verified: true,
    name: 'رئيس الحي',
    picture: 'https://example.com/p.jpg',
    iat: now - 30,
    exp: now + 3600
  }, overrides || {});
}
async function token(extra, options) {
  const header = { alg: (options && options.alg) || 'RS256', kid: (options && options.kid) || KID, typ: 'JWT' };
  const body = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(extra));
  if (options && options.badSignature) return body + '.' + b64url('invalid-signature-bytes');
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(body));
  return body + '.' + b64url(new Uint8Array(sig));
}

const env = { GOOGLE_CLIENT_ID: CLIENT_ID };
// كل فحص يبدأ بمفتاح الاختبار في الذاكرة: محاولة تحديث المفاتيح (kid مجهول)
// قد تجلب مفاتيح Google الحقيقية من الشبكة فتطمس مفتاح الاختبار.
function primeTestKey() {
  primeCerts([{ kid: KID, kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig' }]);
}
async function verify(credential) {
  primeTestKey();
  return verifyGoogleCredential(env, credential);
}

// 1. إعدادات العميل
check('clientId صالح يُقبل', googleClientId(env) === CLIENT_ID);
check('clientId غير صالح يُرفض', googleClientId({ GOOGLE_CLIENT_ID: 'hello' }) === null);
check('clientId غائب يُرفض', googleClientId({}) === null);

// 2. رمز صالح
const ok = await verify(await token(claims()));
check('رمزد Google صالح يُقبل', !ok.error && ok.email === 'resident@gmail.com');
check('اسم الحساب يُستخرج', ok.name === 'رئيس الحي');
check('معرّف حساب Google (sub) يُستخرج', ok.sub === '109876543210987654321');

// 3. الخادم غير مهيّأ
primeTestKey();
const noId = await verifyGoogleCredential({}, await token(claims()));
check('بلا GOOGLE_CLIENT_ID → 503', noId.status === 503);

// 4. حالات الرفض
const wrongAud = await verify(await token(claims({ aud: 'other-app.apps.googleusercontent.com' })));
check('جمهور (aud) مختلف يُرفض', wrongAud.status === 401);
const wrongIss = await verify(await token(claims({ iss: 'https://evil.example.com' })));
check('مُصدر (iss) مختلف يُرفض', wrongIss.status === 401);
const expired = await verify(await token(claims({ exp: now - 10 })));
check('رمز منتهي يُرفض', expired.status === 401);
const unverified = await verify(await token(claims({ email_verified: false })));
check('بريد غير موثّق يُرفض', unverified.status === 403);
const stale = await verify(await token(claims({ iat: now - 3600 })));
check('رمز قديم (iat أقدم من 10 دقائق) يُرفض', stale.status === 401);
const futureIat = await verify(await token(claims({ iat: now + 3600 })));
check('رمز بتاريخ إصدار مستقبلي يُرفض', futureIat.status === 401);
const missingIat = await verify(await token(claims({ iat: undefined })));
check('رمز بلا وقت إصدار (iat) يُرفض', missingIat.status === 401);
const badEmail = await verify(await token(claims({ email: 'not-an-email' })));
check('بريد غير صالح يُرفض', badEmail.status === 400);
const badSig = await verify(await token(claims(), { badSignature: true }));
check('توقيع مُتلاعب به يُرفض', badSig.status === 401);
const unknownKid = await verify(await token(claims(), { kid: 'other-kid' }));
// 502 = محاولة تحديث المفاتيح من الشبكة فشلت، وهو رفض أيضًا
check('مفتاح (kid) مجهول يُرفض', unknownKid.status === 401 || unknownKid.status === 502);
const noneAlg = await verify(await token(claims(), { alg: 'none' }));
check('alg=none يُرفض', noneAlg.status === 400);
const malformed = await verify('not-a-jwt');
check('رمز مشوّه يُرفض', malformed.status === 400);
const empty = await verify('');
check('رمز فارغ يُرفض', empty.status === 400);

// 5. aud كمصفوفة (Google يرسلها أحيانًا كذلك)
const audArray = await verify(await token(claims({ aud: [CLIENT_ID] })));
check('aud كمصفوفة يُقبل', !audArray.error && audArray.email === 'resident@gmail.com');

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
