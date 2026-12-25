// Release check: the bundles must not contain a real private key. Base58 strings that merely look
// like WIF are decoded and counted only when they are valid keys.
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';
const b58 = createBase58check(sha256);
let found = 0;
for (const file of ['dist/dash-platform-deploy.mjs', 'dist/action.mjs']) {
  const text = readFileSync(file, 'utf8');
  let candidates = 0;
  for (const m of text.matchAll(/\b[1-9A-HJ-NP-Za-km-z]{51,52}\b/g)) {
    candidates++;
    try {
      const bytes = b58.decode(m[0]);
      if ([0xef, 0xcc, 0x80].includes(bytes[0]) && (bytes.length === 33 || (bytes.length === 34 && bytes[33] === 1))) found++;
    } catch { /* not base58check */ }
  }
  console.log(`${file}: ${candidates} base58 strings of key length, ${found} valid keys`);
}
process.exit(found ? 1 : 0);
