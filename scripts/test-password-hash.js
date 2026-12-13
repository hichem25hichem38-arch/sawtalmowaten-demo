/* فحص تخزين كلمة مرور المواطن (بدون D1 وبدون شبكة):
   - PBKDF2-SHA256 بملح لكل حساب، والحفظ لا يحوي كلمة المرور نفسها.
   - التوافق مع التجزئة القديمة وترقيتها (لا يتعطّل حساب قديم).
   - توحيد الأسماء لمنع تكرار الاسم الكامل. */
import { __google } from '../workers/api.js';

const { hashPass, hashPassStrong, verifyPassword, needsRehash, normalizeName } = __google;

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

const password = 'كلمة-مرور-قوية-123';
const strong = await hashPassStrong(password);
const strongAgain = await hashPassStrong(password);

check('التجزئة الجديدة بصيغة pbkdf2', strong.indexOf('pbkdf2$60000$') === 0);
check('ملح مختلف لكل حساب (تجزئتان مختلفتان لكلمة المرور نفسها)', strong !== strongAgain);
check('التجزئة لا تحوي كلمة المرور', strong.indexOf(password) === -1);
check('كلمة المرور الصحيحة تُقبل', await verifyPassword(password, strong));
check('كلمة مرور خاطئة تُرفض', !(await verifyPassword('خطأ', strong)));
check('كلمة مرور فارغة تُرفض أمام تجزئة موجودة', !(await verifyPassword('', strong)));
check('الحساب بلا كلمة مرور (Google) لا يُقبل بفارغ', !(await verifyPassword('', null)));
check('تجزئة مُفسَدة تُرفض', !(await verifyPassword(password, 'pbkdf2$60000$abc')));

const legacy = hashPass(password);
check('الحساب القديم ما زال يدخل بتجزئته', await verifyPassword(password, legacy));
check('الحساب القديم يرفض كلمة مرور خاطئة', !(await verifyPassword('خطأ', legacy)));
check('الحساب القديم يحتاج ترقية', needsRehash(legacy) === true);
check('الحساب الجديد لا يحتاج ترقية', needsRehash(strong) === false);

check('اسم بهمزات ومسافات زائدة = الاسم نفسه', normalizeName('  أحمد   علي ') === normalizeName('احمد علي'));
check('التاء المربوطة والألف المقصورة موحّدتان', normalizeName('فاطمة') === normalizeName('فاطمه'));
check('أسماء مختلفة تبقى مختلفة', normalizeName('أحمد علي') !== normalizeName('أحمد عليء'));

console.log(failures ? ('\n' + failures + ' فحص فاشل') : '\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
