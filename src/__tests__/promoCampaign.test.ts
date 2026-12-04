import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { normalizeCustomerName, normalizeEgyptianPhone } from '../license/phone';
import {
  isValidPromoCodeFormat,
  normalizeActivationInput,
  normalizePromoCode,
  verifyOfflineReceipt,
  verifyServerTimeAttestation,
} from '../license/receiptCrypto';
import { LicenseService, shouldTriggerStartupOnlineVerify } from '../license/licenseService';
import { AdminAuthError, AdminLicenseService } from '../license/adminService';
import {
  CLOCK_HWM_STORAGE_KEY,
  DEVICE_ID_STORAGE_KEY,
  LICENSE_RECEIPT_STORAGE_KEY,
  applyVerifiedTimeAttestation,
  emptyClockState,
  loadClockStateSync,
  type ClockMirrorStore,
  type KeyValueStore,
} from '../license/storage';
import type {
  ActivationReceiptPayload,
  LicenseConfig,
  PromotionalReceiptPayload,
  ServerTimeAttestationPayload,
  StoredClockState,
} from '../license/types';
import { DriveProfitDatabase, initializeDatabase, DEFAULT_VEHICLE_ID } from '../db/database';
import { sanitizeCsvFormulaCell } from '../utils/csvExport';

// March 2, 2027 11:59:59 PM Africa/Cairo (UTC+2 EET)
const CAMPAIGN_EXPIRES_AT = '2027-03-02T21:59:59.000Z';
const TEST_PROMO_CODE = 'PROMO90TEST'; // Synthetic test code (never production code)
const VALID_PROMO_OPTS = {
  customerName: 'عميل حملة تجريبي',
  customerPhone: '+201012345678',
} as const;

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

class MemoryClockMirror implements ClockMirrorStore {
  state: StoredClockState | null = null;
  async read(): Promise<StoredClockState | null> {
    return this.state ? { ...this.state, seenNonces: [...this.state.seenNonces] } : null;
  }
  async write(state: StoredClockState): Promise<void> {
    this.state = { ...state, seenNonces: [...state.seenNonces] };
  }
}

