#!/usr/bin/env node
// Verifies a release zip against its detached Ed25519 signature using the
// public key embedded in the desktop launcher (src-launcher/src/updater.rs).
// Usage: node scripts/verify-release.mjs <Douyin-Web-Desktop-Portable.zip> <zip.sig>
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';

const [zipPath, sigPath] = process.argv.slice(2);
if (!zipPath || !sigPath) {
  console.error('Usage: node scripts/verify-release.mjs <zip> <zip.sig>');
  process.exit(1);
}

// Must match UPDATER_PUBLIC_KEY_HEX in src-launcher/src/updater.rs.
const PUBLIC_KEY_HEX = '086f5c85231584f9ce9e60ab3724c3ccb4c4bbee68301605b352156c098fde76';
const SPKI_ED25519_PREFIX = '302a300506032b6570032100';

let sig;
try {
  sig = Buffer.from(readFileSync(sigPath, 'utf8').trim(), 'base64');
} catch (err) {
  console.error('Cannot read signature:', err.message);
  process.exit(1);
}
if (sig.length !== 64) {
  console.error('Invalid signature length:', sig.length, '(expected 64 bytes)');
  process.exit(1);
}

const spki = Buffer.concat([
  Buffer.from(SPKI_ED25519_PREFIX, 'hex'),
  Buffer.from(PUBLIC_KEY_HEX, 'hex'),
]);
const publicKey = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
let data;
try {
  data = readFileSync(zipPath);
} catch (err) {
  console.error('Cannot read zip:', err.message);
  process.exit(1);
}

const ok = crypto.verify(null, data, publicKey, sig);
if (!ok) {
  console.error('Signature verification FAILED:', zipPath);
  process.exit(1);
}
console.log('Signature OK:', zipPath);
