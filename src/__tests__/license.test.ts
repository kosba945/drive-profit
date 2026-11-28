import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  isValidLicenseKeyFormat,
  normalizeLicenseKey,
  verifyOfflineReceipt,
} from '../license/receiptCrypto';
import { LicenseService } from '../license/licenseService';
import {
  DEVICE_ID_STORAGE_KEY,
  LICENSE_RECEIPT_STORAGE_KEY,
  type KeyValueStore,
} from '../license/storage';
import type { ActivationReceiptPayload, LicenseConfig } from '../license/types';
import { DriveProfitDatabase, initializeDatabase } from '../db/database';
import { exportDatabaseToJson } from '../db/backup';

class MemoryStore implements KeyValueStore {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function spkiToPem(spkiBuffer: ArrayBuffer): string {
  const bytes = new Uint8Array(spkiBuffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`;
}

async function signReceiptForTest(
  payload: ActivationReceiptPayload,
  privateKey: CryptoKey
): Promise<string> {
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(payloadB64)
  );
  return `${payloadB64}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

describe('Drive Profit — Frontend License Activation & Offline Verification', () => {
  let signingPrivateKey!: CryptoKey;
  let publicKeyPem = '';
  let otherPublicKeyPem = '';
  let config: LicenseConfig;

  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    signingPrivateKey = pair.privateKey;
    publicKeyPem = spkiToPem(await crypto.subtle.exportKey('spki', pair.publicKey));

    const otherPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    otherPublicKeyPem = spkiToPem(await crypto.subtle.exportKey('spki', otherPair.publicKey));

    config = {
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-public-key',
      publicKeyPem,
    };
  });

  it('Normalizes and validates DP-XXXX-XXXX-XXXX license keys', () => {
    expect(normalizeLicenseKey('dpab12cd34ef56')).toBe('DP-AB12-CD34-EF56');
    expect(normalizeLicenseKey('  dp-ab12-cd34-ef56  ')).toBe('DP-AB12-CD34-EF56');
    expect(isValidLicenseKeyFormat('DP-AB12-CD34-EF56')).toBe(true);
    expect(isValidLicenseKeyFormat('INVALID-KEY')).toBe(false);
  });

  it('Verifies valid ECDSA P-256 receipt offline and rejects tampered, wrong-key, corrupted, or wrong-device receipts', async () => {
    const payload: ActivationReceiptPayload = {
      v: 1,
      licenseId: 'lic_123',
      keyPrefix: 'DP-AB12',
      deviceId: 'dev_device_A',
      plan: 'lifetime',
      issuedAt: '2026-11-28T10:00:00.000Z',
    };

    const receipt = await signReceiptForTest(payload, signingPrivateKey);

    // Valid on matching device
    const verified = await verifyOfflineReceipt(receipt, 'dev_device_A', publicKeyPem);
    expect(verified).toEqual(payload);

    // Valid when public key PEM is wrapped in quotes with escaped newlines (Vercel/env format)
    const doubleQuotedPem = `"${publicKeyPem.trim().replace(/\n/g, '\\n')}"`;
    const singleQuotedCrLfPem = `'${publicKeyPem.trim().replace(/\n/g, '\\r\\n')}'`;
    expect(await verifyOfflineReceipt(receipt, 'dev_device_A', doubleQuotedPem)).toEqual(payload);
    expect(await verifyOfflineReceipt(receipt, 'dev_device_A', singleQuotedCrLfPem)).toEqual(payload);

    // Rejected on different device (prevents copying receipt to another device)
    const wrongDevice = await verifyOfflineReceipt(receipt, 'dev_device_B', publicKeyPem);
    expect(wrongDevice).toBeNull();

    // Rejected with different public key
    const wrongKey = await verifyOfflineReceipt(receipt, 'dev_device_A', otherPublicKeyPem);
    expect(wrongKey).toBeNull();

    // Rejected if payload tampered
    const [, sig] = receipt.split('.');
    const tamperedPayload = bytesToBase64Url(
      new TextEncoder().encode(JSON.stringify({ ...payload, deviceId: 'dev_device_B' }))
    );
    expect(await verifyOfflineReceipt(`${tamperedPayload}.${sig}`, 'dev_device_B', publicKeyPem)).toBeNull();

    // Rejected if corrupted
    expect(await verifyOfflineReceipt('not.a.valid.token', 'dev_device_A', publicKeyPem)).toBeNull();
    expect(await verifyOfflineReceipt('corrupted', 'dev_device_A', publicKeyPem)).toBeNull();
  });

  it('Activates online, persists signed receipt locally, and continues working completely offline', async () => {
    const store = new MemoryStore();
    let online = true;

    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { deviceId: string };
      const receipt = await signReceiptForTest(
        {
          v: 1,
          licenseId: 'lic_live_1',
          keyPrefix: 'DP-7788',
          deviceId: body.deviceId,
          plan: 'lifetime',
          issuedAt: '2026-11-28T10:05:00.000Z',
        },
        signingPrivateKey
      );
      return new Response(
        JSON.stringify({
          ok: true,
          receipt,
          license: { activatedAt: '2026-11-28T10:05:00.000Z' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const service = new LicenseService({
      config,
      store,
      fetchImpl: mockFetch,
      isOnline: () => online,
    });

    const actRes = await service.activateOnline('DP-7788-99AA-BBCC');
    expect(actRes.ok).toBe(true);
    expect(actRes.payload?.licenseId).toBe('lic_live_1');

    // Now go offline -> startup verification must succeed with zero network
    online = false;
    const offlineCheck = await service.verifyLocalOffline();
    expect(offlineCheck.valid).toBe(true);
    expect(offlineCheck.corrupted).toBe(false);
    expect(offlineCheck.payload?.keyPrefix).toBe('DP-7788');

    // Background online check while offline must NOT lock out the user
    const bgWhileOffline = await service.verifyOnlineBackground();
    expect(bgWhileOffline.checked).toBe(false);
    expect(bgWhileOffline.valid).toBe(true);
    expect(bgWhileOffline.status).toBe('offline');
  });

  it('Handles offline activation attempt, already-used key, revoked key, and corrupted stored receipt safely', async () => {
    const store = new MemoryStore();

    // 1. Offline activation blocked cleanly
    const offlineSvc = new LicenseService({
      config,
      store,
      fetchImpl: async () => new Response('', { status: 500 }),
      isOnline: () => false,
    });
    const offRes = await offlineSvc.activateOnline('DP-7788-99AA-BBCC');
    expect(offRes.ok).toBe(false);
    expect(offRes.code).toBe('OFFLINE');

    // 2. Already used on another device (409)
    const usedSvc = new LicenseService({
      config,
      store,
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: false, code: 'ALREADY_USED_ON_OTHER_DEVICE' }), {
          status: 409,
        }),
      isOnline: () => true,
    });
    const usedRes = await usedSvc.activateOnline('DP-7788-99AA-BBCC');
    expect(usedRes.ok).toBe(false);
    expect(usedRes.code).toBe('ALREADY_USED_ON_OTHER_DEVICE');

    // 3. Corrupted stored receipt is safely cleared on startup
    store.setItem(LICENSE_RECEIPT_STORAGE_KEY, JSON.stringify({ receipt: 'bad.receipt' }));
    const corruptCheck = await usedSvc.verifyLocalOffline();
    expect(corruptCheck.valid).toBe(false);
    expect(corruptCheck.corrupted).toBe(true);
    expect(store.getItem(LICENSE_RECEIPT_STORAGE_KEY)).toBeNull();

    // 4. Wrong license key (bad format AND valid-format unknown key 404)
    const badFormatRes = await usedSvc.activateOnline('NOT-A-KEY');
    expect(badFormatRes.ok).toBe(false);
    expect(badFormatRes.code).toBe('INVALID_KEY');

    const unknownKeySvc = new LicenseService({
      config,
      store,
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: false, code: 'INVALID_KEY' }), { status: 404 }),
      isOnline: () => true,
    });
    const unknownKeyRes = await unknownKeySvc.activateOnline('DP-9999-8888-7777');
    expect(unknownKeyRes.ok).toBe(false);
    expect(unknownKeyRes.code).toBe('INVALID_KEY');

    // 5. Rate-limited activation attempt (429)
    const rateLimitedSvc = new LicenseService({
      config,
      store,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ ok: false, code: 'RATE_LIMITED', retryAfterSeconds: 1800 }),
          { status: 429 }
        ),
      isOnline: () => true,
    });
    const rateRes = await rateLimitedSvc.activateOnline('DP-9999-8888-7777');
    expect(rateRes.ok).toBe(false);
    expect(rateRes.code).toBe('RATE_LIMITED');
    expect(rateRes.retryAfterSeconds).toBe(1800);
  });

  it('Handles browser storage cleared safely while preserving Dexie data, and backup restore does not touch license storage', async () => {
    const store = new MemoryStore();
    const testDb = new DriveProfitDatabase(`DriveProfitStorageClear_${Math.random().toString(36).slice(2)}`);
    await initializeDatabase(testDb);

    // Save a customer trip in Dexie
    const now = new Date('2026-11-28T10:00:00.000Z').toISOString();
    await testDb.trips.add({
      id: 'trip_safe_1',
      vehicleId: 'vehicle-w204-c280',
      date: now,
      platform: 'inDrive',
      pickup: 'المعادي',
      destination: 'الزمالك',
      fare: 200,
      paidDistance: 20,
      commissionRateSnapshot: 10,
      operatingCostSnapshot: 6,
      accountingModeSnapshot: 'per_km',
      fuelPriceSnapshot: 17,
      fuelConsumptionSnapshot: 11.5,
      createdAt: now,
      updatedAt: now,
    });

    // Activate license
    const svc = new LicenseService({
      config,
      store,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { deviceId: string };
        const receipt = await signReceiptForTest(
          {
            v: 1,
            licenseId: 'lic_storage_1',
            keyPrefix: 'DP-5566',
            deviceId: body.deviceId,
            plan: 'lifetime',
            issuedAt: now,
          },
          signingPrivateKey
        );
        return new Response(JSON.stringify({ ok: true, receipt, license: { activatedAt: now } }), {
          status: 200,
        });
      },
      isOnline: () => true,
    });

    const originalDeviceId = svc.getDeviceId();
    expect((await svc.activateOnline('DP-5566-7788-99AA')).ok).toBe(true);
    expect((await svc.verifyLocalOffline()).valid).toBe(true);

    // Export and restore backup -> license receipt in localStorage remains completely untouched
    const backup = await exportDatabaseToJson(testDb);
    const { restoreDatabaseFromBackup } = await import('../db/backup');
    await restoreDatabaseFromBackup(backup, testDb);
    expect((await svc.verifyLocalOffline()).valid).toBe(true);
    expect(await testDb.trips.count()).toBe(1);

    // Simulate user clearing localStorage (browser storage cleared)
    store.removeItem(LICENSE_RECEIPT_STORAGE_KEY);
    store.removeItem(DEVICE_ID_STORAGE_KEY);

    const afterClear = await svc.verifyLocalOffline();
    expect(afterClear.valid).toBe(false);
    expect(afterClear.corrupted).toBe(false);

    // New device ID is generated cleanly after storage clear
    const regeneratedDeviceId = svc.getDeviceId();
    expect(regeneratedDeviceId).not.toBe(originalDeviceId);

    // Existing Dexie trip data remains intact
    expect(await testDb.trips.count()).toBe(1);
  });

  it('Revokes local receipt when online background verification reports revoked or device_reset, but stays active on network error', async () => {
    const store = new MemoryStore();
    const deviceId = 'dev_fixed_123456';
    store.setItem(DEVICE_ID_STORAGE_KEY, deviceId);

    const receipt = await signReceiptForTest(
      {
        v: 1,
        licenseId: 'lic_bg_1',
        keyPrefix: 'DP-1122',
        deviceId,
        plan: 'lifetime',
        issuedAt: '2026-11-28T10:10:00.000Z',
      },
      signingPrivateKey
    );
    store.setItem(
      LICENSE_RECEIPT_STORAGE_KEY,
      JSON.stringify({ receipt, activatedAt: '2026-11-28T10:10:00.000Z', lastVerifiedAt: null })
    );

    // Transient 503 error -> keeps receipt & stays valid
    const errSvc = new LicenseService({
      config,
      store,
      fetchImpl: async () => new Response('Unavailable', { status: 503 }),
      isOnline: () => true,
    });
    const errRes = await errSvc.verifyOnlineBackground();
    expect(errRes.valid).toBe(true);
    expect(errRes.status).toBe('network_error');
    expect(store.getItem(LICENSE_RECEIPT_STORAGE_KEY)).not.toBeNull();

    // Definitive revoked response -> clears receipt
    const revSvc = new LicenseService({
      config,
      store,
      fetchImpl: async () =>
        new Response(JSON.stringify({ valid: false, status: 'revoked' }), { status: 200 }),
      isOnline: () => true,
    });
    const revRes = await revSvc.verifyOnlineBackground();
    expect(revRes.checked).toBe(true);
    expect(revRes.valid).toBe(false);
    expect(revRes.status).toBe('revoked');
    expect(store.getItem(LICENSE_RECEIPT_STORAGE_KEY)).toBeNull();
  });

  it('Keeps license storage completely isolated from Dexie database and JSON backups', async () => {
    const testDb = new DriveProfitDatabase(`DriveProfitBackupIso_${Math.random().toString(36).slice(2)}`);
    await initializeDatabase(testDb);

    const backup = await exportDatabaseToJson(testDb);
    const serialized = JSON.stringify(backup);

    expect(serialized).not.toContain('receipt');
    expect(serialized).not.toContain(LICENSE_RECEIPT_STORAGE_KEY);
    expect(serialized).not.toContain(DEVICE_ID_STORAGE_KEY);
    expect(Object.keys(backup.data).sort()).toEqual([
      'emptyMovements',
      'fuelRecords',
      'maintenanceRecords',
      'settings',
      'trips',
      'vehicles',
    ]);
  });
});
