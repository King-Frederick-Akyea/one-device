// Generates home-screen icons for the phone web app (full-bleed for iOS masking).
const fs = require('fs'); const path = require('path');
const { mark } = require('../src/main/icon');
for (const s of [180, 512]) fs.writeFileSync(path.join(__dirname, '..', 'src', 'web', `mark-${s}.png`), mark(s, { full: true }));
console.log('icons written');