function base64UrlDecodeUtf8(b64url: string): string {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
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

async function signCompactToken(payload: unknown, privateKey: CryptoKey): Promise<string> {
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(payloadB64)
  );
  return `${payloadB64}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

type FailureStep =
  | 'none'
  | 'preflight_signing_key'
  | 'update_campaign'
  | 'insert_license'
  | 'insert_activation'
  | 'insert_claim'
  | 'insert_audit'
  | 'pre_commit_expiry_guard';

interface SimulatedCampaign {
  id: string;
  slug: string;
  name: string;
  code_hash: string;
  max_activations: number;
  activations_count: number;
  expires_at: string;
  is_enabled: boolean;
}

interface SimulatedLicenseRow {
  id: string;
  key_hash: string;
  key_prefix: string;
  plan: 'lifetime' | 'promotional';
  status: 'active' | 'revoked';
  campaign_id: string | null;
  expires_at: string | null;
  device_id: string | null;
  is_active_binding: boolean;
}

/**
 * Faithfully simulates the PostgreSQL `claim_promotional_license()` RPC's FOR UPDATE row lock,
 * post-lock `clock_timestamp()` semantics, atomic rollback on failure at any step,
 * monotonic sequence, audit logging, and Edge Function handlers.
 */
function createPromoBackendSimulator(privateKey: CryptoKey, initialCodeHash: string) {
  const OWNER_TOKEN = 'jwt_owner_promo_test';
  const NON_OWNER_TOKEN = 'jwt_customer_promo_test';

  let currentClockMs = Date.parse('2026-12-10T10:00:00.000Z');
  let attestationSeq = 0;
  let licenseCounter = 0;
  let lockHoldDelayMs = 0;
  let advanceClockDuringLockMs = 0;
  let failAtStep: FailureStep = 'none';

  const campaign: SimulatedCampaign = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    slug: 'promo-2027-q1',
    name: 'الحملة الترويجية (400 مستخدم)',
    code_hash: initialCodeHash,
    max_activations: 400,
    activations_count: 0,
    expires_at: CAMPAIGN_EXPIRES_AT,
    is_enabled: true,
  };

  const licenses = new Map<string, SimulatedLicenseRow>();
  const claimsByDevice = new Map<string, { campaignId: string; licenseId: string; deviceId: string }>();
  const campaignAuditLogs: Array<{ event_type: string; metadata: Record<string, unknown> }> = [];
  const licenseAuditLogs: Array<{ license_id: string; event_type: string; metadata: Record<string, unknown> }> = [];

  // Async FIFO mutex modeling PostgreSQL `SELECT ... FOR UPDATE` on promotional_campaigns row
  let lockChain: Promise<void> = Promise.resolve();
  async function withCampaignRowLock<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = lockChain;
    lockChain = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function nextAttestationMeta() {
    attestationSeq += 1;
    return { seq: attestationSeq, serverTimeIso: new Date(currentClockMs).toISOString() };
  }

  async function issueTimeToken(deviceId: string, seq: number, serverTimeIso: string) {
    const payload: ServerTimeAttestationPayload = {
      v: 1,
      type: 'time_sync',
      deviceId,
      serverTime: serverTimeIso,
      issuedAt: serverTimeIso,
      nonce: `nonce_${seq}_${Math.random().toString(16).slice(2, 12)}`,
      seq,
    };
    return await signCompactToken(payload, privateKey);
  }

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const authHeader = headers.Authorization || headers.authorization || '';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    if (url.includes('/functions/v1/activate-license')) {
      const rawKey = String(body.licenseKey ?? '');
      const deviceId = String(body.deviceId ?? '').trim();

      if (!deviceId || deviceId.length < 8 || deviceId.length > 128) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_REQUEST' }), { status: 400 });
      }

      if (failAtStep === 'preflight_signing_key') {
        return new Response(JSON.stringify({ ok: false, code: 'SERVER_MISCONFIGURED' }), { status: 500 });
      }

      // Lifetime key path (isolated)
      if (/^DP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(rawKey)) {
        const keyHash = await sha256Hex(rawKey);
        const lic = Array.from(licenses.values()).find(
          (l) => l.plan === 'lifetime' && l.key_hash === keyHash
        );
        if (!lic) {
          return new Response(JSON.stringify({ ok: false, code: 'INVALID_KEY' }), { status: 404 });
        }
        if (lic.status === 'revoked') {
          return new Response(JSON.stringify({ ok: false, code: 'LICENSE_REVOKED' }), { status: 403 });
        }
        if (lic.is_active_binding && lic.device_id !== deviceId) {
          return new Response(JSON.stringify({ ok: false, code: 'ALREADY_USED_ON_OTHER_DEVICE' }), {
            status: 409,
          });
        }
        lic.device_id = deviceId;
        lic.is_active_binding = true;
        const issuedAt = new Date(currentClockMs).toISOString();
        const receipt = await signCompactToken(
          {
            v: 1,
            licenseId: lic.id,
            keyPrefix: lic.key_prefix,
            deviceId,
            plan: 'lifetime',
            issuedAt,
          } satisfies ActivationReceiptPayload,
          privateKey
        );
        return new Response(
          JSON.stringify({ ok: true, receipt, license: { licenseId: lic.id, plan: 'lifetime', activatedAt: issuedAt } }),
          { status: 200 }
        );
      }

      // Promotional path (atomic under FOR UPDATE lock)
      const normPromo = normalizePromoCode(rawKey);
      if (!isValidPromoCodeFormat(normPromo)) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_KEY' }), { status: 400 });
      }
      const normName = normalizeCustomerName(body.customerName);
      if (!normName) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_NAME' }), { status: 400 });
      }
      const normPhone = normalizeEgyptianPhone(body.customerPhone);
      if (!normPhone) {
        return new Response(JSON.stringify({ ok: false, code: 'INVALID_PHONE' }), { status: 400 });
      }

      const codeHash = await sha256Hex(normPromo);

      const rpcResult = await withCampaignRowLock(async () => {
        // Post-lock clock_timestamp()
        const postLockNowMs = currentClockMs;
        if (lockHoldDelayMs > 0) {
          await new Promise((r) => setTimeout(r, lockHoldDelayMs));
        }

        if (codeHash !== campaign.code_hash) {
          return { status: 404, body: { ok: false, code: 'INVALID_KEY' } };
        }

        // Snapshot state for atomic transaction rollback simulation
        const prevCount = campaign.activations_count;
        const prevLicIds = new Set(licenses.keys());
        const prevClaimKeys = new Set(claimsByDevice.keys());
        const prevCampAudits = campaignAuditLogs.length;
        const prevLicAudits = licenseAuditLogs.length;

        const rollback = () => {
          campaign.activations_count = prevCount;
          for (const k of Array.from(licenses.keys())) {
            if (!prevLicIds.has(k)) licenses.delete(k);
          }
          for (const k of Array.from(claimsByDevice.keys())) {
            if (!prevClaimKeys.has(k)) claimsByDevice.delete(k);
          }
          campaignAuditLogs.length = prevCampAudits;
          licenseAuditLogs.length = prevLicAudits;
        };

        const existingClaim = claimsByDevice.get(deviceId);
        if (existingClaim && existingClaim.campaignId === campaign.id) {
          const existingLic = licenses.get(existingClaim.licenseId);
          if (!existingLic || existingLic.status === 'revoked') {
            campaignAuditLogs.push({ event_type: 'claim_denied', metadata: { reason: 'revoked' } });
            return { status: 403, body: { ok: false, code: 'LICENSE_REVOKED' } };
          }
          if (postLockNowMs > Date.parse(campaign.expires_at)) {
            campaignAuditLogs.push({ event_type: 'claim_denied', metadata: { reason: 'expired' } });
            return { status: 410, body: { ok: false, code: 'CAMPAIGN_EXPIRED' } };
          }
          const { seq, serverTimeIso } = nextAttestationMeta();
          campaignAuditLogs.push({ event_type: 'claim_idempotent', metadata: { campaignSlug: campaign.slug } });
          return {
            status: 200,
            issued: {
              licenseId: existingLic.id,
              keyPrefix: 'PROMO',
              campaignId: campaign.id,
              expiresAt: campaign.expires_at,
              serverTimeIso,
              seq,
            },
          };
        }

        if (!campaign.is_enabled) {
          campaignAuditLogs.push({ event_type: 'claim_denied', metadata: { reason: 'disabled' } });
          return { status: 403, body: { ok: false, code: 'CAMPAIGN_DISABLED' } };
        }

        if (postLockNowMs > Date.parse(campaign.expires_at)) {
          campaignAuditLogs.push({ event_type: 'claim_denied', metadata: { reason: 'expired' } });
          return { status: 410, body: { ok: false, code: 'CAMPAIGN_EXPIRED' } };
        }

        if (campaign.activations_count >= campaign.max_activations) {
          campaignAuditLogs.push({ event_type: 'claim_denied', metadata: { reason: 'limit_reached' } });
          return { status: 409, body: { ok: false, code: 'CAMPAIGN_LIMIT_REACHED' } };
        }

        try {
          // Exact issuance point: check clock_timestamp() <= expires_at right on slot UPDATE
          const issueNowMs = currentClockMs;
          if (issueNowMs > Date.parse(campaign.expires_at)) {
            campaignAuditLogs.push({ event_type: 'claim_denied', metadata: { reason: 'expired_at_issue' } });
            return { status: 410, body: { ok: false, code: 'CAMPAIGN_EXPIRED' } };
          }
          if (failAtStep === 'update_campaign') throw new Error('simulated update_campaign failure');
          campaign.activations_count += 1;
          const slot = campaign.activations_count;

          licenseCounter += 1;
          const newLicId = `10000000-0000-4000-8000-${String(licenseCounter).padStart(12, '0')}`;
          if (failAtStep === 'insert_license') throw new Error('simulated insert_license failure');
          const synthHash = await sha256Hex(`promo:${campaign.id}:${newLicId}`);
          licenses.set(newLicId, {
            id: newLicId,
            key_hash: synthHash,
            key_prefix: 'PROMO',
            plan: 'promotional',
            status: 'active',
            campaign_id: campaign.id,
            expires_at: campaign.expires_at,
            device_id: null,
            is_active_binding: false,
          });

          if (failAtStep === 'insert_activation') throw new Error('simulated insert_activation failure');
          const row = licenses.get(newLicId)!;
          row.device_id = deviceId;
          row.is_active_binding = true;

          if (failAtStep === 'insert_claim') throw new Error('simulated insert_claim failure');
          claimsByDevice.set(deviceId, { campaignId: campaign.id, licenseId: newLicId, deviceId });

          if (failAtStep === 'insert_audit') throw new Error('simulated insert_audit failure');
          licenseAuditLogs.push({
            license_id: newLicId,
            event_type: 'activated',
            metadata: { plan: 'promotional', campaignId: campaign.id, campaignSlug: campaign.slug, slot },
          });
          campaignAuditLogs.push({
            event_type: 'claim_succeeded',
            metadata: { campaignSlug: campaign.slug, slot },
          });

          // Simulate wall clock advancing during lock hold (tests lock-wait boundary crossing)
          if (advanceClockDuringLockMs > 0) {
            currentClockMs += advanceClockDuringLockMs;
          }

          // Final pre-commit expiration boundary guard
          if (failAtStep === 'pre_commit_expiry_guard' || currentClockMs > Date.parse(campaign.expires_at)) {
            rollback();
            campaignAuditLogs.push({ event_type: 'claim_denied', metadata: { reason: 'expired_pre_commit' } });
            return { status: 410, body: { ok: false, code: 'CAMPAIGN_EXPIRED' } };
          }

          const { seq, serverTimeIso } = nextAttestationMeta();
          return {
            status: 200,
            issued: {
              licenseId: newLicId,
              keyPrefix: 'PROMO',
              campaignId: campaign.id,
              expiresAt: campaign.expires_at,
              serverTimeIso,
              seq,
            },
          };
        } catch {
          rollback();
          return { status: 500, body: { ok: false, code: 'SERVER_ERROR' } };
        }
      });

      if (!rpcResult.issued) {
        return new Response(JSON.stringify(rpcResult.body), { status: rpcResult.status });
      }

      const issued = rpcResult.issued;
      const receipt = await signCompactToken(
        {
          v: 1,
          licenseId: issued.licenseId,
          keyPrefix: issued.keyPrefix,
          deviceId,
          plan: 'promotional',
          campaignId: issued.campaignId,
          expiresAt: issued.expiresAt,
          issuedAt: issued.serverTimeIso,
        } satisfies PromotionalReceiptPayload,
        privateKey
      );
      const serverTimeToken = await issueTimeToken(deviceId, issued.seq, issued.serverTimeIso);

      return new Response(
        JSON.stringify({
          ok: true,
          receipt,
          serverTime: issued.serverTimeIso,
          serverTimeToken,
          license: {
            licenseId: issued.licenseId,
            keyPrefix: issued.keyPrefix,
            plan: 'promotional',
            campaignId: issued.campaignId,
            expiresAt: issued.expiresAt,
            activatedAt: issued.serverTimeIso,
          },
        }),
        { status: 200 }
      );
    }

    if (url.includes('/functions/v1/verify-license')) {
      const receipt = String(body.receipt ?? '');
      const deviceId = String(body.deviceId ?? '');
      const parts = receipt.split('.');
      if (parts.length !== 2) {
        return new Response(JSON.stringify({ valid: false, status: 'invalid' }), { status: 401 });
      }
      const payload = JSON.parse(
        base64UrlDecodeUtf8(parts[0])
      ) as ActivationReceiptPayload;
      if (payload.deviceId !== deviceId) {
        return new Response(JSON.stringify({ valid: false, status: 'invalid' }), { status: 401 });
      }
      const lic = licenses.get(payload.licenseId);
      if (!lic || lic.plan !== payload.plan) {
        return new Response(JSON.stringify({ valid: false, status: 'invalid' }), { status: 404 });
      }

      if (lic.plan === 'lifetime') {
        if (lic.status === 'revoked') {
          return new Response(JSON.stringify({ valid: false, status: 'revoked' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            valid: true,
            status: 'active',
            verifiedAt: new Date(currentClockMs).toISOString(),
            plan: 'lifetime',
            keyPrefix: lic.key_prefix,
          }),
          { status: 200 }
        );
      }

      const { seq, serverTimeIso } = nextAttestationMeta();
      const serverTimeToken = await issueTimeToken(deviceId, seq, serverTimeIso);

      if (lic.status === 'revoked') {
        return new Response(
          JSON.stringify({ valid: false, status: 'revoked', serverTime: serverTimeIso, serverTimeToken }),
          { status: 200 }
        );
      }

      if (!lic.expires_at || currentClockMs > Date.parse(lic.expires_at)) {
        return new Response(
          JSON.stringify({
            valid: false,
            status: 'expired',
            expiresAt: lic.expires_at,
            serverTime: serverTimeIso,
            serverTimeToken,
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          valid: true,
          status: 'active',
          verifiedAt: serverTimeIso,
          serverTime: serverTimeIso,
          serverTimeToken,
          plan: 'promotional',
          expiresAt: lic.expires_at,
        }),
        { status: 200 }
      );
    }

    if (url.includes('/functions/v1/admin-licenses')) {
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return new Response(JSON.stringify({ ok: false, code: 'UNAUTHORIZED' }), { status: 401 });
      }
      if (token !== OWNER_TOKEN) {
        return new Response(JSON.stringify({ ok: false, code: 'FORBIDDEN' }), { status: 403 });
      }
      const action = String(body.action ?? '');

      if (action === 'list_campaigns') {
        return new Response(
          JSON.stringify({
            ok: true,
            campaigns: [
              {
                id: campaign.id,
                slug: campaign.slug,
                name: campaign.name,
                max_activations: campaign.max_activations,
                activations_count: campaign.activations_count,
                remaining_slots: Math.max(0, campaign.max_activations - campaign.activations_count),
                expires_at: campaign.expires_at,
                is_enabled: campaign.is_enabled,
                is_expired: currentClockMs > Date.parse(campaign.expires_at),
                created_at: '2026-12-01T00:00:00.000Z',
                updated_at: new Date(currentClockMs).toISOString(),
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (action === 'toggle_campaign') {
        campaign.is_enabled = Boolean(body.isEnabled);
        campaignAuditLogs.push({
          event_type: campaign.is_enabled ? 'campaign_enabled' : 'campaign_disabled',
          metadata: { slug: campaign.slug, isEnabled: campaign.is_enabled },
        });
        return new Response(
          JSON.stringify({
            ok: true,
            campaign: {
              ...campaign,
              code_hash: undefined,
              remaining_slots: Math.max(0, campaign.max_activations - campaign.activations_count),
              is_expired: currentClockMs > Date.parse(campaign.expires_at),
            },
          }),
          { status: 200 }
        );
      }

      if (action === 'revoke') {
        const lic = licenses.get(String(body.licenseId ?? ''));
        if (!lic) return new Response(JSON.stringify({ ok: false, code: 'NOT_FOUND' }), { status: 404 });
        lic.status = 'revoked';
        lic.is_active_binding = false;
        // Strictly monotonic: NEVER decrements campaign.activations_count!
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (action === 'restore') {
        const lic = licenses.get(String(body.licenseId ?? ''));
        if (!lic) return new Response(JSON.stringify({ ok: false, code: 'NOT_FOUND' }), { status: 404 });
        if (lic.plan === 'promotional') {
          return new Response(
            JSON.stringify({ ok: false, code: 'PROMO_RESTORE_NOT_SUPPORTED' }),
            { status: 400 }
          );
        }
        lic.status = 'active';
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (action === 'reset_device') {
        const lic = licenses.get(String(body.licenseId ?? ''));
        if (!lic) return new Response(JSON.stringify({ ok: false, code: 'NOT_FOUND' }), { status: 404 });
        if (lic.plan === 'promotional') {
          return new Response(
            JSON.stringify({ ok: false, code: 'PROMO_RESET_NOT_SUPPORTED' }),
            { status: 400 }
          );
        }
        lic.is_active_binding = false;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (action === 'list_campaign_activations') {
        const list = Array.from(licenses.values())
          .filter((l) => l.plan === 'promotional' && l.campaign_id === body.campaignId)
          .map((l) => ({
            id: l.id,
            key_prefix: l.key_prefix,
            plan: l.plan,
            status: l.status,
            campaign_id: l.campaign_id,
            expires_at: l.expires_at,
          }));
        return new Response(JSON.stringify({ ok: true, activations: list }), { status: 200 });
      }
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  return {
    OWNER_TOKEN,
    NON_OWNER_TOKEN,
    campaign,
    licenses,
    claimsByDevice,
    campaignAuditLogs,
    licenseAuditLogs,
    mockFetch,
    setClock: (iso: string) => {
      currentClockMs = Date.parse(iso);
    },
    setLockDelay: (holdMs: number, advanceMs = 0) => {
      lockHoldDelayMs = holdMs;
      advanceClockDuringLockMs = advanceMs;
    },
    setFailureStep: (step: FailureStep) => {
      failAtStep = step;
    },
    seedLifetimeLicense: async (key: string) => {
      const id = `20000000-0000-4000-8000-${String(++licenseCounter).padStart(12, '0')}`;
      licenses.set(id, {
        id,
        key_hash: await sha256Hex(key),
        key_prefix: key.slice(0, 7),
        plan: 'lifetime',
        status: 'active',
        campaign_id: null,
        expires_at: null,
        device_id: null,
        is_active_binding: false,
      });
      return id;
    },
    preseedPromoSlots: (count: number) => {
      campaign.activations_count = count;
    },
  };
}

describe('Drive Profit — Promotional Campaign (400 Cap, Fixed Expiry, Signed Time, Concurrency & Rollback)', () => {
  let privateKey!: CryptoKey;
  let publicKeyPem = '';
  let otherPrivateKey!: CryptoKey;
  let promoCodeHash = '';
  let config: LicenseConfig;

  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    privateKey = pair.privateKey;
    publicKeyPem = spkiToPem(await crypto.subtle.exportKey('spki', pair.publicKey));

    const other = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    otherPrivateKey = other.privateKey;
    promoCodeHash = await sha256Hex(TEST_PROMO_CODE);
    config = {
      supabaseUrl: 'https://promo-isolated.supabase.test',
      supabaseAnonKey: 'anon-public-key',
      publicKeyPem,
    };
  });

  it('Normalizes promotional codes cleanly without interfering with DP-XXXX-XXXX-XXXX Lifetime keys', () => {
    expect(normalizePromoCode('  promo90test ')).toBe('PROMO90TEST');
    expect(isValidPromoCodeFormat('PROMO90TEST')).toBe(true);
    expect(isValidPromoCodeFormat('DPAB12CD34EF56')).toBe(false);
    expect(normalizeActivationInput('dpab12cd34ef56')).toBe('DP-AB12-CD34-EF56');
    expect(normalizeActivationInput(' promo90test ')).toBe('PROMO90TEST');
  });

  it('Activates promotional code, stays idempotent on repeat from same device, rejects invalid/disabled/expired, and enforces exact Cairo boundary', async () => {
    const sim = createPromoBackendSimulator(privateKey, promoCodeHash);
    const store1 = new MemoryStore();
    const mirror1 = new MemoryClockMirror();
    let clientNow = Date.parse('2026-12-10T10:00:00.000Z');

    const svc1 = new LicenseService({
      config,
      store: store1,
      clockMirror: mirror1,
      fetchImpl: sim.mockFetch,
      isOnline: () => true,
      nowFn: () => clientNow,
    });

    // 1. Invalid code consumes 0 slots
    const invalidRes = await svc1.activateOnline('WRONG90CODE', VALID_PROMO_OPTS);
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.code).toBe('INVALID_KEY');
    expect(sim.campaign.activations_count).toBe(0);

    // 2. First valid activation succeeds
    const first = await svc1.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(first.ok).toBe(true);
    expect(first.payload?.plan).toBe('promotional');
    if (first.payload?.plan === 'promotional') {
      expect(first.payload.expiresAt).toBe(CAMPAIGN_EXPIRES_AT);
    }
    expect(sim.campaign.activations_count).toBe(1);

    // 3. Repeat activation from SAME device is idempotent (still 1 slot!)
    const repeat = await svc1.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(repeat.ok).toBe(true);
    expect(sim.campaign.activations_count).toBe(1);

    // 4. Disabled campaign rejects new devices without consuming slots
    sim.campaign.is_enabled = false;
    const svcDisabled = new LicenseService({
      config,
      store: new MemoryStore(),
      clockMirror: new MemoryClockMirror(),
      fetchImpl: sim.mockFetch,
      isOnline: () => true,
      nowFn: () => clientNow,
    });
    const disRes = await svcDisabled.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(disRes.ok).toBe(false);
    expect(disRes.code).toBe('CAMPAIGN_DISABLED');
    expect(sim.campaign.activations_count).toBe(1);
    sim.campaign.is_enabled = true;

    // 5. Exact expiration boundary: 2027-03-02T21:59:59.000Z succeeds, +1ms fails
    sim.setClock('2027-03-02T21:59:59.000Z');
    clientNow = Date.parse('2027-03-02T21:59:59.000Z');
    const svcAtBoundary = new LicenseService({
      config,
      store: new MemoryStore(),
      clockMirror: new MemoryClockMirror(),
      fetchImpl: sim.mockFetch,
      isOnline: () => true,
      nowFn: () => clientNow,
    });
    const atBoundary = await svcAtBoundary.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(atBoundary.ok).toBe(true);
    expect(sim.campaign.activations_count).toBe(2);

    // 1 millisecond past 2027-03-02 23:59:59 Africa/Cairo -> rejected!
    sim.setClock('2027-03-02T21:59:59.001Z');
    clientNow = Date.parse('2027-03-02T21:59:59.001Z');
    const svcPastBoundary = new LicenseService({
      config,
      store: new MemoryStore(),
      clockMirror: new MemoryClockMirror(),
      fetchImpl: sim.mockFetch,
      isOnline: () => true,
      nowFn: () => clientNow,
    });
    const pastBoundary = await svcPastBoundary.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(pastBoundary.ok).toBe(false);
    expect(pastBoundary.code).toBe('CAMPAIGN_EXPIRED');
    expect(sim.campaign.activations_count).toBe(2);

    // 6. Online verification returns expired immediately past boundary
    const verifyPast = await svc1.verifyOnlineBackground();
    expect(verifyPast.checked).toBe(true);
    expect(verifyPast.valid).toBe(false);
    expect(verifyPast.status).toBe('expired');

    // 7. Plaintext code must never appear in any audit log entry
    const serializedAudit = JSON.stringify({
      campaign: sim.campaignAuditLogs,
      license: sim.licenseAuditLogs,
    });
    expect(serializedAudit).not.toContain(TEST_PROMO_CODE);
  });

  it('Concurrency: 120 simultaneous requests competing for final 5 slots issue EXACTLY 5 (400 cap, #401 rejected) & 420 concurrent full run issues EXACTLY 400', async () => {
    // Part A: 120 simultaneous requests competing for final 5 slots (395 -> 400)
    const simFinal = createPromoBackendSimulator(privateKey, promoCodeHash);
    simFinal.preseedPromoSlots(395);

    const finalWave = Array.from({ length: 120 }, () => {
      const svc = new LicenseService({
        config,
        store: new MemoryStore(),
        clockMirror: new MemoryClockMirror(),
        fetchImpl: simFinal.mockFetch,
        isOnline: () => true,
        nowFn: () => Date.parse('2026-12-15T12:00:00.000Z'),
      });
      return svc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    });

    const finalResults = await Promise.all(finalWave);
    const finalOk = finalResults.filter((r) => r.ok);
    const finalFull = finalResults.filter((r) => !r.ok && r.code === 'CAMPAIGN_LIMIT_REACHED');

    expect(finalOk).toHaveLength(5);
    expect(finalFull).toHaveLength(115);
    expect(simFinal.campaign.activations_count).toBe(400);

    // Activation #401 must always be rejected
    const svc401 = new LicenseService({
      config,
      store: new MemoryStore(),
      clockMirror: new MemoryClockMirror(),
      fetchImpl: simFinal.mockFetch,
      isOnline: () => true,
      nowFn: () => Date.parse('2026-12-15T12:00:01.000Z'),
    });
    const res401 = await svc401.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(res401.ok).toBe(false);
    expect(res401.code).toBe('CAMPAIGN_LIMIT_REACHED');
    expect(simFinal.campaign.activations_count).toBe(400);

    // Part B: 420 simultaneous requests from 0 -> 400
    const simFull = createPromoBackendSimulator(privateKey, promoCodeHash);
    const fullWave = Array.from({ length: 420 }, () => {
      const svc = new LicenseService({
        config,
        store: new MemoryStore(),
        clockMirror: new MemoryClockMirror(),
        fetchImpl: simFull.mockFetch,
        isOnline: () => true,
        nowFn: () => Date.parse('2026-12-15T12:00:00.000Z'),
      });
      return svc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    });

    const fullResults = await Promise.all(fullWave);
    expect(fullResults.filter((r) => r.ok)).toHaveLength(400);
    expect(fullResults.filter((r) => !r.ok && r.code === 'CAMPAIGN_LIMIT_REACHED')).toHaveLength(20);
    expect(simFull.campaign.activations_count).toBe(400);
    expect(simFull.claimsByDevice.size).toBe(400);

    // Part C: 25 simultaneous requests from the SAME device consume strictly 1 slot
    const simDup = createPromoBackendSimulator(privateKey, promoCodeHash);
    const sharedStore = new MemoryStore();
    sharedStore.setItem(DEVICE_ID_STORAGE_KEY, 'dev_same_concurrent_device_01');
    const dupWave = Array.from({ length: 25 }, () => {
      const svc = new LicenseService({
        config,
        store: sharedStore,
        clockMirror: new MemoryClockMirror(),
        fetchImpl: simDup.mockFetch,
        isOnline: () => true,
        nowFn: () => Date.parse('2026-12-15T12:00:00.000Z'),
      });
      return svc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    });
    const dupResults = await Promise.all(dupWave);
    // Server consumes strictly 1 slot across all 25 simultaneous requests from the same device.
    // Under M2 fail-closed monotonic seq checking, any response arriving out-of-order at the
    // shared client store with seq <= lastAttestationSeq is rejected with INVALID_RECEIPT,
    // while in-order arrivals succeed and leave the device cleanly activated.
    expect(dupResults.some((r) => r.ok)).toBe(true);
    expect(dupResults.every((r) => r.ok || r.code === 'INVALID_RECEIPT')).toBe(true);
    expect(simDup.campaign.activations_count).toBe(1);
    expect(simDup.claimsByDevice.size).toBe(1);
    const dupVerifySvc = new LicenseService({
      config,
      store: sharedStore,
      clockMirror: new MemoryClockMirror(),
      fetchImpl: simDup.mockFetch,
      isOnline: () => false,
      nowFn: () => Date.parse('2026-12-15T12:00:00.000Z'),
    });
    expect((await dupVerifySvc.verifyLocalOffline()).valid).toBe(true);
  });

  it('Expiration Boundary Lock-Wait: requests queued on campaign lock while wall clock crosses 2027-03-02T21:59:59.000Z are rejected', async () => {
    const sim = createPromoBackendSimulator(privateKey, promoCodeHash);
    // Start 50ms BEFORE deadline; each lock holder holds 15ms and advances clock 60ms -> req 1 crosses boundary during pre-commit guard, OR req 1 completes at 21:59:58.990 and req 2..10 acquire lock after 21:59:59.000Z
    sim.setClock('2027-03-02T21:59:58.950Z');
    // Advance clock by 30ms per lock hold:
    // Req 1 enters at .950 -> pre-commit checks .980 (<= 59.000Z) -> SUCCEEDS (1 slot)
    // Req 2 acquires lock at .980 -> during inserts clock hits .010 (> 59.000Z) -> pre-commit guard ROLLS BACK!
    // Req 3..10 acquire lock at .010+ -> post-lock clock_timestamp() immediately rejects as CAMPAIGN_EXPIRED!
    sim.setLockDelay(5, 30);

    const wave = Array.from({ length: 10 }, () => {
      const svc = new LicenseService({
        config,
        store: new MemoryStore(),
        clockMirror: new MemoryClockMirror(),
        fetchImpl: sim.mockFetch,
        isOnline: () => true,
        nowFn: () => Date.parse('2027-03-02T21:59:58.950Z'),
      });
      return svc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    });

    const results = await Promise.all(wave);
    const succeeded = results.filter((r) => r.ok);
    const expired = results.filter((r) => !r.ok && r.code === 'CAMPAIGN_EXPIRED');

    expect(succeeded).toHaveLength(1);
    expect(expired).toHaveLength(9);
    expect(sim.campaign.activations_count).toBe(1);
    expect(sim.claimsByDevice.size).toBe(1);
  });

  it('Transaction Rollback Safety: failure at every license-creation step consumes ZERO campaign slots', async () => {
    const failureSteps: FailureStep[] = [
      'preflight_signing_key',
      'update_campaign',
      'insert_license',
      'insert_activation',
      'insert_claim',
      'insert_audit',
      'pre_commit_expiry_guard',
    ];

    for (const step of failureSteps) {
      const sim = createPromoBackendSimulator(privateKey, promoCodeHash);
      sim.setFailureStep(step);

      const svc = new LicenseService({
        config,
        store: new MemoryStore(),
        clockMirror: new MemoryClockMirror(),
        fetchImpl: sim.mockFetch,
        isOnline: () => true,
        nowFn: () => Date.parse('2026-12-15T12:00:00.000Z'),
      });

      const res = await svc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
      expect(res.ok).toBe(false);
      expect(sim.campaign.activations_count).toBe(0);
      expect(sim.licenses.size).toBe(0);
      expect(sim.claimsByDevice.size).toBe(0);
    }
  });

  it('Signed Server-Time Attestation: verifies signature & device binding, rejects stale/replayed nonces/seqs, prevents HWM decrease, and blocks offline clock-rollback extension', async () => {
    const deviceId = 'dev_clock_security_test_01';

    // 1. Valid attestation verification & anti-replay unit tests
    const att1: ServerTimeAttestationPayload = {
      v: 1,
      type: 'time_sync',
      deviceId,
      serverTime: '2027-02-20T12:00:00.000Z',
      issuedAt: '2027-02-20T12:00:00.000Z',
      nonce: 'nonce_unique_00001',
      seq: 10,
    };
    const token1 = await signCompactToken(att1, privateKey);

    expect(await verifyServerTimeAttestation(token1, deviceId, publicKeyPem)).toEqual(att1);
    // Wrong device rejected
    expect(await verifyServerTimeAttestation(token1, 'dev_other_device_99', publicKeyPem)).toBeNull();
    // Forged key rejected
    const forgedToken = await signCompactToken(att1, otherPrivateKey);
    expect(await verifyServerTimeAttestation(forgedToken, deviceId, publicKeyPem)).toBeNull();

    let state = emptyClockState();
    const res1 = applyVerifiedTimeAttestation(state, att1);
    expect(res1.accepted).toBe(true);
    state = res1.state;
    expect(state.lastAttestationSeq).toBe(10);
    expect(state.maxTrustedServerTimeMs).toBe(Date.parse('2027-02-20T12:00:00.000Z'));

    // Replayed nonce rejected (even with higher seq!)
    const replayNonceRes = applyVerifiedTimeAttestation(state, {
      ...att1,
      seq: 11,
      serverTime: '2027-02-21T12:00:00.000Z',
    });
    expect(replayNonceRes.accepted).toBe(false);
    if (!replayNonceRes.accepted) expect(replayNonceRes.reason).toBe('REPLAYED_NONCE');

    // Stale seq (<= 10) rejected
    const staleSeqRes = applyVerifiedTimeAttestation(state, {
      ...att1,
      nonce: 'nonce_unique_00002',
      seq: 10,
      serverTime: '2027-02-21T12:00:00.000Z',
    });
    expect(staleSeqRes.accepted).toBe(false);
    if (!staleSeqRes.accepted) expect(staleSeqRes.reason).toBe('STALE_SEQ');

    // Backward serverTime rejected and HWM never decreases
    const backwardTimeRes = applyVerifiedTimeAttestation(state, {
      ...att1,
      nonce: 'nonce_unique_00003',
      seq: 12,
      serverTime: '2027-02-19T12:00:00.000Z',
    });
    expect(backwardTimeRes.accepted).toBe(false);
    if (!backwardTimeRes.accepted) expect(backwardTimeRes.reason).toBe('STALE_SERVER_TIME');
    expect(state.maxTrustedServerTimeMs).toBe(Date.parse('2027-02-20T12:00:00.000Z'));

    // 2. End-to-end offline-first before expiration + clock-rollback protection + Dexie preservation
    const sim = createPromoBackendSimulator(privateKey, promoCodeHash);
    const store = new MemoryStore();
    const mirror = new MemoryClockMirror();
    store.setItem(DEVICE_ID_STORAGE_KEY, deviceId);

    let localClockMs = Date.parse('2026-12-10T10:00:00.000Z');
    const svc = new LicenseService({
      config,
      store,
      clockMirror: mirror,
      fetchImpl: sim.mockFetch,
      isOnline: () => true,
      nowFn: () => localClockMs,
    });

    const act = await svc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(act.ok).toBe(true);

    // Seed user financial data in IndexedDB (must NEVER be deleted on expiration)
    const testDb = new DriveProfitDatabase(`DriveProfitPromoTest_${Date.now()}`);
    await initializeDatabase(testDb);
    await testDb.trips.add({
      id: 'trip_keep_safe_1',
      vehicleId: DEFAULT_VEHICLE_ID,
      date: '2026-12-11T10:00:00.000Z',
      platform: 'inDrive',
      pickup: 'التجمع الخامس',
      destination: 'المطار',
      fare: 420,
      paidDistance: 28,
      commissionRateSnapshot: 10,
      operatingCostSnapshot: 6,
      accountingModeSnapshot: 'per_km',
      fuelPriceSnapshot: 17,
      fuelConsumptionSnapshot: 11.5,
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    });

    // Offline 60+ days later (2027-03-01, final week — NO mandatory online refresh!) -> MUST STAY ACTIVE!
    localClockMs = Date.parse('2027-03-01T18:00:00.000Z');
    const offlineFinalWeek = await svc.verifyLocalOffline();
    expect(offlineFinalWeek.valid).toBe(true);
    expect(offlineFinalWeek.expired).toBe(false);

    // Cross expiration offline (2027-03-03) -> MUST EXPIRE IMMEDIATELY (no grace period!)
    localClockMs = Date.parse('2027-03-03T00:00:01.000Z');
    const expiredCheck = await svc.verifyLocalOffline();
    expect(expiredCheck.valid).toBe(false);
    expect(expiredCheck.expired).toBe(true);

    // User rolls OS clock BACK to 2026-12-20 AND even deletes localStorage HWM (mirror survives!)
    localClockMs = Date.parse('2026-12-20T10:00:00.000Z');
    store.removeItem(CLOCK_HWM_STORAGE_KEY);
    const rollbackCheck = await svc.verifyLocalOffline();
    expect(rollbackCheck.valid).toBe(false);
    expect(rollbackCheck.expired).toBe(true);
    expect(rollbackCheck.clockRollbackDetected).toBe(true);
    expect(loadClockStateSync(store).maxObservedTimeMs).toBeGreaterThan(
      Date.parse(CAMPAIGN_EXPIRES_AT)
    );

    // User data in IndexedDB MUST still be 100% intact
    expect(await testDb.trips.count()).toBe(1);
    await testDb.delete();

    // Untrusted local Date.now() jumping far forward MUST NEVER advance maxTrustedServerTimeMs
    // and MUST NOT block subsequent legitimate signed server-time attestations
    const storePurity = new MemoryStore();
    const mirrorPurity = new MemoryClockMirror();
    const purityDeviceId = 'dev_purity_hwm_device_01';
    storePurity.setItem(DEVICE_ID_STORAGE_KEY, purityDeviceId);
    const simPurity = createPromoBackendSimulator(privateKey, promoCodeHash);
    let purityClockMs = Date.parse('2026-12-10T10:00:00.000Z');
    const svcPurity = new LicenseService({
      config,
      store: storePurity,
      clockMirror: mirrorPurity,
      fetchImpl: simPurity.mockFetch,
      isOnline: () => true,
      nowFn: () => purityClockMs,
    });
    expect((await svcPurity.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS)).ok).toBe(true);
    const trustedBeforeJump = loadClockStateSync(storePurity).maxTrustedServerTimeMs;
    expect(trustedBeforeJump).toBe(Date.parse('2026-12-10T10:00:00.000Z'));

    // Untrusted local clock jumps to year 2099 -> maxObservedTimeMs advances, maxTrustedServerTimeMs stays frozen!
    purityClockMs = Date.parse('2099-01-01T00:00:00.000Z');
    await svcPurity.verifyLocalOffline();
    const afterJump = loadClockStateSync(storePurity);
    expect(afterJump.maxObservedTimeMs).toBe(Date.parse('2099-01-01T00:00:00.000Z'));
    expect(afterJump.maxTrustedServerTimeMs).toBe(trustedBeforeJump);

    // Subsequent legitimate signed server attestation (2026-12-11, seq higher) STILL accepted cleanly
    simPurity.setClock('2026-12-11T10:00:00.000Z');
    const nextVerify = await svcPurity.verifyOnlineBackground();
    expect(nextVerify.checked).toBe(true);
    expect(nextVerify.valid).toBe(true);
    expect(loadClockStateSync(storePurity).maxTrustedServerTimeMs).toBe(
      Date.parse('2026-12-11T10:00:00.000Z')
    );

    // Replayed verify-license active response (same nonce/seq) MUST be rejected and NOT lower HWM
    let capturedResponseBody = '';
    const replayFetch: typeof fetch = async (input, init) => {
      if (!capturedResponseBody) {
        const res = await simPurity.mockFetch(input, init);
        capturedResponseBody = await res.text();
        return new Response(capturedResponseBody, { status: res.status });
      }
      return new Response(capturedResponseBody, { status: 200 });
    };
    const svcReplay = new LicenseService({
      config,
      store: storePurity,
      clockMirror: mirrorPurity,
      fetchImpl: replayFetch,
      isOnline: () => true,
      nowFn: () => Date.parse('2026-12-12T10:00:00.000Z'),
    });
    simPurity.setClock('2026-12-12T10:00:00.000Z');
    const freshVerify = await svcReplay.verifyOnlineBackground();
    expect(freshVerify.checked).toBe(true);
    expect(freshVerify.valid).toBe(true);
    const replayedVerify = await svcReplay.verifyOnlineBackground();
    expect(replayedVerify.checked).toBe(false);
    expect(replayedVerify.valid).toBe(false);
    expect(loadClockStateSync(storePurity).maxTrustedServerTimeMs).toBe(
      Date.parse('2026-12-12T10:00:00.000Z')
    );

    // Tampered promotional receipt (extending expiresAt or flipping plan to 'lifetime') -> rejected!
    const storedRaw = JSON.parse(store.getItem(LICENSE_RECEIPT_STORAGE_KEY)!) as { receipt: string };
    const [, sigPart] = storedRaw.receipt.split('.');
    const forgedPayloadB64 = bytesToBase64Url(
      new TextEncoder().encode(
        JSON.stringify({
          ...(act.payload as PromotionalReceiptPayload),
          expiresAt: '2035-01-01T00:00:00.000Z',
        })
      )
    );
    expect(
      await verifyOfflineReceipt(`${forgedPayloadB64}.${sigPart}`, deviceId, publicKeyPem)
    ).toBeNull();
  });

  it('Admin Authorization, Strictly Monotonic Revocation, Promo Reset Guard & CSV Formula Sanitization', async () => {
    const sim = createPromoBackendSimulator(privateKey, promoCodeHash);
    const adminSvc = new AdminLicenseService({
      config: { supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey },
      fetchImpl: sim.mockFetch,
    });

    // Unauthorized & non-owner blocked
    await expect(adminSvc.listCampaigns('')).rejects.toThrow(AdminAuthError);
    await expect(adminSvc.listCampaigns(sim.NON_OWNER_TOKEN)).rejects.toThrow(AdminAuthError);
    await expect(
      adminSvc.toggleCampaign(sim.NON_OWNER_TOKEN, sim.campaign.id, false)
    ).rejects.toThrow(AdminAuthError);

    // Activate 1 promotional user
    const devStore = new MemoryStore();
    devStore.setItem(DEVICE_ID_STORAGE_KEY, 'dev_promo_revoke_check_01');
    const devSvc = new LicenseService({
      config,
      store: devStore,
      clockMirror: new MemoryClockMirror(),
      fetchImpl: sim.mockFetch,
      isOnline: () => true,
      nowFn: () => Date.parse('2026-12-15T12:00:00.000Z'),
    });
    const actRes = await devSvc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(actRes.ok).toBe(true);
    expect(sim.campaign.activations_count).toBe(1);

    const promoLicenseId = actRes.payload!.licenseId;

    // Reset device is explicitly blocked for promotional licenses
    await expect(
      adminSvc.resetDeviceActivation(sim.OWNER_TOKEN, promoLicenseId)
    ).rejects.toMatchObject({ code: 'PROMO_RESET_NOT_SUPPORTED' });

    // Revoke promotional license -> activations_count stays strictly monotonic (1, NOT 0!)
    await adminSvc.revokeLicense(sim.OWNER_TOKEN, promoLicenseId);
    const campaigns = await adminSvc.listCampaigns(sim.OWNER_TOKEN);
    expect(campaigns[0].activations_count).toBe(1);
    expect(campaigns[0].remaining_slots).toBe(399);
    // Sensitive code_hash is never returned
    expect((campaigns[0] as unknown as Record<string, unknown>).code_hash).toBeUndefined();

    // M1: Restore is explicitly rejected for promotional licenses and leaves revoked claim & counter intact
    await expect(
      adminSvc.restoreLicense(sim.OWNER_TOKEN, promoLicenseId)
    ).rejects.toMatchObject({ code: 'PROMO_RESTORE_NOT_SUPPORTED' });
    expect(sim.licenses.get(promoLicenseId)?.status).toBe('revoked');
    expect(sim.campaign.activations_count).toBe(1);
    expect(sim.claimsByDevice.size).toBe(1);

    // Revoked device CANNOT reclaim a slot
    const reclaimRes = await devSvc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
    expect(reclaimRes.ok).toBe(false);
    expect(reclaimRes.code).toBe('LICENSE_REVOKED');
    expect(sim.campaign.activations_count).toBe(1);

    // M1: Existing Lifetime revoke -> restore behavior remains 100% preserved
    const lifetimeId = await sim.seedLifetimeLicense('DP-REST-1234-5678');
    await adminSvc.revokeLicense(sim.OWNER_TOKEN, lifetimeId);
    expect(sim.licenses.get(lifetimeId)?.status).toBe('revoked');
    await adminSvc.restoreLicense(sim.OWNER_TOKEN, lifetimeId);
    expect(sim.licenses.get(lifetimeId)?.status).toBe('active');

    // CSV formula injection sanitization
    expect(sanitizeCsvFormulaCell('=CMD("calc")')).toBe("'=CMD(\"calc\")");
    expect(sanitizeCsvFormulaCell('+1234')).toBe("'+1234");
    expect(sanitizeCsvFormulaCell('-100')).toBe("'-100");
    expect(sanitizeCsvFormulaCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvFormulaCell('iPhone (Safari)')).toBe('iPhone (Safari)');
  });

  it('Lifetime Regression: existing Lifetime receipts stay 100% valid offline past 2027-03-02 with zero expiration or HWM restrictions', async () => {
    const sim = createPromoBackendSimulator(privateKey, promoCodeHash);
    const lifetimeKey = 'DP-LIFE-2026-PERM';
    await sim.seedLifetimeLicense(lifetimeKey);

    const store = new MemoryStore();
    let clockMs = Date.parse('2026-12-01T10:00:00.000Z');
    const svc = new LicenseService({
      config,
      store,
      clockMirror: new MemoryClockMirror(),
      fetchImpl: sim.mockFetch,
      isOnline: () => true,
      nowFn: () => clockMs,
    });

    const act = await svc.activateOnline(lifetimeKey);
    expect(act.ok).toBe(true);
    expect(act.payload?.plan).toBe('lifetime');

    // Fast-forward WELL PAST March 2, 2027 (year 2030!) and stay completely offline
    clockMs = Date.parse('2030-06-15T12:00:00.000Z');
    const offline2030 = await svc.verifyLocalOffline();
    expect(offline2030.valid).toBe(true);
    expect(offline2030.expired).toBe(false);
    expect(offline2030.payload?.plan).toBe('lifetime');

    // Server verify-license also keeps Lifetime active in 2030 (without needing any serverTimeToken)
    sim.setClock('2030-06-15T12:00:00.000Z');
    const online2030 = await svc.verifyOnlineBackground();
    expect(online2030.checked).toBe(true);
    expect(online2030.valid).toBe(true);
    expect(online2030.status).toBe('active');
  });

  it('M2 Fail-Closed Attestation: rejects missing, invalid, wrong-device, replayed-nonce, stale-seq, and stale-server-time tokens on promotional activate & verify', async () => {
    const deviceId = 'dev_fail_closed_m2_01';
    const baseTimeIso = '2026-12-20T12:00:00.000Z';
    const baseTimeMs = Date.parse(baseTimeIso);

    const makePromoReceipt = async () =>
      await signCompactToken(
        {
          v: 1,
          licenseId: '30000000-0000-4000-8000-000000000001',
          keyPrefix: 'PROMO',
          deviceId,
          plan: 'promotional',
          campaignId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          expiresAt: CAMPAIGN_EXPIRES_AT,
          issuedAt: baseTimeIso,
        } satisfies PromotionalReceiptPayload,
        privateKey
      );

    const makeAttestation = async (
      overrides: Partial<ServerTimeAttestationPayload> = {},
      key: CryptoKey = privateKey
    ) =>
      await signCompactToken(
        {
          v: 1,
          type: 'time_sync',
          deviceId,
          serverTime: baseTimeIso,
          issuedAt: baseTimeIso,
          nonce: `m2_nonce_${Math.random().toString(16).slice(2, 12)}`,
          seq: 10,
          ...overrides,
        } satisfies ServerTimeAttestationPayload,
        key
      );

    const promoReceipt = await makePromoReceipt();
    const initialNonce = 'm2_initial_nonce_0001';
    const initialToken = await makeAttestation({ nonce: initialNonce, seq: 10, serverTime: baseTimeIso });

    // Seed an active promotional state with seq=10, nonce=initialNonce, maxTrustedServerTimeMs=baseTimeMs
    const store = new MemoryStore();
    const mirror = new MemoryClockMirror();
    store.setItem(DEVICE_ID_STORAGE_KEY, deviceId);

    const seedSvc = new LicenseService({
      config,
      store,
      clockMirror: mirror,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            receipt: promoReceipt,
            serverTime: baseTimeIso,
            serverTimeToken: initialToken,
            license: { activatedAt: baseTimeIso },
          }),
          { status: 200 }
        ),
      isOnline: () => true,
      nowFn: () => baseTimeMs,
    });
    expect((await seedSvc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS)).ok).toBe(true);
    const initialStored = JSON.parse(store.getItem(LICENSE_RECEIPT_STORAGE_KEY)!) as {
      lastVerifiedAt: string;
    };

    const rejectionCases: Array<{
      name: string;
      token: string | undefined;
      spoofLifetimePlan?: boolean;
    }> = [
      { name: 'missing token', token: undefined },
      { name: 'missing token + spoofed lifetime plan in verify response', token: undefined, spoofLifetimePlan: true },
      { name: 'invalid / forged signature', token: await makeAttestation({ seq: 11 }, otherPrivateKey) },
      { name: 'wrong deviceId binding', token: await makeAttestation({ seq: 11, deviceId: 'dev_wrong_999' }) },
      { name: 'replayed nonce (even with higher seq)', token: await makeAttestation({ seq: 12, nonce: initialNonce, serverTime: '2026-12-21T12:00:00.000Z' }) },
      { name: 'stale sequence (seq <= lastAttestationSeq)', token: await makeAttestation({ seq: 10, serverTime: '2026-12-21T12:00:00.000Z' }) },
      { name: 'stale serverTime (< maxTrustedServerTimeMs)', token: await makeAttestation({ seq: 13, serverTime: '2026-12-19T12:00:00.000Z', issuedAt: '2026-12-19T12:00:00.000Z' }) },
    ];

    for (const tc of rejectionCases) {
      // A) verifyOnlineBackground MUST reject active response & preserve lastVerifiedAt + HWM
      const verifySvc = new LicenseService({
        config,
        store,
        clockMirror: mirror,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              valid: true,
              status: 'active',
              plan: tc.spoofLifetimePlan ? 'lifetime' : 'promotional',
              verifiedAt: '2026-12-22T12:00:00.000Z',
              serverTime: '2026-12-22T12:00:00.000Z',
              ...(tc.token !== undefined ? { serverTimeToken: tc.token } : {}),
            }),
            { status: 200 }
          ),
        isOnline: () => true,
        nowFn: () => Date.parse('2026-12-22T12:00:00.000Z'),
      });
      const vRes = await verifySvc.verifyOnlineBackground();
      expect(vRes.checked, `verify case: ${tc.name}`).toBe(false);
      expect(vRes.valid, `verify case: ${tc.name}`).toBe(false);
      expect(vRes.status, `verify case: ${tc.name}`).toBe('network_error');

      const afterVerifyStored = JSON.parse(store.getItem(LICENSE_RECEIPT_STORAGE_KEY)!) as {
        lastVerifiedAt: string;
      };
      expect(afterVerifyStored.lastVerifiedAt, `lastVerifiedAt unchanged: ${tc.name}`).toBe(
        initialStored.lastVerifiedAt
      );
      expect(loadClockStateSync(store).maxTrustedServerTimeMs, `HWM unchanged: ${tc.name}`).toBe(
        baseTimeMs
      );

      // B) activateOnline MUST fail closed on a fresh store (and on existing HWM store for replay/stale cases)
      const actStore = new MemoryStore();
      actStore.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
      const actMirror = new MemoryClockMirror();
      // Copy prior clock HWM so replay / stale-seq / stale-serverTime are evaluated against existing HWM
      await actMirror.write(loadClockStateSync(store));

      const actSvc = new LicenseService({
        config,
        store: actStore,
        clockMirror: actMirror,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              ok: true,
              receipt: promoReceipt,
              serverTime: '2026-12-22T12:00:00.000Z',
              ...(tc.token !== undefined ? { serverTimeToken: tc.token } : {}),
              license: { activatedAt: baseTimeIso },
            }),
            { status: 200 }
          ),
        isOnline: () => true,
        nowFn: () => baseTimeMs,
      });
      const aRes = await actSvc.activateOnline(TEST_PROMO_CODE, VALID_PROMO_OPTS);
      expect(aRes.ok, `activate case: ${tc.name}`).toBe(false);
      expect(aRes.code, `activate code: ${tc.name}`).toBe('INVALID_RECEIPT');
      expect(actStore.getItem(LICENSE_RECEIPT_STORAGE_KEY), `receipt not saved: ${tc.name}`).toBeNull();
    }

    // C) Spoofed status:'active' carrying a genuine signed post-expiration serverTimeToken MUST return status:'expired' immediately
    const postExpiryIso = '2027-03-03T00:00:00.000Z';
    const postExpiryToken = await makeAttestation({
      seq: 20,
      serverTime: postExpiryIso,
      issuedAt: postExpiryIso,
      nonce: 'm2_post_expiry_nonce_20',
    });
    const spoofActiveAfterExpirySvc = new LicenseService({
      config,
      store,
      clockMirror: mirror,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            valid: true,
            status: 'active',
            plan: 'promotional',
            verifiedAt: postExpiryIso,
            serverTime: postExpiryIso,
            serverTimeToken: postExpiryToken,
          }),
          { status: 200 }
        ),
      isOnline: () => true,
      nowFn: () => baseTimeMs, // local clock still before expiry!
    });
    const spoofExpiredRes = await spoofActiveAfterExpirySvc.verifyOnlineBackground();
    expect(spoofExpiredRes.checked).toBe(true);
    expect(spoofExpiredRes.valid).toBe(false);
    expect(spoofExpiredRes.status).toBe('expired');
    expect(loadClockStateSync(store).maxTrustedServerTimeMs).toBe(Date.parse(postExpiryIso));

    // D) Corrupted/invalid local stored receipt (localPayload === null) MUST fail closed, clear storage,
    //    and refuse to accept any spoofed active server response
    const corruptedStore = new MemoryStore();
    corruptedStore.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
    corruptedStore.setItem(
      LICENSE_RECEIPT_STORAGE_KEY,
      JSON.stringify({ receipt: 'corrupted.invalid.receipt', activatedAt: baseTimeIso, lastVerifiedAt: null })
    );
    let fetchCalledOnCorrupted = false;
    const corruptedSvc = new LicenseService({
      config,
      store: corruptedStore,
      clockMirror: new MemoryClockMirror(),
      fetchImpl: async () => {
        fetchCalledOnCorrupted = true;
        return new Response(
          JSON.stringify({ valid: true, status: 'active', plan: 'lifetime', verifiedAt: baseTimeIso }),
          { status: 200 }
        );
      },
      isOnline: () => true,
      nowFn: () => baseTimeMs,
    });
    const corruptedRes = await corruptedSvc.verifyOnlineBackground();
    expect(corruptedRes.checked).toBe(true);
    expect(corruptedRes.valid).toBe(false);
    expect(corruptedRes.status).toBe('invalid');
    expect(fetchCalledOnCorrupted).toBe(false);
    expect(corruptedStore.getItem(LICENSE_RECEIPT_STORAGE_KEY)).toBeNull();
  });

  it('M3 Startup Online Resync: triggers on clockRollbackDetected or local clock < lastVerifiedAt, skips within 24h normally, and stays offline when disconnected', () => {
    const lastVerifiedAt = '2026-12-20T12:00:00.000Z';
    const lastMs = Date.parse(lastVerifiedAt);

    // 1. Triggers when clockRollbackDetected is true (even if only 5 min after lastVerifiedAt)
    expect(
      shouldTriggerStartupOnlineVerify({
        lastVerifiedAt,
        clockRollbackDetected: true,
        isOnline: true,
        nowMs: lastMs + 5 * 60 * 1000,
      })
    ).toBe(true);

    // 2. Triggers when local clock is earlier than lastVerifiedAt (even if clockRollbackDetected is false)
    expect(
      shouldTriggerStartupOnlineVerify({
        lastVerifiedAt,
        clockRollbackDetected: false,
        isOnline: true,
        nowMs: lastMs - 5 * 60 * 1000,
      })
    ).toBe(true);

    // 3. Does NOT trigger unnecessary check when online within 24h and clock is normal
    expect(
      shouldTriggerStartupOnlineVerify({
        lastVerifiedAt,
        clockRollbackDetected: false,
        isOnline: true,
        nowMs: lastMs + 2 * 60 * 60 * 1000,
      })
    ).toBe(false);

    // 4. Triggers normally once >= 24h have elapsed
    expect(
      shouldTriggerStartupOnlineVerify({
        lastVerifiedAt,
        clockRollbackDetected: false,
        isOnline: true,
        nowMs: lastMs + 24 * 60 * 60 * 1000,
      })
    ).toBe(true);

    // 5. Preserves full offline usability when genuinely offline (never forces online check)
    expect(
      shouldTriggerStartupOnlineVerify({
        lastVerifiedAt,
        clockRollbackDetected: true,
        isOnline: false,
        nowMs: lastMs - 60 * 60 * 1000,
      })
    ).toBe(false);
  });
});
