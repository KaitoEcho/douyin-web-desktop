#!/usr/bin/env node
// Signs a release zip with the project's offline Ed25519 key.
// Usage: DWD_SIGNING_KEY=<private-key.pem> node scripts/sign-release.mjs <Douyin-Web-Desktop-Portable.zip>
// The resulting <zip>.sig (base64 of the 64-byte signature) is uploaded as a GitHub Release asset.
import { readFileSync, writeFileSync } from 'node:fs';
import crypto from 'node:crypto';

const zip = process.argv[2];
const keyPath = process.env.DWD_SIGNING_KEY || process.argv[3];
if (!zip || !keyPath) {
  console.error('Usage: DWD_SIGNING_KEY=<private-key.pem> node scripts/sign-release.mjs <zip>');
  process.exit(1);
}
const data = readFileSync(zip);
const privateKey = crypto.createPrivateKey(readFileSync(keyPath));
const sig = crypto.sign(null, data, privateKey);
writeFileSync(zip + '.sig', sig.toString('base64') + '\n');
console.log('Signed:', zip, '->', zip + '.sig', sig.length, 'bytes');
