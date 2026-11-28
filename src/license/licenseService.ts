import { isValidLicenseKeyFormat, normalizeLicenseKey, verifyOfflineReceipt } from './receiptCrypto';
import {
  clearStoredLicense,
  getDeviceLabel,
  getOrCreateDeviceId,
  loadStoredLicense,
  saveStoredLicense,
  type KeyValueStore,
} from './storage';
import type {
  ActivateResult,
  ActivationReceiptPayload,
  LicenseConfig,
  LicenseErrorCode,
  VerifyOnlineResult,
} from './types';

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
      return 'مفتاح التفعيل غير صحيح. تأكد من كتابته بالشكل الصحيح (DP-XXXX-XXXX-XXXX).';
    case 'ALREADY_USED_ON_OTHER_DEVICE':
      return 'هذا المفتاح مُفعّل بالفعل على جهاز آخر. تواصل مع المالك لإعادة ضبط الجهاز إذا قمت بتغيير هاتفك.';
    case 'LICENSE_REVOKED':
      return 'تم إلغاء هذا الترخيص ولم يعد صالحاً للاستخدام.';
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

export interface LicenseServiceDeps {
  config?: LicenseConfig;
  store?: KeyValueStore | null;
  fetchImpl?: typeof fetch;
  isOnline?: () => boolean;
}

export class LicenseService {
  private readonly config: LicenseConfig;
  private readonly store: KeyValueStore | null | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly isOnlineFn: () => boolean;

  constructor(deps: LicenseServiceDeps = {}) {
    this.config = deps.config ?? getLicenseConfigFromEnv();
    this.store = deps.store;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.isOnlineFn =
      deps.isOnline ??
      (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  }

  getDeviceId(): string {
    return getOrCreateDeviceId(this.store);
  }

  isConfigured(): boolean {
    return isLicenseSystemConfigured(this.config);
  }

  /**
   * Verifies any locally cached signed receipt completely offline using Web Crypto API.
   * Clears corrupted or device-mismatched receipts safely.
   */
  async verifyLocalOffline(): Promise<{
    valid: boolean;
    corrupted: boolean;
    payload: ActivationReceiptPayload | null;
    activatedAt: string | null;
    lastVerifiedAt: string | null;
  }> {
    const stored = loadStoredLicense(this.store);
    if (!stored) {
      return { valid: false, corrupted: false, payload: null, activatedAt: null, lastVerifiedAt: null };
    }

    if (!this.config.publicKeyPem) {
      return { valid: false, corrupted: false, payload: null, activatedAt: null, lastVerifiedAt: null };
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
      return { valid: false, corrupted: true, payload: null, activatedAt: null, lastVerifiedAt: null };
    }

    return {
      valid: true,
      corrupted: false,
      payload,
      activatedAt: stored.activatedAt,
      lastVerifiedAt: stored.lastVerifiedAt,
    };
  }

  /**
   * Activates a lifetime license key online via Supabase Edge Function `activate-license`.
   */
  async activateOnline(rawLicenseKey: string): Promise<ActivateResult> {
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

    const normalizedKey = normalizeLicenseKey(rawLicenseKey);
    if (!isValidLicenseKeyFormat(normalizedKey)) {
      return {
        ok: false,
        code: 'INVALID_KEY',
        message: getArabicLicenseError('INVALID_KEY'),
      };
    }

    const deviceId = this.getDeviceId();
    const deviceLabel = getDeviceLabel();

    try {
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
          body: JSON.stringify({
            licenseKey: normalizedKey,
            deviceId,
            deviceLabel,
          }),
        }
      );

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: LicenseErrorCode;
        retryAfterSeconds?: number;
        receipt?: string;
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

      const nowIso = new Date().toISOString();
      saveStoredLicense(
        {
          receipt: data.receipt,
          activatedAt: data.license?.activatedAt ?? verifiedPayload.issuedAt ?? nowIso,
          lastVerifiedAt: nowIso,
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
   * Only revokes/clears local receipt on definitive server responses (`revoked`, `device_reset`, `invalid`).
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
        status?: 'active' | 'revoked' | 'device_reset' | 'invalid';
        verifiedAt?: string;
      };

      if (data.valid && data.status === 'active') {
        const verifiedAt = data.verifiedAt ?? new Date().toISOString();
        saveStoredLicense(
          {
            ...stored,
            lastVerifiedAt: verifiedAt,
          },
          this.store
        );
        return { checked: true, valid: true, status: 'active', verifiedAt };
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
