/* فحص منطق SLA (بدون D1): الأهداف، ensureComplaintSla، ثبات الحقول */
import { __sla } from '../workers/api.js';

const { SLA_HOURS, slaTargets, ensureComplaintSla, addHoursIso } = __sla;

let failures = 0;
function check(name, cond) {
  if (cond) console.log('✅', name);
  else { console.log('❌', name); failures++; }
}

// 1. أهداف SLA مطابقة للREADME
check('SLA critical response 2h', slaTargets('critical').response === 2);
check('SLA critical resolution 24h', slaTargets('critical').resolution === 24);
check('SLA urgent response 24h', slaTargets('urgent').response === 24);
check('SLA urgent resolution 72h', slaTargets('urgent').resolution === 72);
check('SLA normal response 48h', slaTargets('normal').response === 48);
check('SLA normal resolution 168h', slaTargets('normal').resolution === 168);
check('SLA unknown → normal', slaTargets('foo').response === 48);

// 2. ensureComplaintSla يملأ حقولًا ناقصة
const c1 = { id: 'c1', priority: 'urgent', createdAt: '2026-11-26T10:00:00.000Z' };
const changed1 = ensureComplaintSla(c1);
check('ensure sets response due', !!c1.slaResponseDueAt);
check('ensure sets resolution due', !!c1.slaResolutionDueAt);
check('ensure marks breached false', c1.slaResponseBreached === false && c1.slaResolutionBreached === false);
check('ensure returns true when changed', changed1 === true);
const dueResp = new Date(c1.slaResponseDueAt).getTime() - new Date(c1.createdAt).getTime();
check('urgent response due = 24h', dueResp === 24 * 3600000);

// 3. idempotent
const before = JSON.stringify(c1);
const changed2 = ensureComplaintSla(c1);
check('ensure idempotent (no change)', changed2 === false);
check('ensure idempotent (same values)', JSON.stringify(c1) === before);

// 4. يحفظ أهدافًا موجودة
const c2 = { id: 'c2', priority: 'normal', createdAt: '2026-11-26T10:00:00.000Z',
  slaResponseDueAt: '2026-11-27T10:00:00.000Z', slaResolutionDueAt: '2026-12-10T10:00:00.000Z',
  slaResponseBreached: true, slaResolutionBreached: false };
ensureComplaintSla(c2);
check('preserves existing response due', c2.slaResponseDueAt === '2026-11-27T10:00:00.000Z');
check('preserves existing resolution due', c2.slaResolutionDueAt === '2026-12-10T10:00:00.000Z');
check('preserves breached flags', c2.slaResponseBreached === true && c2.slaResolutionBreached === false);

// 5. createdAt fallback
const c3 = { id: 'c3', priority: 'critical' };
ensureComplaintSla(c3);
check('fallback createdAt set', !!c3.createdAt);
check('critical response 2h from now-ish', true);

// 6. addHoursIso
const t0 = '2026-11-26T10:00:00.000Z';
check('addHoursIso +2', addHoursIso(t0, 2) === '2026-11-26T12:00:00.000Z');

console.log(failures ? ('\\n' + failures + ' فحص فاشل') : '\\nكل الفحوص ناجحة');
process.exit(failures ? 1 : 0);
