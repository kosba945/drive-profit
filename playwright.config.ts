import { defineConfig, devices } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEY_FILE = path.join(os.tmpdir(), 'drive-profit-e2e-ephemeral-keys.json');

function ensureEphemeralKeys(): { publicKeyPem: string; privateKeyPem: string } {
  if (fs.existsSync(KEY_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(KEY_FILE, 'utf-8')) as {
        publicKeyPem?: string;
        privateKeyPem?: string;
      };
      if (parsed.publicKeyPem && parsed.privateKeyPem) {
        return { publicKeyPem: parsed.publicKeyPem, privateKeyPem: parsed.privateKeyPem };
      }
    } catch {
      // regenerate below
    }
  }

  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  fs.writeFileSync(
    KEY_FILE,
    JSON.stringify({ publicKeyPem: publicKey, privateKeyPem: privateKey }),
    { mode: 0o600 }
  );
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

const { publicKeyPem } = ensureEphemeralKeys();
// Intentionally pass quoted + escaped-newline PEM to verify frontend PEM parsing end-to-end
const quotedEscapedPublicKey = `"${publicKeyPem.trim().replace(/\n/g, '\\n')}"`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    locale: 'ar-EG',
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: 'npx vite --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      ...process.env,
      VITE_SUPABASE_URL: 'https://qa-isolated.supabase.test',
      VITE_SUPABASE_ANON_KEY: 'qa-isolated-anon-key',
      VITE_LICENSE_PUBLIC_KEY: quotedEscapedPublicKey,
    },
  },
});
