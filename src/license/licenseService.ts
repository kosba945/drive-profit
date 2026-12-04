import { normalizeCustomerName, normalizeEgyptianPhone } from './phone';
import {
  isValidLicenseKeyFormat,
  isValidPromoCodeFormat,
  normalizeActivationInput,
  verifyOfflineReceipt,
  verifyServerTimeAttestation,
} from './receiptCrypto';
import {
  applyVerifiedTimeAttestation,
  clearStoredLicense,
  getDeviceLabel,
  getOrCreateDeviceId,
  loadPersistentClockState,
  loadStoredLicense,
  persistMonotonicClockState,
  saveStoredLicense,
  type ClockMirrorStore,
  type KeyValueStore,
} from './storage';
import type {
  ActivateOptions,
  ActivateResult,
  LicenseConfig,
  LicenseErrorCode,
  LocalVerifyResult,
  VerifyOnlineResult,
} from './types';

const CLOCK_ROLLBACK_TOLERANCE_MS = 15 * 60 * 1000; // 15 min tolerance for ordinary timezone/NTP drift
export const BACKGROUND_VERIFY_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Determines whether startup should trigger a one-shot background online verification.
 * - Preserves full offline usability when genuinely offline (returns false immediately).
 * - Triggers whenever clock rollback was detected OR local clock is earlier than lastVerifiedAt,
 *   or when >= 24h have elapsed since lastVerifiedAt (or never verified).
 */
export function shouldTriggerStartupOnlineVerify(params: {
  lastVerifiedAt: string | null;
  clockRollbackDetected: boolean;
  isOnline: boolean;
  nowMs?: number;
}): boolean {
  if (!params.isOnline) return false;
  if (params.clockRollbackDetected) return true;
  if (!params.lastVerifiedAt) return true;

  const lastVerifiedMs = Date.parse(params.lastVerifiedAt);
  if (!Number.isFinite(lastVerifiedMs)) return true;

  const nowMs = params.nowMs ?? Date.now();
  return nowMs < lastVerifiedMs || nowMs - lastVerifiedMs >= BACKGROUND_VERIFY_INTERVAL_MS;
}

