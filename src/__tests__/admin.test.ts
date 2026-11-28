import { beforeAll, describe, expect, it } from 'vitest';
import {
  AdminAuthError,
  AdminLicenseService,
  type AdminLicenseRecord,
} from '../license/adminService';
import { LicenseService } from '../license/licenseService';
import type { ActivationReceiptPayload, LicenseConfig } from '../license/types';
import type { KeyValueStore } from '../license/storage';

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

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function signReceipt(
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

/**
 * In-memory simulation of the Supabase Edge Functions + PostgreSQL constraints
 * to test end-to-end owner admin + customer activation workflows.
 */
function createMockSupabaseServer(privateKey: CryptoKey) {
  const OWNER_TOKEN = 'jwt_owner_valid';
  const REGULAR_USER_TOKEN = 'jwt_regular_customer';

  interface StoredRow extends AdminLicenseRecord {
    key_hash: string;
  }

  const licenses = new Map<string, StoredRow>();
  let seq = 1;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const authHeader = headers.Authorization || headers.authorization || '';
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    // Supabase Auth sign-in
    if (url.includes('/auth/v1/token')) {
      if (body.email === 'owner@driveprofit.app' && body.password === 'StrongOwnerPass!') {
        return new Response(
          JSON.stringify({
            access_token: OWNER_TOKEN,
            user: { id: 'usr_owner', email: 'owner@driveprofit.app' },
          }),
          { status: 200 }
        );
      }
      if (body.email === 'customer@driveprofit.app' && body.password === 'CustomerPass!') {
        return new Response(
          JSON.stringify({
            access_token: REGULAR_USER_TOKEN,
            user: { id: 'usr_customer', email: 'customer@driveprofit.app' },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error_description: 'Invalid login credentials' }), {
        status: 400,
      });
    }

    if (url.includes('/auth/v1/logout')) {
      return new Response('', { status: 204 });
    }

    // Owner-only admin-licenses Edge Function
    if (url.includes('/functions/v1/admin-licenses')) {
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return new Response(JSON.stringify({ ok: false, code: 'UNAUTHORIZED' }), { status: 401 });
      }
      if (token !== OWNER_TOKEN) {
        return new Response(JSON.stringify({ ok: false, code: 'FORBIDDEN' }), { status: 403 });
      }

      if (body.action === 'list') {
        const list = Array.from(licenses.values()).map(({ key_hash: _h, ...pub }) => pub);
        return new Response(JSON.stringify({ ok: true, licenses: list }), { status: 200 });
      }

      if (body.action === 'generate') {
        const id = `lic_${seq++}`;
        const key = `DP-AA0${seq}-BB1${seq}-CC2${seq}`;
        const keyHash = await sha256Hex(key);
        const now = new Date().toISOString();
        const row: StoredRow = {
          id,
          key_hash: keyHash,
          key_prefix: key.slice(0, 7),
          plan: 'lifetime',
          status: 'active',
          max_devices: 1,
          customer_name: body.customerName ?? null,
          customer_contact: body.customerContact ?? null,
          notes: body.notes ?? null,
          created_at: now,
          revoked_at: null,
          license_activations: [],
        };
        licenses.set(id, row);
        const { key_hash: _h, ...pub } = row;
        return new Response(JSON.stringify({ ok: true, licenseKey: key, license: pub }), {
          status: 200,
        });
      }

      if (body.action === 'update') {
        const row = licenses.get(body.licenseId);
        if (!row) return new Response(JSON.stringify({ ok: false, code: 'NOT_FOUND' }), { status: 404 });
        row.customer_name = body.customerName ?? null;
        row.customer_contact = body.customerContact ?? null;
        row.notes = body.notes ?? null;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (body.action === 'revoke') {
        const row = licenses.get(body.licenseId);
        if (!row) return new Response(JSON.stringify({ ok: false }), { status: 404 });
        row.status = 'revoked';
        row.revoked_at = new Date().toISOString();
        row.license_activations?.forEach((a) => {
          a.is_active = false;
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (body.action === 'restore') {
        const row = licenses.get(body.licenseId);
        if (!row) return new Response(JSON.stringify({ ok: false }), { status: 404 });
        row.status = 'active';
        row.revoked_at = null;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (body.action === 'reset_device') {
        const row = licenses.get(body.licenseId);
        if (!row) return new Response(JSON.stringify({ ok: false }), { status: 404 });
        row.license_activations?.forEach((a) => {
          a.is_active = false;
          a.reset_at = new Date().toISOString();
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    }

    // Customer activate-license Edge Function
    if (url.includes('/functions/v1/activate-license')) {
      const keyHash = await sha256Hex(String(body.licenseKey || ''));
      const row = Array.from(licenses.values()).find((l) => l.key_hash === keyHash);
      if (!row) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_KEY' }), { status: 404 });
      }
      if (row.status === 'revoked') {
        return new Response(JSON.stringify({ ok: false, code: 'LICENSE_REVOKED' }), { status: 403 });
      }
      const active = row.license_activations?.find((a) => a.is_active);
      if (active && active.device_id !== body.deviceId) {
        return new Response(JSON.stringify({ ok: false, code: 'ALREADY_USED_ON_OTHER_DEVICE' }), {
          status: 409,
        });
      }
      const now = new Date().toISOString();
      if (!active) {
        row.license_activations = row.license_activations ?? [];
        row.license_activations.push({
          id: `act_${Date.now()}`,
          device_id: body.deviceId,
          device_label: body.deviceLabel || null,
          activated_at: now,
          last_verified_at: now,
          is_active: true,
          reset_at: null,
        });
      }
      const receipt = await signReceipt(
        {
          v: 1,
          licenseId: row.id,
          keyPrefix: row.key_prefix,
          deviceId: body.deviceId,
          plan: 'lifetime',
          issuedAt: now,
        },
        privateKey
      );
      return new Response(
        JSON.stringify({ ok: true, receipt, license: { activatedAt: now } }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  return { mockFetch, licenses };
}

describe('Drive Profit — Owner-Only Admin License Management (Phase 3)', () => {
  let privateKey!: CryptoKey;
  let publicKeyPem = '';
  let customerConfig: LicenseConfig;

  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    privateKey = pair.privateKey;
    publicKeyPem = spkiToPem(await crypto.subtle.exportKey('spki', pair.publicKey));
    customerConfig = {
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-public-key',
      publicKeyPem,
    };
  });

  it('Blocks unauthorized admin access (missing token, invalid credentials, and non-owner authenticated user)', async () => {
    const { mockFetch } = createMockSupabaseServer(privateKey);
    const adminSvc = new AdminLicenseService({
      config: { supabaseUrl: customerConfig.supabaseUrl, supabaseAnonKey: customerConfig.supabaseAnonKey },
      fetchImpl: mockFetch,
    });

    // Missing token -> UNAUTHORIZED
    await expect(adminSvc.listLicenses('')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    } as Partial<AdminAuthError>);

    // Invalid password -> INVALID_CREDENTIALS
    await expect(adminSvc.signInOwner('owner@driveprofit.app', 'wrong')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    } as Partial<AdminAuthError>);

    // Regular authenticated customer (not in admin_users) -> FORBIDDEN
    await expect(
      adminSvc.signInOwner('customer@driveprofit.app', 'CustomerPass!')
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    } as Partial<AdminAuthError>);
  });

  it('Allows owner to generate lifetime keys (hashed in DB), prevents duplicate activation on another device, and supports device reset + revocation/restoration', async () => {
    const { mockFetch, licenses } = createMockSupabaseServer(privateKey);
    const adminSvc = new AdminLicenseService({
      config: { supabaseUrl: customerConfig.supabaseUrl, supabaseAnonKey: customerConfig.supabaseAnonKey },
      fetchImpl: mockFetch,
    });

    // 1. Owner signs in
    const session = await adminSvc.signInOwner('owner@driveprofit.app', 'StrongOwnerPass!');
    expect(session.email).toBe('owner@driveprofit.app');

    // 2. Generate license key
    const { licenseKey, license } = await adminSvc.generateLicense(session.accessToken, {
      customerName: 'كريم حسن',
      customerContact: '01012345678',
      notes: 'نسخة مرسيدس W204',
    });
    expect(licenseKey).toMatch(/^DP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(license.customer_name).toBe('كريم حسن');
    expect(license.customer_contact).toBe('01012345678');

    // Verify plaintext key is NOT stored in DB (only SHA-256 hash)
    const dbRow = licenses.get(license.id)!;
    expect(dbRow.key_hash).not.toBe(licenseKey);
    expect(dbRow.key_hash).toHaveLength(64);

    // 2b. Owner updates customer info & notes and verifies list reflects changes
    await adminSvc.updateLicense(session.accessToken, license.id, {
      customerName: 'كريم حسن علي',
      customerContact: 'kareem@example.com',
      notes: 'تم التحديث - عميل VIP',
    });
    const listed = await adminSvc.listLicenses(session.accessToken);
    expect(listed).toHaveLength(1);
    expect(listed[0].customer_name).toBe('كريم حسن علي');
    expect(listed[0].customer_contact).toBe('kareem@example.com');
    expect(listed[0].notes).toBe('تم التحديث - عميل VIP');

    // 3. Activate on Device 1 -> succeeds
    const device1Store = new MemoryStore();
    const device1Svc = new LicenseService({
      config: customerConfig,
      store: device1Store,
      fetchImpl: mockFetch,
      isOnline: () => true,
    });
    const act1 = await device1Svc.activateOnline(licenseKey);
    expect(act1.ok).toBe(true);

    // 4. Duplicate activation on Device 2 -> blocked (ALREADY_USED_ON_OTHER_DEVICE)
    const device2Store = new MemoryStore();
    const device2Svc = new LicenseService({
      config: customerConfig,
      store: device2Store,
      fetchImpl: mockFetch,
      isOnline: () => true,
    });
    const act2Blocked = await device2Svc.activateOnline(licenseKey);
    expect(act2Blocked.ok).toBe(false);
    expect(act2Blocked.code).toBe('ALREADY_USED_ON_OTHER_DEVICE');

    // 5. Owner resets device activation -> Device 2 can now activate
    await adminSvc.resetDeviceActivation(session.accessToken, license.id);
    const act2AfterReset = await device2Svc.activateOnline(licenseKey);
    expect(act2AfterReset.ok).toBe(true);

    // 6. Owner revokes license -> further activation is rejected with LICENSE_REVOKED
    await adminSvc.revokeLicense(session.accessToken, license.id);
    const device3Svc = new LicenseService({
      config: customerConfig,
      store: new MemoryStore(),
      fetchImpl: mockFetch,
      isOnline: () => true,
    });
    const actRevoked = await device3Svc.activateOnline(licenseKey);
    expect(actRevoked.ok).toBe(false);
    expect(actRevoked.code).toBe('LICENSE_REVOKED');

    // 7. Owner restores license -> activation works again
    await adminSvc.restoreLicense(session.accessToken, license.id);
    const actRestored = await device3Svc.activateOnline(licenseKey);
    expect(actRestored.ok).toBe(true);
  });
});
