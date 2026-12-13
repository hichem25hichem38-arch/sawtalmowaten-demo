'use strict';
const https = require('https');

const targets = [
  { name: 'production', url: 'https://apc-ob-cb73pp.freebuff.site', expected: 404 },
  { name: 'preview', url: 'https://apc-ob-cb73pp-preview.freebuff.site', expected: 200 }
];

function get(url) {
  return new Promise((resolve) => {
    https.get(url, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', () => resolve(0));
  });
}

(async () => {
  let ok = true;
  for (const t of targets) {
    const code = await get(t.url);
    const good = code === t.expected;
    if (!good) ok = false;
    console.log(t.name + ': HTTP ' + code + (good ? ' (OK)' : ' (EXPECTED ' + t.expected + ')'));
  }
  console.log(ok ? 'PUBLISHED_STATE_OK' : 'PUBLISHED_STATE_ALERT');
  process.exit(ok ? 0 : 1);
})();