export function getLicenseConfigFromEnv(): LicenseConfig {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  return {
    supabaseUrl: (env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    supabaseAnonKey: (env.VITE_SUPABASE_ANON_KEY || '').trim(),
    publicKeyPem: (env.VITE_LICENSE_PUBLIC_KEY || '').trim(),
  };
}

export function isLicenseSystemConfigured(config: LicenseConfig): boolean {
  return Boolean(config.supabaseUrl && config.supabaseAnonKey && config.publicKeyPem);
}

export function getArabicLicenseError(code?: LicenseErrorCode, retryAfterSeconds?: number): string {
  switch (code) {
    case 'INVALID_KEY':
      return 'مفتاح التفعيل غير صحيح. تأكد من كتابته بالشكل الصحيح (DP-XXXX-XXXX-XXXX) أو إدخال كود عرض ترويجي صالح.';
    case 'INVALID_NAME':
      return 'يرجى إدخال الاسم بالكامل بشكل صحيح (حرفان على الأقل).';
    case 'INVALID_PHONE':
      return 'يرجى إدخال رقم موبايل مصري صحيح (مثال: 010XXXXXXXX أو 10XXXXXXXX).';
    case 'CLIENT_UPDATE_REQUIRED':
      return 'يتوفر تحديث جديد للتطبيق مطلوب قبل تفعيل العرض الترويجي. يرجى تحديث الصفحة الآن.';
    case 'PROMO_MAINTENANCE':
      return 'خدمة تفعيل العروض الترويجية في صيانة مؤقتة لتحديث النظام. يرجى المحاولة بعد دقائق قليلة.';
    case 'ALREADY_USED_ON_OTHER_DEVICE':
      return 'هذا المفتاح مُفعّل بالفعل على جهاز آخر. تواصل مع المالك لإعادة ضبط الجهاز إذا قمت بتغيير هاتفك.';
    case 'LICENSE_REVOKED':
      return 'تم إلغاء هذا الترخيص ولم يعد صالحاً للاستخدام.';
    case 'LICENSE_EXPIRED':
      return 'انتهت صلاحية الترخيص الترويجي. جميع رحلاتك وبياناتك محفوظة بأمان على جهازك، ويمكنك الترقية لترخيص مدى الحياة في أي وقت.';
    case 'CAMPAIGN_DISABLED':
      return 'هذه الحملة الترويجية متوقفة حالياً ولا تقبل تفعيلات جديدة.';
    case 'CAMPAIGN_EXPIRED':
      return 'انتهت صلاحية هذه الحملة الترويجية ولم يعد الكود متاحاً للتفعيل.';
    case 'CAMPAIGN_LIMIT_REACHED':
      return 'اكتمل الحد الأقصى لمستخدمي هذه الحملة الترويجية (400 مستخدم).';
    case 'RATE_LIMITED': {
      const mins = retryAfterSeconds ? Math.max(1, Math.ceil(retryAfterSeconds / 60)) : 15;
      return `تم تجاوز عدد المحاولات المسموح بها. يرجى الانتظار ${mins} دقيقة ثم المحاولة مجدداً.`;
    }
    case 'OFFLINE':
      return 'تفعيل الترخيص لأول مرة يتطلب اتصالاً بالإنترنت. اتصل بالإنترنت ثم أعد المحاولة.';
    case 'NOT_CONFIGURED':
      return 'إعدادات خادم التفعيل (Supabase) غير مكتملة في هذا الإصدار.';
    case 'INVALID_RECEIPT':
      return 'إيصال التفعيل المستلم غير صالح. يرجى المحاولة مرة أخرى أو التواصل مع الدعم.';
    case 'DEVICE_RESET':
      return 'تم إعادة ضبط تفعيل هذا الجهاز من قِبل المالك. يرجى إدخال مفتاح التفعيل مجدداً.';
    case 'NETWORK_ERROR':
      return 'تعذر الاتصال بخادم التفعيل. تحقق من اتصالك بالإنترنت وحاول مرة أخرى.';
    default:
      return 'حدث خطأ غير متوقع أثناء التفعيل. يرجى المحاولة مرة أخرى.';
  }
}

export async function checkForMandatoryClientUpdate(
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  currentBuildId: string | undefined = typeof __APP_BUILD_ID__ === 'string' ? __APP_BUILD_ID__ : undefined
): Promise<{ updateRequired: boolean; reason?: 'sw_waiting' | 'build_mismatch' }> {
  if (typeof window === 'undefined') {
    return { updateRequired: false };
  }

  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update().catch(() => {});
        if (reg.waiting) {
          return { updateRequired: true, reason: 'sw_waiting' };
        }
      }
    }
  } catch {
    // Ignore SW check failures
  }

  if (!currentBuildId) {
    return { updateRequired: false };
  }

  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 2500) : null;
    try {
      const res = await fetchImpl(`/version.json?t=${Date.now()}`, {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { buildId?: unknown } | null;
        if (typeof data?.buildId === 'string' && data.buildId && data.buildId !== currentBuildId) {
          return { updateRequired: true, reason: 'build_mismatch' };
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    // Fail open when offline or unreachable; server-side version guard remains authoritative
  }

  return { updateRequired: false };
}

export async function applyMandatoryClientUpdate(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  } catch {
    // Fallback to direct hard reload
  }
  window.location.reload();
}

export interface LicenseServiceDeps {
  config?: LicenseConfig;
  store?: KeyValueStore | null;
  clockMirror?: ClockMirrorStore | null;
  fetchImpl?: typeof fetch;
  isOnline?: () => boolean;
  nowFn?: () => number;
}

export class LicenseService {
  private readonly config: LicenseConfig;
  private readonly store: KeyValueStore | null | undefined;
  private readonly clockMirror: ClockMirrorStore | null | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly isOnlineFn: () => boolean;
  private readonly nowFn: () => number;

  constructor(deps: LicenseServiceDeps = {}) {
    this.config = deps.config ?? getLicenseConfigFromEnv();
    this.store = deps.store;
    this.clockMirror = deps.clockMirror;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.isOnlineFn =
      deps.isOnline ??
      (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    this.nowFn = deps.nowFn ?? (() => Date.now());
  }

  getDeviceId(): string {
    return getOrCreateDeviceId(this.store);
  }

  isConfigured(): boolean {
    return isLicenseSystemConfigured(this.config);
  }

  /**
   * Verifies a signed server-time attestation token and monotonically updates the local HWM.
   * Rejects forged, device-mismatched, stale, or replayed attestations without lowering HWM.
   */
  async recordServerTimeAttestation(
    token: string | undefined,
    expectedDeviceId: string
  ): Promise<{ accepted: boolean; reason?: string; maxTrustedServerTimeMs?: number }> {
    if (!token || !this.config.publicKeyPem) {
      return { accepted: false, reason: 'MISSING_TOKEN' };
    }

    const verified = await verifyServerTimeAttestation(
      token,
      expectedDeviceId,
      this.config.publicKeyPem
    );
    if (!verified) {
      return { accepted: false, reason: 'INVALID_SIGNATURE' };
    }

    const current = await loadPersistentClockState(this.store, this.clockMirror);
    const applied = applyVerifiedTimeAttestation(current, verified);
    if (!applied.accepted) {
      return { accepted: false, reason: applied.reason };
    }

    const persisted = await persistMonotonicClockState(applied.state, this.store, this.clockMirror);
    return { accepted: true, maxTrustedServerTimeMs: persisted.maxTrustedServerTimeMs };
  }

  /**
   * Verifies any locally cached signed receipt completely offline using Web Crypto API.
   * - Lifetime receipts: exact existing unlimited offline behavior (no clock/expiry checks).
   * - Promotional receipts: work offline until fixed expiresAt (no post-expiration grace),
   *   enforcing monotonic high-water mark + signed server time to detect ordinary clock rollback.
   * - Never deletes IndexedDB user data.
   */
  async verifyLocalOffline(): Promise<LocalVerifyResult> {
    const stored = loadStoredLicense(this.store);
    if (!stored) {
      return {
        valid: false,
        corrupted: false,
        expired: false,
        clockRollbackDetected: false,
        payload: null,
        activatedAt: null,
        lastVerifiedAt: null,
      };
    }

    if (!this.config.publicKeyPem) {
      return {
        valid: false,
        corrupted: false,
        expired: false,
        clockRollbackDetected: false,
        payload: null,
        activatedAt: null,
        lastVerifiedAt: null,
      };
    }

    const deviceId = this.getDeviceId();
    const payload = await verifyOfflineReceipt(
      stored.receipt,
      deviceId,
      this.config.publicKeyPem
    );

    if (!payload) {
      // Corrupted, tampered, or copied from another device -> clear safely
      clearStoredLicense(this.store);
      return {
        valid: false,
        corrupted: true,
        expired: false,
        clockRollbackDetected: false,
        payload: null,
        activatedAt: null,
        lastVerifiedAt: null,
      };
    }

    // Lifetime licenses: 100% unchanged offline-first behavior
    if (payload.plan === 'lifetime') {
      return {
        valid: true,
        corrupted: false,
        expired: false,
        clockRollbackDetected: false,
        payload,
        activatedAt: stored.activatedAt,
        lastVerifiedAt: stored.lastVerifiedAt,
      };
    }

    // Promotional licenses: offline-first until fixed expiresAt, zero post-expiration grace
    const clockState = await loadPersistentClockState(this.store, this.clockMirror);
    const localNowMs = this.nowFn();
    const issuedAtMs = Date.parse(payload.issuedAt);
    const expiresAtMs = Date.parse(payload.expiresAt);

    const priorHwm = Math.max(clockState.maxObservedTimeMs, clockState.maxTrustedServerTimeMs, issuedAtMs);
    const clockRollbackDetected =
      priorHwm > 0 && localNowMs + CLOCK_ROLLBACK_TOLERANCE_MS < priorHwm;

    const effectiveNowMs = Math.max(localNowMs, priorHwm);

    // Advance monotonic high-water mark (never decreases)
    await persistMonotonicClockState(
      {
        ...clockState,
        maxObservedTimeMs: effectiveNowMs,
      },
      this.store,
      this.clockMirror
    );

    if (effectiveNowMs > expiresAtMs) {
      // Expired: keep Dexie business data intact and retain payload info for expired UI
      return {
        valid: false,
        corrupted: false,
        expired: true,
        clockRollbackDetected,
        payload,
        activatedAt: stored.activatedAt,
        lastVerifiedAt: stored.lastVerifiedAt,
      };
    }

    return {
      valid: true,
      corrupted: false,
      expired: false,
      clockRollbackDetected,
      payload,
      activatedAt: stored.activatedAt,
      lastVerifiedAt: stored.lastVerifiedAt,
    };
  }

  /**
   * Activates either a Lifetime license key (DP-XXXX-XXXX-XXXX) or a promotional campaign code
   * online via Supabase Edge Function `activate-license`.
   */
  async activateOnline(rawLicenseKey: string, options?: ActivateOptions): Promise<ActivateResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        code: 'NOT_CONFIGURED',
        message: getArabicLicenseError('NOT_CONFIGURED'),
      };
    }

    if (!this.isOnlineFn()) {
      return {
        ok: false,
        code: 'OFFLINE',
        message: getArabicLicenseError('OFFLINE'),
      };
    }

    const normalizedInput = normalizeActivationInput(rawLicenseKey);
    const isLifetimeFmt = isValidLicenseKeyFormat(normalizedInput);
    const isPromoFmt = !isLifetimeFmt && isValidPromoCodeFormat(normalizedInput);

    if (!isLifetimeFmt && !isPromoFmt) {
      return {
        ok: false,
        code: 'INVALID_KEY',
        message: getArabicLicenseError('INVALID_KEY'),
      };
    }

    let normalizedName: string | null = null;
    let normalizedPhone: string | null = null;
    if (isPromoFmt) {
      normalizedName = normalizeCustomerName(options?.customerName);
      if (!normalizedName) {
        return {
          ok: false,
          code: 'INVALID_NAME',
          message: getArabicLicenseError('INVALID_NAME'),
        };
      }
      normalizedPhone = normalizeEgyptianPhone(options?.customerPhone);
      if (!normalizedPhone) {
        return {
          ok: false,
          code: 'INVALID_PHONE',
          message: getArabicLicenseError('INVALID_PHONE'),
        };
      }
    }

    const deviceId = this.getDeviceId();
    const deviceLabel = getDeviceLabel();

    try {
      const requestBody: Record<string, unknown> = {
        licenseKey: normalizedInput,
        deviceId,
        deviceLabel,
      };
      if (isPromoFmt && normalizedPhone && normalizedName) {
        requestBody.customerName = normalizedName;
        requestBody.customerPhone = normalizedPhone;
      }

      const response = await this.fetchImpl(
        `${this.config.supabaseUrl}/functions/v1/activate-license`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: this.config.supabaseAnonKey,
            Authorization: `Bearer ${this.config.supabaseAnonKey}`,
          },
          cache: 'no-store',
          body: JSON.stringify(requestBody),
        }
      );

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: LicenseErrorCode;
        retryAfterSeconds?: number;
        receipt?: string;
        serverTime?: string;
        serverTimeToken?: string;
        license?: { activatedAt?: string };
      };

      if (!response.ok || !data.ok || !data.receipt) {
        const code: LicenseErrorCode = data.code ?? 'SERVER_ERROR';
        return {
          ok: false,
          code,
          retryAfterSeconds: data.retryAfterSeconds,
          message: getArabicLicenseError(code, data.retryAfterSeconds),
        };
      }

      // Cryptographically verify the server-signed receipt before storing it
      const verifiedPayload = await verifyOfflineReceipt(
        data.receipt,
        deviceId,
        this.config.publicKeyPem
      );

      if (!verifiedPayload) {
        return {
          ok: false,
          code: 'INVALID_RECEIPT',
          message: getArabicLicenseError('INVALID_RECEIPT'),
        };
      }

      if (verifiedPayload.plan === 'promotional') {
        // Fail closed: promotional activation MUST include a valid, fresh, device-bound server-time attestation
        const attRes = await this.recordServerTimeAttestation(data.serverTimeToken, deviceId);
        if (!attRes.accepted) {
          return {
            ok: false,
            code: 'INVALID_RECEIPT',
            message: getArabicLicenseError('INVALID_RECEIPT'),
          };
        }

        const issuedAtMs = Date.parse(verifiedPayload.issuedAt);
        const expiresAtMs = Date.parse(verifiedPayload.expiresAt);
        const clockState = await loadPersistentClockState(this.store, this.clockMirror);
        const effectiveNowMs = Math.max(
          this.nowFn(),
          clockState.maxObservedTimeMs,
          clockState.maxTrustedServerTimeMs,
          issuedAtMs
        );
        await persistMonotonicClockState(
          {
            ...clockState,
            maxObservedTimeMs: effectiveNowMs,
          },
          this.store,
          this.clockMirror
        );

        if (effectiveNowMs > expiresAtMs) {
          return {
            ok: false,
            code: 'CAMPAIGN_EXPIRED',
            message: getArabicLicenseError('CAMPAIGN_EXPIRED'),
          };
        }
      }

      const nowIso = new Date(this.nowFn()).toISOString();
      saveStoredLicense(
        {
          receipt: data.receipt,
          activatedAt: data.license?.activatedAt ?? verifiedPayload.issuedAt ?? nowIso,
          lastVerifiedAt: data.serverTime ?? nowIso,
        },
        this.store
      );

      return {
        ok: true,
        payload: verifiedPayload,
      };
    } catch {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        message: getArabicLicenseError('NETWORK_ERROR'),
      };
    }
  }

  /**
   * Background online verification via `verify-license`.
   * Only revokes/expires/clears on definitive server responses (`revoked`, `expired`, `device_reset`, `invalid`).
   * Never locks out the user on offline or transient network errors.
   */
  async verifyOnlineBackground(): Promise<VerifyOnlineResult> {
    if (!this.isConfigured() || !this.isOnlineFn()) {
      return { checked: false, valid: true, status: 'offline' };
    }

    const stored = loadStoredLicense(this.store);
    if (!stored) {
      return { checked: false, valid: false, status: 'invalid' };
    }

    const deviceId = this.getDeviceId();
    const localPayload = await verifyOfflineReceipt(
      stored.receipt,
      deviceId,
      this.config.publicKeyPem
    );
    if (!localPayload) {
      clearStoredLicense(this.store);
      return { checked: true, valid: false, status: 'invalid' };
    }
    const isLocalPromotional = localPayload.plan === 'promotional';

    try {
      const response = await this.fetchImpl(
        `${this.config.supabaseUrl}/functions/v1/verify-license`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: this.config.supabaseAnonKey,
            Authorization: `Bearer ${this.config.supabaseAnonKey}`,
          },
          cache: 'no-store',
          body: JSON.stringify({
            receipt: stored.receipt,
            deviceId,
          }),
        }
      );

      if (response.status >= 500 || response.status === 429) {
        return { checked: false, valid: true, status: 'network_error' };
      }

      const data = (await response.json().catch(() => ({}))) as {
        valid?: boolean;
        status?: 'active' | 'revoked' | 'expired' | 'device_reset' | 'invalid';
        plan?: 'lifetime' | 'promotional';
        verifiedAt?: string;
        expiresAt?: string;
        serverTime?: string;
        serverTimeToken?: string;
      };

      const isPromotionalResponse = isLocalPromotional || data.plan === 'promotional';

      // Fail closed for promotional licenses: every active promotional verification MUST carry a
      // valid, device-bound, non-replayed, monotonic serverTimeToken. Lifetime responses bypass this.
      let attestationAccepted = !isPromotionalResponse;
      let trustedServerTimeMs: number | undefined;
      if (isPromotionalResponse) {
        const attRes = await this.recordServerTimeAttestation(data.serverTimeToken, deviceId);
        attestationAccepted = attRes.accepted;
        trustedServerTimeMs = attRes.maxTrustedServerTimeMs;
      }

      if (data.valid && data.status === 'active') {
        if (!attestationAccepted) {
          // Reject missing, invalid, replayed, stale-seq, or stale-server-time attestation:
          // do NOT refresh lastVerifiedAt and do NOT lower HWM.
          return { checked: false, valid: false, status: 'network_error' };
        }
        // Immediately enforce locally verified promotional expiresAt against newly verified trusted server time
        // so a spoofed `status: 'active'` carrying a genuine post-expiration attestation expires immediately.
        if (localPayload.plan === 'promotional') {
          const effectiveTrustedMs =
            trustedServerTimeMs ??
            (await loadPersistentClockState(this.store, this.clockMirror)).maxTrustedServerTimeMs;
          const expiresAtMs = Date.parse(localPayload.expiresAt);
          if (effectiveTrustedMs > expiresAtMs) {
            return {
              checked: true,
              valid: false,
              status: 'expired',
              expiresAt: localPayload.expiresAt,
              serverTime: new Date(effectiveTrustedMs).toISOString(),
            };
          }
        }
        const verifiedAt = data.verifiedAt ?? new Date(this.nowFn()).toISOString();
        saveStoredLicense(
          {
            ...stored,
            lastVerifiedAt: verifiedAt,
          },
          this.store
        );
        return {
          checked: true,
          valid: true,
          status: 'active',
          verifiedAt,
          expiresAt: data.expiresAt,
          serverTime: data.serverTime,
        };
      }

      if (data.status === 'expired') {
        // Keep stored receipt metadata/Dexie intact; local HWM + server status keep it locked as expired
        return {
          checked: true,
          valid: false,
          status: 'expired',
          expiresAt: data.expiresAt,
          serverTime: data.serverTime,
        };
      }

      if (data.status === 'revoked') {
        clearStoredLicense(this.store);
        return { checked: true, valid: false, status: 'revoked' };
      }

      if (data.status === 'device_reset' || data.status === 'invalid') {
        clearStoredLicense(this.store);
        return { checked: true, valid: false, status: data.status };
      }

      return { checked: false, valid: true, status: 'network_error' };
    } catch {
      return { checked: false, valid: true, status: 'network_error' };
    }
  }
}
