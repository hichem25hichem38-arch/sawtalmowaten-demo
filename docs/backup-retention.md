# خطة retention للنسخ (APC-OB)

## سياسة
- احتفظ بآخر 2 نسخ كاملة في `backups/` (rev14 و rev15).
- أرشف الأقدم في `backups/archive/` (rev12).
- احذف الأرشيف الأقدم من 30 يومًا (يدويًا).
- لا تحذف نسخة قبل التحقق: `node scripts/check-backup-integrity.js <dir>`.

## قواعد
- كل نسخة: `manifest.json` + `database-export.json`.
- `accounts-encrypted.json` فقط إذا `includesAccounts=true`.
- لا أكثر من 2 نسخ في `backups/`.