# إجراء Export / Unpublish / 404 (APC-OB)

## هدف
production منشور لزمن قصير فقط، ثم يُلغى نشره ويُتحقق 404.

## خطوات
1. تحقق preview = 200.
2. انشر production (نافذة قصيرة).
3. صدّر: `GET /api/export` (admin + same-origin) → `backups/apc-ob-production-<timestamp>/database-export.json`.
4. أنشئ/حدّث `accounts-encrypted.json` عند الحاجة.
5. حدّث `manifest.json` (counts, includesAccounts, accountsCount, checksums).
6. ألغِ نشر production.
7. تحقق: production = 404، preview = 200.
8. اختبر الاستعادة محليًا.

## قواعد
- لا تترك production منشورًا.
- لا أسرار في chat/git.