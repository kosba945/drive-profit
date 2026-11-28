#!/usr/bin/env node
/**
 * Generates an ECDSA P-256 keypair locally for Drive Profit offline license receipt signing.
 * Run: node supabase/scripts/generate-signing-keys.mjs
 *
 * - Store PRIVATE key ONLY in Supabase Edge Function Secrets (LICENSE_SIGNING_PRIVATE_KEY).
 * - Store PUBLIC key in Supabase Secrets (LICENSE_SIGNING_PUBLIC_KEY) and frontend VITE_LICENSE_PUBLIC_KEY.
 */
import { generateKeyPairSync } from 'node:crypto';

const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1', // P-256
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const singleLinePrivate = privateKey.trim().replace(/\n/g, '\\n');
const singleLinePublic = publicKey.trim().replace(/\n/g, '\\n');

console.log('=== 1. SUPABASE EDGE FUNCTION SECRETS (KEEP PRIVATE KEY SECRET!) ===\n');
console.log(`LICENSE_SIGNING_PRIVATE_KEY="${singleLinePrivate}"\n`);
console.log(`LICENSE_SIGNING_PUBLIC_KEY="${singleLinePublic}"\n`);
console.log('=== 2. FRONTEND .env.local (PUBLIC KEY ONLY — SAFE FOR CLIENT) ===\n');
console.log(`VITE_LICENSE_PUBLIC_KEY="${singleLinePublic}"\n`);
