# تدقيق أمان APC-OB (workers/api.js)

## نتائج
- `/api/export`: admin + same-origin.
- demo seed يُرفض خارج وضع العرض (`demoSeedBlocked`).
- تسجيل الدخول: throttling (`recordFailure`/`clearFailures`).
- جلسات `HttpOnly; Secure; SameSite=Lax`.
- `passwordHash` (PBKDF2) لا يُرسل للعميل.

## توصيات
- production غير منشور إلا لزمن قصير.
- WAF Rate Limiting (طبقة إضافية).
- مراجعة secrets في KeePassXC دوريًا.