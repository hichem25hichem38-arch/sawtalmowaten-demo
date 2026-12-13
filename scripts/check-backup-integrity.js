'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const backupDir = process.argv[2];
if (!backupDir) {
  console.error('Usage: node scripts/check-backup-integrity.js <backup-dir>');
  process.exit(2);
}
const root = path.resolve(backupDir);
const manifestPath = path.join(root, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('Missing manifest.json');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const required = new Set(['database-export.json']);
if (manifest.includesAccounts === true) {
  required.add(manifest.accountsFile || 'accounts-encrypted.json');
}

let ok = true;
for (const f of required) {
  if (!fs.existsSync(path.join(root, f))) {
    console.error('Missing file: ' + f);
    ok = false;
  }
}

if (manifest.checksums && typeof manifest.checksums === 'object') {
  for (const [file, expected] of Object.entries(manifest.checksums)) {
    const p = path.join(root, file);
    if (!fs.existsSync(p)) {
      console.error('Checksum target missing: ' + file);
      ok = false;
      continue;
    }
    const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    const want = String(expected).replace(/^sha256:/, '');
    if (h !== want) {
      console.error('Checksum mismatch: ' + file);
      ok = false;
    } else {
      console.log('OK checksum: ' + file);
    }
  }
} else {
  console.warn('No checksums in manifest');
}

const exportPath = path.join(root, 'database-export.json');
if (fs.existsSync(exportPath) && manifest.counts && typeof manifest.counts === 'object') {
  const data = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
  if (data.counts && typeof data.counts === 'object') {
    for (const [key, value] of Object.entries(manifest.counts)) {
      if (data.counts[key] !== value) {
        console.error('Count mismatch: ' + key);
        ok = false;
      }
    }
  }
}

if (manifest.includesAccounts === true && typeof manifest.accountsCount !== 'number') {
  console.error('Manifest accountsCount is missing');
  ok = false;
}

console.log(ok ? 'BACKUP_INTEGRITY_OK' : 'BACKUP_INTEGRITY_FAILED');
process.exit(ok ? 0 : 1);