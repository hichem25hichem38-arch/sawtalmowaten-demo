/* يحوّل workers/api.js إلى وحدة Worker قابلة للنشر:
   workerd يرفض أي تصدير مسمّى ليس دالة/معالجًا (`Incorrect type for map entry`)،
   فيبقى `export default` وحده. التصديرات المسمّاة للفحوص وNode فقط ولا تُستعمل
   داخل الملف، فإسقاطها كافٍ. أي تصدير يفلت من النمطين يُفشل البناء صراحةً. */
'use strict';

const EXPORT_BLOCK = /^export\s*\{[^}]*\}\s*;?$/gm;
const EXPORT_KEYWORD = /^export\s+(?=(?:const|let|var|function|async|class)\b)/gm;

function toWorkerModule(source) {
  const out = source.replace(EXPORT_BLOCK, '').replace(EXPORT_KEYWORD, '');
  const leftover = out.match(/^export\s+(?!default)[^\n]*/m);
  if (leftover) throw new Error('تصدير مسمّى لم تُسقطه التحويلة: ' + leftover[0].slice(0, 80));
  return out;
}

module.exports = { toWorkerModule };
