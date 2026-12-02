import type { BrowserContext, Route } from '@playwright/test';
import { createHash, createPrivateKey, createSign, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ISOLATED_SUPABASE_URL = 'https://qa-isolated.supabase.test';
export const OWNER_EMAIL = 'qa-owner@isolated.test';
export const OWNER_PASSWORD = 'QaOwnerIsolatedPass!2026';
export const REGULAR_USER_EMAIL = 'qa-customer@isolated.test';
export const REGULAR_USER_PASSWORD = 'QaCustomerPass!2026';

const KEY_FILE = path.join(os.tmpdir(), 'drive-profit-e2e-ephemeral-keys.json');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

interface StoredActivation {
  id: string;
  device_id: string;
  device_label: string | null;
  activated_at: string;
  last_verified_at: string;
  is_active: boolean;
  reset_at: string | null;
}

interface StoredLicense {
  id: string;
  key_hash: string;
  key_prefix: string;
  plan: 'lifetime' | 'promotional';
  status: 'active' | 'revoked';
  max_devices: number;
  campaign_id?: string | null;
  expires_at?: string | null;
  customer_name: string | null;
  customer_contact: string | null;
  notes: string | null;
  created_at: string;
  revoked_at: string | null;
  updated_at: string;
  license_activations: StoredActivation[];
}

interface StoredCampaign {
  id: string;
  slug: string;
  name: string;
  code_hash: string;
  max_activations: number;
  activations_count: number;
  expires_at: string;
  is_enabled: boolean;
  created_at: string;
  updated_at: string;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function normalizeKey(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('DP') && cleaned.length === 14) {
    return `DP-${cleaned.slice(2, 6)}-${cleaned.slice(6, 10)}-${cleaned.slice(10, 14)}`;
  }
  return raw.trim().toUpperCase();
}

function generateKey(): string {
  const bytes = randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return `DP-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function loadEphemeralPrivateKeyPem(): string {
  const parsed = JSON.parse(fs.readFileSync(KEY_FILE, 'utf-8')) as { privateKeyPem: string };
  return parsed.privateKeyPem;
}

/**
 * Signs a compact ECDSA P-256 token (IEEE P1363 format matching Web Crypto SubtleCrypto).
 */
function signCompactToken(payload: unknown): string {
  const payloadB64 = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf-8'));
  const privateKey = createPrivateKey(loadEphemeralPrivateKeyPem());
  const signer = createSign('SHA256');
  signer.update(payloadB64);
  signer.end();
  const sigBuf = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${payloadB64}.${toBase64Url(sigBuf)}`;
}

function signReceipt(
  payload:
    | {
        v: 1;
        licenseId: string;
        keyPrefix: string;
        deviceId: string;
        plan: 'lifetime';
        issuedAt: string;
      }
    | {
        v: 1;
        licenseId: string;
        keyPrefix: string;
        deviceId: string;
        plan: 'promotional';
        campaignId: string;
        expiresAt: string;
        issuedAt: string;
      }
): string {
  return signCompactToken(payload);
}

export class IsolatedSupabaseBackend {
  private readonly ownerToken = 'isolated_jwt_owner_token';
  private readonly regularToken = 'isolated_jwt_regular_token';
  private readonly licenses = new Map<string, StoredLicense>();
  private readonly campaigns = new Map<string, StoredCampaign>();
  private readonly campaignClaims = new Map<string, string>(); // `${campaignId}:${deviceId}` -> licenseId
  private activateAttempts = 0;
  private timeSeq = 0;
  private clockOverrideMs: number | null = null;
  public rateLimitThreshold = 5;

  private nowMs(): number {
    return this.clockOverrideMs ?? Date.now();
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  setServerClock(isoOrNull: string | null): void {
    this.clockOverrideMs = isoOrNull ? Date.parse(isoOrNull) : null;
  }

  seedCampaign(opts: {
    code: string;
    slug?: string;
    name?: string;
    maxActivations?: number;
    activationsCount?: number;
    expiresAt?: string;
    isEnabled?: boolean;
  }): StoredCampaign {
    const normalized = opts.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const now = this.nowIso();
    const camp: StoredCampaign = {
      id: randomUUID(),
      slug: opts.slug ?? 'promo-2027-q1',
      name: opts.name ?? 'الحملة الترويجية (400 مستخدم — حتى 2 مارس 2027)',
      code_hash: sha256Hex(normalized),
      max_activations: opts.maxActivations ?? 400,
      activations_count: opts.activationsCount ?? 0,
      expires_at: opts.expiresAt ?? '2027-03-02T21:59:59.000Z',
      is_enabled: opts.isEnabled ?? true,
      created_at: now,
      updated_at: now,
    };
    this.campaigns.set(camp.id, camp);
    return camp;
  }

  getCampaign(id: string): StoredCampaign | undefined {
    return this.campaigns.get(id);
  }

  private buildTimeAttestation(deviceId: string): { serverTime: string; serverTimeToken: string } {
    this.timeSeq += 1;
    const serverTime = this.nowIso();
    const serverTimeToken = signCompactToken({
      v: 1,
      type: 'time_sync',
      deviceId,
      serverTime,
      issuedAt: serverTime,
      nonce: randomBytes(16).toString('hex'),
      seq: this.timeSeq,
    });
    return { serverTime, serverTimeToken };
  }

  seedLicense(opts?: {
    customerName?: string;
    customerContact?: string;
    notes?: string;
    status?: 'active' | 'revoked';
  }): { key: string; record: StoredLicense } {
    const key = generateKey();
    const now = new Date().toISOString();
    const record: StoredLicense = {
      id: randomUUID(),
      key_hash: sha256Hex(key),
      key_prefix: key.slice(0, 7),
      plan: 'lifetime',
      status: opts?.status ?? 'active',
      max_devices: 1,
      customer_name: opts?.customerName ?? 'سائق اختبار',
      customer_contact: opts?.customerContact ?? '01000000000',
      notes: opts?.notes ?? 'ترخيص اختبار معزول',
      created_at: now,
      revoked_at: opts?.status === 'revoked' ? now : null,
      updated_at: now,
      license_activations: [],
    };
    this.licenses.set(record.id, record);
    return { key, record };
  }

  getLicense(id: string): StoredLicense | undefined {
    return this.licenses.get(id);
  }

  revokeDirectly(id: string): void {
    const lic = this.licenses.get(id);
    if (!lic) return;
    const now = new Date().toISOString();
    lic.status = 'revoked';
    lic.revoked_at = now;
    lic.license_activations.forEach((a) => {
      a.is_active = false;
      a.reset_at = now;
    });
  }

  resetDeviceDirectly(id: string): void {
    const lic = this.licenses.get(id);
    if (!lic) return;
    const now = new Date().toISOString();
    lic.license_activations.forEach((a) => {
      a.is_active = false;
      a.reset_at = now;
    });
  }

  async attachToContext(context: BrowserContext): Promise<void> {
    await context.route(`${ISOLATED_SUPABASE_URL}/**`, (route) => this.handleRoute(route));
  }

  private async fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
    await route.fulfill({
      status,
      contentType: 'application/json; charset=utf-8',
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
      body: JSON.stringify(body),
    });
  }

  private async handleRoute(route: Route): Promise<void> {
    const req = route.request();
    const url = req.url();

    if (req.method() === 'OPTIONS') {
      await route.fulfill({
        status: 200,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
        },
        body: 'ok',
      });
      return;
    }

    // Direct REST table access is always denied by RLS
    if (url.includes('/rest/v1/')) {
      await this.fulfillJson(route, 401, { message: 'permission denied for table licenses' });
      return;
    }

    const body = (req.postDataJSON?.() ?? {}) as Record<string, unknown>;

    // Auth sign-in
    if (url.includes('/auth/v1/token')) {
      if (body.email === OWNER_EMAIL && body.password === OWNER_PASSWORD) {
        await this.fulfillJson(route, 200, {
          access_token: this.ownerToken,
          user: { id: randomUUID(), email: OWNER_EMAIL },
        });
        return;
      }
      if (body.email === REGULAR_USER_EMAIL && body.password === REGULAR_USER_PASSWORD) {
        await this.fulfillJson(route, 200, {
          access_token: this.regularToken,
          user: { id: randomUUID(), email: REGULAR_USER_EMAIL },
        });
        return;
      }
      await this.fulfillJson(route, 400, { error_description: 'Invalid login credentials' });
      return;
    }

    if (url.includes('/auth/v1/logout')) {
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    // Edge Function: activate-license
    if (url.includes('/functions/v1/activate-license')) {
      this.activateAttempts += 1;
      if (this.activateAttempts > this.rateLimitThreshold) {
        await this.fulfillJson(route, 429, {
          ok: false,
          code: 'RATE_LIMITED',
          retryAfterSeconds: 1800,
        });
        return;
      }

      const rawInput = String(body.licenseKey ?? '');
      const norm = normalizeKey(rawInput);
      const deviceId = String(body.deviceId ?? '').trim();
      const deviceLabel = String(body.deviceLabel ?? '').trim() || null;

      // Promotional campaign flow
      if (!/^DP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(norm)) {
        const promoNorm = rawInput.trim().toUpperCase();
        if (!/^[A-Z0-9]{4,32}$/.test(promoNorm) || /^DP[A-Z0-9]{12}$/.test(promoNorm)) {
          await this.fulfillJson(route, 400, { ok: false, code: 'INVALID_KEY' });
          return;
        }

        const codeHash = sha256Hex(promoNorm);
        const camp = Array.from(this.campaigns.values()).find((c) => c.code_hash === codeHash);
        if (!camp) {
          await this.fulfillJson(route, 404, { ok: false, code: 'INVALID_KEY' });
          return;
        }

        const claimKey = `${camp.id}:${deviceId}`;
        const existingLicId = this.campaignClaims.get(claimKey);
        const nowMs = this.nowMs();
        const nowIso = new Date(nowMs).toISOString();

        if (existingLicId) {
          const existingLic = this.licenses.get(existingLicId);
          if (!existingLic || existingLic.status === 'revoked') {
            await this.fulfillJson(route, 403, { ok: false, code: 'LICENSE_REVOKED' });
            return;
          }
          if (nowMs > Date.parse(camp.expires_at)) {
            await this.fulfillJson(route, 410, { ok: false, code: 'CAMPAIGN_EXPIRED' });
            return;
          }
          const { serverTime, serverTimeToken } = this.buildTimeAttestation(deviceId);
          const receipt = signReceipt({
            v: 1,
            licenseId: existingLic.id,
            keyPrefix: 'PROMO',
            deviceId,
            plan: 'promotional',
            campaignId: camp.id,
            expiresAt: camp.expires_at,
            issuedAt: serverTime,
          });
          await this.fulfillJson(route, 200, {
            ok: true,
            receipt,
            serverTime,
            serverTimeToken,
            license: {
              licenseId: existingLic.id,
              keyPrefix: 'PROMO',
              plan: 'promotional',
              campaignId: camp.id,
              expiresAt: camp.expires_at,
              activatedAt: existingLic.created_at,
            },
          });
          return;
        }

        if (!camp.is_enabled) {
          await this.fulfillJson(route, 403, { ok: false, code: 'CAMPAIGN_DISABLED' });
          return;
        }
        if (nowMs > Date.parse(camp.expires_at)) {
          await this.fulfillJson(route, 410, { ok: false, code: 'CAMPAIGN_EXPIRED' });
          return;
        }
        if (camp.activations_count >= camp.max_activations) {
          await this.fulfillJson(route, 409, { ok: false, code: 'CAMPAIGN_LIMIT_REACHED' });
          return;
        }

        camp.activations_count += 1;
        camp.updated_at = nowIso;
        const newLicId = randomUUID();
        const promoLic: StoredLicense = {
          id: newLicId,
          key_hash: sha256Hex(`promo:${camp.id}:${newLicId}`),
          key_prefix: 'PROMO',
          plan: 'promotional',
          status: 'active',
          max_devices: 1,
          campaign_id: camp.id,
          expires_at: camp.expires_at,
          customer_name: null,
          customer_contact: null,
          notes: `Campaign: ${camp.slug}`,
          created_at: nowIso,
          revoked_at: null,
          updated_at: nowIso,
          license_activations: [
            {
              id: randomUUID(),
              device_id: deviceId,
              device_label: deviceLabel,
              activated_at: nowIso,
              last_verified_at: nowIso,
              is_active: true,
              reset_at: null,
            },
          ],
        };
        this.licenses.set(newLicId, promoLic);
        this.campaignClaims.set(claimKey, newLicId);

        const { serverTime, serverTimeToken } = this.buildTimeAttestation(deviceId);
        const receipt = signReceipt({
          v: 1,
          licenseId: newLicId,
          keyPrefix: 'PROMO',
          deviceId,
          plan: 'promotional',
          campaignId: camp.id,
          expiresAt: camp.expires_at,
          issuedAt: serverTime,
        });

        await this.fulfillJson(route, 200, {
          ok: true,
          receipt,
          serverTime,
          serverTimeToken,
          license: {
            licenseId: newLicId,
            keyPrefix: 'PROMO',
            plan: 'promotional',
            campaignId: camp.id,
            expiresAt: camp.expires_at,
            activatedAt: nowIso,
          },
        });
        return;
      }

      const keyHash = sha256Hex(norm);
      const lic = Array.from(this.licenses.values()).find((l) => l.key_hash === keyHash);
      if (!lic) {
        await this.fulfillJson(route, 404, { ok: false, code: 'INVALID_KEY' });
        return;
      }
      if (lic.status === 'revoked') {
        await this.fulfillJson(route, 403, { ok: false, code: 'LICENSE_REVOKED' });
        return;
      }

      const active = lic.license_activations.find((a) => a.is_active);
      if (active && active.device_id !== deviceId) {
        await this.fulfillJson(route, 409, { ok: false, code: 'ALREADY_USED_ON_OTHER_DEVICE' });
        return;
      }

      const nowIso = new Date().toISOString();
      if (active) {
        active.last_verified_at = nowIso;
      } else {
        lic.license_activations.push({
          id: randomUUID(),
          device_id: deviceId,
          device_label: deviceLabel,
          activated_at: nowIso,
          last_verified_at: nowIso,
          is_active: true,
          reset_at: null,
        });
      }

      const receipt = signReceipt({
        v: 1,
        licenseId: lic.id,
        keyPrefix: lic.key_prefix,
        deviceId,
        plan: 'lifetime',
        issuedAt: nowIso,
      });

      await this.fulfillJson(route, 200, {
        ok: true,
        receipt,
        license: {
          licenseId: lic.id,
          keyPrefix: lic.key_prefix,
          plan: 'lifetime',
          activatedAt: active?.activated_at ?? nowIso,
        },
      });
      return;
    }

    // Edge Function: verify-license
    if (url.includes('/functions/v1/verify-license')) {
      const receipt = String(body.receipt ?? '');
      const deviceId = String(body.deviceId ?? '');
      const parts = receipt.split('.');
      if (parts.length !== 2) {
        await this.fulfillJson(route, 401, { valid: false, status: 'invalid' });
        return;
      }
      try {
        const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8')) as {
          licenseId: string;
          deviceId: string;
          keyPrefix: string;
          plan: 'lifetime' | 'promotional';
          expiresAt?: string;
        };
        if (payload.deviceId !== deviceId) {
          await this.fulfillJson(route, 401, { valid: false, status: 'invalid' });
          return;
        }
        const lic = this.licenses.get(payload.licenseId);
        if (!lic || lic.key_prefix !== payload.keyPrefix || lic.plan !== payload.plan) {
          await this.fulfillJson(route, 404, { valid: false, status: 'invalid' });
          return;
        }

        if (lic.plan === 'promotional') {
          const { serverTime, serverTimeToken } = this.buildTimeAttestation(deviceId);
          if (lic.status === 'revoked') {
            await this.fulfillJson(route, 200, {
              valid: false,
              status: 'revoked',
              serverTime,
              serverTimeToken,
            });
            return;
          }
          if (!lic.expires_at || this.nowMs() > Date.parse(lic.expires_at)) {
            await this.fulfillJson(route, 200, {
              valid: false,
              status: 'expired',
              expiresAt: lic.expires_at,
              serverTime,
              serverTimeToken,
            });
            return;
          }
          const active = lic.license_activations.find(
            (a) => a.device_id === deviceId && a.is_active
          );
          if (!active) {
            await this.fulfillJson(route, 200, {
              valid: false,
              status: 'device_reset',
              serverTime,
              serverTimeToken,
            });
            return;
          }
          active.last_verified_at = serverTime;
          await this.fulfillJson(route, 200, {
            valid: true,
            status: 'active',
            verifiedAt: serverTime,
            serverTime,
            serverTimeToken,
            plan: 'promotional',
            keyPrefix: lic.key_prefix,
            expiresAt: lic.expires_at,
          });
          return;
        }

        if (lic.status === 'revoked') {
          await this.fulfillJson(route, 200, { valid: false, status: 'revoked' });
          return;
        }
        const active = lic.license_activations.find(
          (a) => a.device_id === deviceId && a.is_active
        );
        if (!active) {
          await this.fulfillJson(route, 200, { valid: false, status: 'device_reset' });
          return;
        }
        const nowIso = new Date().toISOString();
        active.last_verified_at = nowIso;
        await this.fulfillJson(route, 200, {
          valid: true,
          status: 'active',
          verifiedAt: nowIso,
          plan: 'lifetime',
          keyPrefix: lic.key_prefix,
        });
      } catch {
        await this.fulfillJson(route, 401, { valid: false, status: 'invalid' });
      }
      return;
    }

    // Edge Function: admin-licenses
    if (url.includes('/functions/v1/admin-licenses')) {
      const auth = req.headers()['authorization'] ?? '';
      const token = auth.replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        await this.fulfillJson(route, 401, { ok: false, code: 'UNAUTHORIZED' });
        return;
      }
      if (token !== this.ownerToken) {
        await this.fulfillJson(route, 403, { ok: false, code: 'FORBIDDEN' });
        return;
      }

      const action = String(body.action ?? '');
      if (action === 'list') {
        const planFilter = (body.planFilter as string | undefined) ?? 'lifetime';
        const list = Array.from(this.licenses.values())
          .filter((l) => planFilter === 'all' || l.plan === planFilter)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .map(({ key_hash: _h, ...pub }) => pub);
        await this.fulfillJson(route, 200, { ok: true, licenses: list });
        return;
      }

      if (action === 'list_campaigns') {
        const nowMs = this.nowMs();
        const list = Array.from(this.campaigns.values()).map(({ code_hash: _h, ...c }) => ({
          ...c,
          remaining_slots: Math.max(0, c.max_activations - c.activations_count),
          is_expired: nowMs > Date.parse(c.expires_at),
        }));
        await this.fulfillJson(route, 200, { ok: true, campaigns: list });
        return;
      }

      if (action === 'toggle_campaign') {
        const camp = this.campaigns.get(String(body.campaignId ?? ''));
        if (!camp || typeof body.isEnabled !== 'boolean') {
          await this.fulfillJson(route, 400, { ok: false, code: 'INVALID_REQUEST' });
          return;
        }
        camp.is_enabled = body.isEnabled;
        camp.updated_at = this.nowIso();
        const { code_hash: _h, ...safe } = camp;
        await this.fulfillJson(route, 200, {
          ok: true,
          campaign: {
            ...safe,
            remaining_slots: Math.max(0, camp.max_activations - camp.activations_count),
            is_expired: this.nowMs() > Date.parse(camp.expires_at),
          },
        });
        return;
      }

      if (action === 'list_campaign_activations') {
        const cid = String(body.campaignId ?? '');
        const list = Array.from(this.licenses.values())
          .filter((l) => l.plan === 'promotional' && l.campaign_id === cid)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .map(({ key_hash: _h, ...pub }) => pub);
        await this.fulfillJson(route, 200, { ok: true, activations: list });
        return;
      }

      if (action === 'generate') {
        const { key, record } = this.seedLicense({
          customerName: typeof body.customerName === 'string' ? body.customerName : undefined,
          customerContact: typeof body.customerContact === 'string' ? body.customerContact : undefined,
          notes: typeof body.notes === 'string' ? body.notes : undefined,
        });
        const { key_hash: _h, ...pub } = record;
        await this.fulfillJson(route, 200, { ok: true, licenseKey: key, license: pub });
        return;
      }

      const licId = String(body.licenseId ?? '');
      const lic = this.licenses.get(licId);
      if (!lic) {
        await this.fulfillJson(route, 404, { ok: false, code: 'NOT_FOUND' });
        return;
      }

      if (action === 'update') {
        lic.customer_name = typeof body.customerName === 'string' ? body.customerName : null;
        lic.customer_contact = typeof body.customerContact === 'string' ? body.customerContact : null;
        lic.notes = typeof body.notes === 'string' ? body.notes : null;
        lic.updated_at = new Date().toISOString();
        await this.fulfillJson(route, 200, { ok: true });
        return;
      }

      if (action === 'revoke') {
        this.revokeDirectly(licId);
        await this.fulfillJson(route, 200, { ok: true });
        return;
      }

      if (action === 'restore') {
        if (lic.plan === 'promotional') {
          await this.fulfillJson(route, 400, { ok: false, code: 'PROMO_RESTORE_NOT_SUPPORTED' });
          return;
        }
        lic.status = 'active';
        lic.revoked_at = null;
        await this.fulfillJson(route, 200, { ok: true });
        return;
      }

      if (action === 'reset_device') {
        if (lic.plan === 'promotional') {
          await this.fulfillJson(route, 400, { ok: false, code: 'PROMO_RESET_NOT_SUPPORTED' });
          return;
        }
        this.resetDeviceDirectly(licId);
        await this.fulfillJson(route, 200, { ok: true });
        return;
      }

      await this.fulfillJson(route, 400, { ok: false, code: 'UNKNOWN_ACTION' });
      return;
    }

    await this.fulfillJson(route, 404, { ok: false });
  }
}
