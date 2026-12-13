# استعادة APC-OB

## الملفات
- `database-export.json`: البيانات (بدون الحسابات).
- `accounts-encrypted.json`: 5 حسابات (AES-256-GCM + scrypt) إذا `includesAccounts=true`.
- `manifest.json`.

## الأسرار (KeePassXC, `E:/Mots de passe.kdbx`)
- `APC-OB_BACKUP_ACCOUNTS_PASSPHRASE`
- `كلمة سر دخول المدير`

قواعد: اقرأ من KeePassXC، لا تلصق سرًا، احذف temp بعد النجاح.

## خطوات
1. `read -rs BACKUP_ACCOUNTS_PASSPHRASE; export BACKUP_ACCOUNTS_PASSPHRASE`
2. `node scripts/test-backup-restore.js backups/apc-ob-production-<timestamp>`
3. تحقق: `RESTORE_EXIT:0`, users=6, complaints=2, citizens=1, Maire login 200 admin.
4. احذف temp وتحقق.

## ملاحظات
- نسخة البيانات وحدها لا تتضمن users.
- passwordHash أُعيد بناؤه من بيانات معروفة.
- Maire id `u-dec3cd2fb1a3449e`, admin.