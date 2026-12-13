/* قاعدة D1 وهمية مشتركة بين فحوص scripts/ (بلا شبكة وبلا قاعدة حقيقية):
   جدولان في الذاكرة بنفس مخطط الإنتاج، وتُنفَّذ العبارات التي تستعملها مسارات
   المشروع فقط — وأي عبارة أخرى ترمي خطأً حتى لا يمرّ سلوك غير محاكى بصمت.
   تُستعمل مع `worker.fetch` الحقيقي: env.DB = createFakeDb(). */

export function createFakeDb() {
  const records = [];                        // { collection, id, updated_at, rev, data }
  const meta = new Map([['rev', '1']]);      // rev يبدأ كما في SCHEMA
  let failNext = null;                       // حقن فشل كتابة واحدة

  function norm(sql) { return String(sql || '').replace(/\s+/g, ' ').trim().toLowerCase(); }
  function maxRev() { return records.reduce(function (top, r) { return Math.max(top, r.rev || 0); }, 0); }
  function literalKey(sql) {
    const m = String(sql).match(/key\s*=\s*'([^']*)'/i);
    return m ? m[1] : undefined;
  }

  async function exec(sql, params) {
    const n = norm(sql);
    const p = params || [];

    // فشل مُحقَن (اختبار تحرير مفتاح الحي بعد فشل الحفظ): الكتابة المطابقة تفشل مرة واحدة
    if (failNext && !/^(select|create|alter)/.test(n) && failNext(n, p)) {
      failNext = null;
      throw new Error('فشل كتابة مُحقَن في قاعدة الاختبار: ' + n);
    }

    // المخطط قائم في الذاكرة، وALTER ترقية قاعدة قديمة لا مقابل لها هنا
    if (/^(create table|create index|alter table)/.test(n)) return {};

    // زيادة عدّاد حدّ المحاولات: UPSERT ذرّية تُعيد القيمة الجديدة بـRETURNING
    // بلا قاعدة حقيقية، تُحاكى بقيمة الذاكرة نفسها في اللحظة نفسها. النافذة
    // المنتهية تُصفِّر العدّ وتُجدّد البدء، كما العبارة الحقيقية تمامًا.
    if (n.startsWith('insert into meta') && n.includes('on conflict') && n.endsWith('returning value')) {
      const key = p[0];
      const now = Number(p[1]) || 0;
      const failWindow = Number(p[3]) || 0;
      let parsed = null;
      try { parsed = JSON.parse(meta.get(key) || 'null'); } catch (e) { parsed = null; }
      const expired = !parsed || typeof parsed !== 'object' || now - (Number(parsed.first) || 0) > failWindow;
      const next = expired
        ? { count: 1, first: now }
        : { count: (Number(parsed.count) || 0) + 1, first: Number(parsed.first) || 0 };
      const value = JSON.stringify(next);
      meta.set(key, value);
      return { rows: [{ value: value }], changes: 1 };
    }

    // INSERT [OR IGNORE|OR REPLACE] INTO meta ... [ON CONFLICT(key) DO NOTHING]
    if (/^insert (or (ignore|replace) )?into meta/.test(n)) {
      const literals = [...String(sql).matchAll(/'([^']*)'/g)].map(function (m) { return m[1]; });
      const key = p.length ? p[0] : literals[0];
      const value = p.length ? p[1] : literals[1];
      const keep = meta.has(key) && (n.includes('or ignore') || n.includes('on conflict'));
      if (!keep) meta.set(key, String(value));
      return { changes: keep ? 0 : 1 };
    }

    if (n.startsWith('select value from meta where key')) {
      const key = p.length ? p[0] : literalKey(sql);
      return { rows: meta.has(key) ? [{ value: meta.get(key) }] : [] };
    }

    if (n.startsWith('delete from meta where key')) {
      const key = p.length ? p[0] : literalKey(sql);
      return { changes: meta.delete(key) ? 1 : 0 };
    }

    // حصة الأحياء: عدد مفاتيح district:<name>
    if (n.startsWith('select count(*) as n from meta where key like')) {
      let count = 0;
      for (const key of meta.keys()) if (String(key).indexOf('district:') === 0) count++;
      return { rows: [{ n: count }] };
    }

    // السقف السنوي: عدد طلبات سنة واحدة (بناءً على createdAt أو updatedAt)
    if (n.startsWith("select count(*) as n from records where collection = 'complaints'") &&
        n.includes('substr(coalesce')) {
      const year = String(p[0]);
      let count = 0;
      for (const r of records) {
        if (r.collection !== 'complaints') continue;
        let rec = null;
        try { rec = JSON.parse(r.data); } catch (e) { rec = null; }
        const raw = (rec && (rec.createdAt || rec.updatedAt)) || '';
        if (String(raw).slice(0, 4) === year) count++;
      }
      return { rows: [{ n: count }] };
    }

    // سبب الرفض: قيد واحد لصاحب الحساب (json_extract + ORDER BY timestamp DESC LIMIT 1)
    if (n.startsWith("select data from records where collection = 'audit'") &&
        n.includes("json_extract(data, '$.applicantid')")) {
      const latest = records
        .filter(function (r) { return r.collection === 'audit'; })
        .map(function (r) { try { return JSON.parse(r.data); } catch (e) { return null; } })
        .filter(function (e) {
          return e && e.action === 'mayor_application_rejected' &&
            String(e.applicantId || '') === String(p[0]);
        })
        .sort(function (a, b) {
          return String(b.timestamp || '').localeCompare(String(a.timestamp || ''));
        });
      return { rows: latest.length ? [{ data: JSON.stringify(latest[0]) }] : [] };
    }

    // سجل واحد بمعرّفه: حجز اليوم وقراءة حجز قائم
    if (n.startsWith('select data from records where collection = ? and id = ?')) {
      const row = records.find(function (r) { return r.collection === p[0] && r.id === p[1]; });
      return { rows: row ? [{ data: row.data }] : [] };
    }

    // وجود سجل: جلسة الديمو الحيّة وحجز اليوم القائم
    if (n.startsWith("select 1 as ok from records where collection = 'users' and id = ?")) {
      return { rows: records.some(function (r) { return r.collection === 'users' && r.id === p[0]; }) ? [{ ok: 1 }] : [] };
    }
    if (n.startsWith("select 1 as ok from records where collection = 'complaints' and id = ?")) {
      return { rows: records.some(function (r) { return r.collection === 'complaints' && r.id === p[0]; }) ? [{ ok: 1 }] : [] };
    }

    if (n.startsWith('delete from records where collection = ? and id not like ?')) {
      const prefix = String(p[1] || '').replace(/%$/, '');
      let changes = 0;
      for (let i = records.length - 1; i >= 0; i -= 1) {
        const r = records[i];
        if (r.collection !== p[0] || String(r.id).indexOf(prefix) === 0) continue;
        records.splice(i, 1);
        changes++;
      }
      return { changes: changes };
    }

    if (n.startsWith('delete from records where collection = ? and id = ?')) {
      const at = records.findIndex(function (r) { return r.collection === p[0] && r.id === p[1]; });
      if (at === -1) return { changes: 0 };
      records.splice(at, 1);
      return { changes: 1 };
    }

    if (n.startsWith('select data from records where collection = ?')) {
      return {
        rows: records
          .filter(function (r) { return r.collection === p[0]; })
          .map(function (r) { return { data: r.data }; })
      };
    }

    // UPSERT_RECORD (يكتب إن كان أحدث) وINSERT_RECORD_IGNORE (يتجاهل المكرر)
    // رقم النسخة يتجاوز المنشور في meta.rev تمامًا كـNEXT_REV في الـWorker
    if (/^insert (or ignore )?into records/.test(n)) {
      const published = Number(meta.get('rev') || 0) || 0;
      const row = { collection: p[0], id: p[1], updated_at: p[2], rev: Math.max(maxRev(), published) + 1, data: p[3] };
      const at = records.findIndex(function (r) { return r.collection === row.collection && r.id === row.id; });
      if (at === -1) { records.push(row); return { changes: 1 }; }
      // ON CONFLICT ... WHERE excluded.updated_at >= records.updated_at
      if (n.indexOf('insert or ignore') === 0) return { changes: 0 };
      if (Number(row.updated_at) < Number(records[at].updated_at)) return { changes: 0 };
      records[at] = row;
      return { changes: 1 };
    }

    // ترقية السجلات القديمة: لا وجود لـrev = 0 هنا، فكل كتابة تأخذ MAX(rev) + 1
    if (n.startsWith('update records set rev')) return { changes: 0 };

    // عدّاد الترقيم المرجعي: رفع الحد ثم زيادة ذرّية تُرجع الرقم الجديد
    if (n.startsWith('update meta set value = cast(max(cast(value as integer), ?)')) {
      const key = p[1];
      const floor = Number(p[0]) || 0;
      if (!meta.has(key)) return { changes: 0 };
      meta.set(key, String(Math.max(Number(meta.get(key)) || 0, floor)));
      return { changes: 1 };
    }
    if (n.startsWith('update meta set value = cast(cast(value as integer) + 1 as text)')) {
      const key = p[0];
      if (!meta.has(key)) return { rows: [] };
      const next = (Number(meta.get(key)) || 0) + 1;
      meta.set(key, String(next));
      return { rows: [{ value: String(next) }] };
    }

    // syncRev: يرفع رقم النسخة العام إلى أعلى نسخة في السجلات
    if (n.startsWith('update meta set value')) {
      if (!meta.has('rev')) return { changes: 0 };
      meta.set('rev', String(Math.max(Number(meta.get('rev')) || 1, maxRev())));
      return { changes: 1 };
    }

    throw new Error('عبارة SQL غير محاكاة في قاعدة الاختبار: ' + sql);
  }

  return {
    records: records,        // للقراءة فقط في الفحوص (تأكيد ما كُتب فعلًا)
    meta: meta,
    // يجعل أول كتابة تحقّق الشرط تفشل مرة واحدة: لمحاكاة فشل D1 بعد حجز مفتاح
    failNextWrite(predicate) { failNext = predicate || function () { return true; }; },
    prepare(sql) {
      let params = [];
      const stmt = {
        bind: (...args) => { params = args; return stmt; },
        run: async function () { return { meta: { changes: (await exec(sql, params)).changes || 0 } }; },
        first: async function () { return ((await exec(sql, params)).rows || [])[0] || null; },
        all: async function () { return { results: (await exec(sql, params)).rows || [] }; }
      };
      return stmt;
    },
    batch: async (stmts) => {
      const out = [];
      for (const stmt of stmts) out.push(await stmt.run());
      return out;
    }
  };
}
