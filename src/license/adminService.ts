import { getLicenseConfigFromEnv } from './licenseService';
import { generateHealthcheckNonce, verifyHealthcheckSignature } from './receiptCrypto';
import type { SigningHealthcheckResult } from './types';

export interface AdminActivationInfo {
  id: string;
  device_id: string;
  device_label: string | null;
  activated_at: string;
  last_verified_at: string;
  is_active: boolean;
  reset_at: string | null;
}

export interface AdminCustomerInfo {
  id: string;
  full_name: string;
  phone: string;
  created_at: string;
}

export interface AdminLicenseRecord {
  id: string;
  key_prefix: string;
  plan: 'lifetime' | 'promotional';
  status: 'active' | 'revoked';
  max_devices: number;
  campaign_id?: string | null;
  campaign_name?: string | null;
  customer_id?: string | null;
  customer?: AdminCustomerInfo | null;
  expires_at?: string | null;
  customer_name: string | null;
  customer_contact: string | null;
  customer_phone?: string | null;
  notes: string | null;
  created_at: string;
  revoked_at: string | null;
  updated_at?: string;
  license_activations?: AdminActivationInfo[];
}

export interface AdminCampaignRecord {
  id: string;
  slug: string;
  name: string;
  max_activations: number;
  activations_count: number;
  remaining_slots: number;
  expires_at: string;
  is_enabled: boolean;
  is_expired: boolean;
  created_at: string;
  updated_at: string;
}

export interface AdminPromoMaintenanceState {
  key: 'promo_activation';
  is_enabled: boolean;
  reason: string | null;
  updated_by: string | null;
  updated_at: string | null;
}

export interface AdminAuthSession {
  accessToken: string;
  email: string;
  userId: string;
}

export interface AdminConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export class AdminAuthError extends Error {
  readonly code:
    | 'UNAUTHORIZED'
    | 'FORBIDDEN'
    | 'INVALID_CREDENTIALS'
    | 'NOT_CONFIGURED'
    | 'SERVER_ERROR'
    | 'PROMO_RESET_NOT_SUPPORTED'
    | 'PROMO_RESTORE_NOT_SUPPORTED'
    | 'CAMPAIGN_EXPIRED';
  constructor(
    code:
      | 'UNAUTHORIZED'
      | 'FORBIDDEN'
      | 'INVALID_CREDENTIALS'
      | 'NOT_CONFIGURED'
      | 'SERVER_ERROR'
      | 'PROMO_RESET_NOT_SUPPORTED'
      | 'PROMO_RESTORE_NOT_SUPPORTED'
      | 'CAMPAIGN_EXPIRED',
    message: string
  ) {
    super(message);
    this.code = code;
  }
}

export function getAdminConfigFromEnv(): AdminConfig {
  const cfg = getLicenseConfigFromEnv();
  return {
    supabaseUrl: cfg.supabaseUrl,
    supabaseAnonKey: cfg.supabaseAnonKey,
  };
}

export interface AdminServiceDeps {
  config?: AdminConfig;
  fetchImpl?: typeof fetch;
}

export class AdminLicenseService {
  private readonly config: AdminConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(deps: AdminServiceDeps = {}) {
    this.config = deps.config ?? getAdminConfigFromEnv();
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  isConfigured(): boolean {
    return Boolean(this.config.supabaseUrl && this.config.supabaseAnonKey);
  }

  /**
   * Signs in the owner using Supabase Auth (email + password) and immediately verifies
   * server-side admin_users authorization by calling admin-licenses.
   */
  async signInOwner(email: string, password: string): Promise<AdminAuthSession> {
    if (!this.isConfigured()) {
      throw new AdminAuthError('NOT_CONFIGURED', 'إعدادات Supabase غير مضبوطة.');
    }

    const res = await this.fetchImpl(
      `${this.config.supabaseUrl}/auth/v1/token?grant_type=password`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.config.supabaseAnonKey,
        },
        cache: 'no-store',
        body: JSON.stringify({ email: email.trim(), password }),
      }
    );

    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      user?: { id?: string; email?: string };
      error_description?: string;
      msg?: string;
    };

    if (!res.ok || !data.access_token || !data.user?.id) {
      throw new AdminAuthError(
        'INVALID_CREDENTIALS',
        'البريد الإلكتروني أو كلمة المرور غير صحيحة.'
      );
    }

    const session: AdminAuthSession = {
      accessToken: data.access_token,
      email: data.user.email || email.trim(),
      userId: data.user.id,
    };

    // Enforce server-side owner verification before granting dashboard access
    try {
      await this.listLicenses(session.accessToken);
    } catch (err) {
      await this.signOut(session.accessToken).catch(() => {});
      throw err;
    }

    return session;
  }

  async signOut(accessToken: string): Promise<void> {
    if (!this.isConfigured() || !accessToken) return;
    await this.fetchImpl(`${this.config.supabaseUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: {
        apikey: this.config.supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
      },
      cache: 'no-store',
    }).catch(() => {});
  }

  private async postOwnerEdgeFunction<T>(
    functionName: 'admin-licenses' | 'signing-healthcheck',
    accessToken: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    if (!this.isConfigured()) {
      throw new AdminAuthError('NOT_CONFIGURED', 'إعدادات Supabase غير مضبوطة.');
    }
    if (!accessToken) {
      throw new AdminAuthError('UNAUTHORIZED', 'يرجى تسجيل الدخول أولاً.');
    }

    const res = await this.fetchImpl(`${this.config.supabaseUrl}/functions/v1/${functionName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: this.config.supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
      },
      cache: 'no-store',
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      code?: string;
      message?: string;
    } & T;

    if (res.status === 401 || data.code === 'UNAUTHORIZED') {
      throw new AdminAuthError('UNAUTHORIZED', 'انتهت الجلسة. يرجى تسجيل الدخول مرة أخرى.');
    }
    if (res.status === 403 || data.code === 'FORBIDDEN') {
      throw new AdminAuthError(
        'FORBIDDEN',
        'غير مصرح لك بالوصول إلى لوحة إدارة التراخيص. هذا الحساب ليس مالكاً.'
      );
    }
    if (data.code === 'PROMO_RESET_NOT_SUPPORTED') {
      throw new AdminAuthError(
        'PROMO_RESET_NOT_SUPPORTED',
        data.message || 'لا يمكن إعادة ضبط الجهاز لتراخيص الحملات الترويجية.'
      );
    }
    if (data.code === 'PROMO_RESTORE_NOT_SUPPORTED') {
      throw new AdminAuthError(
        'PROMO_RESTORE_NOT_SUPPORTED',
        data.message || 'لا يمكن استعادة التراخيص الترويجية الملغاة.'
      );
    }
    if (data.code === 'CAMPAIGN_EXPIRED') {
      throw new AdminAuthError(
        'CAMPAIGN_EXPIRED',
        data.message || 'انتهت صلاحية هذا الترخيص الترويجي.'
      );
    }
    if (!res.ok || !data.ok) {
      throw new AdminAuthError('SERVER_ERROR', data.message || 'حدث خطأ أثناء تنفيذ العملية على الخادم.');
    }

    return data;
  }

  private async callAdminFunction<T>(
    accessToken: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    return await this.postOwnerEdgeFunction<T>('admin-licenses', accessToken, payload);
  }

  async listLicenses(accessToken: string): Promise<AdminLicenseRecord[]> {
    const res = await this.callAdminFunction<{ licenses: AdminLicenseRecord[] }>(accessToken, {
      action: 'list',
    });
    return res.licenses ?? [];
  }

  async generateLicense(
    accessToken: string,
    input: { customerName?: string; customerContact?: string; notes?: string }
  ): Promise<{ licenseKey: string; license: AdminLicenseRecord }> {
    const res = await this.callAdminFunction<{
      licenseKey: string;
      license: AdminLicenseRecord;
    }>(accessToken, {
      action: 'generate',
      customerName: input.customerName?.trim() || undefined,
      customerContact: input.customerContact?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
    });
    return { licenseKey: res.licenseKey, license: res.license };
  }

  async updateLicense(
    accessToken: string,
    licenseId: string,
    input: { customerName?: string; customerContact?: string; notes?: string }
  ): Promise<void> {
    await this.callAdminFunction(accessToken, {
      action: 'update',
      licenseId,
      customerName: input.customerName?.trim() || undefined,
      customerContact: input.customerContact?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
    });
  }

  async revokeLicense(accessToken: string, licenseId: string): Promise<void> {
    await this.callAdminFunction(accessToken, {
      action: 'revoke',
      licenseId,
    });
  }

  async restoreLicense(accessToken: string, licenseId: string): Promise<void> {
    await this.callAdminFunction(accessToken, {
      action: 'restore',
      licenseId,
    });
  }

  async resetDeviceActivation(accessToken: string, licenseId: string): Promise<void> {
    await this.callAdminFunction(accessToken, {
      action: 'reset_device',
      licenseId,
    });
  }

  // ── Promotional Campaign Management (Owner-Only) ──────────────────────────

  async listCampaigns(accessToken: string): Promise<AdminCampaignRecord[]> {
    const res = await this.callAdminFunction<{ campaigns: AdminCampaignRecord[] }>(accessToken, {
      action: 'list_campaigns',
    });
    return res.campaigns ?? [];
  }

  async toggleCampaign(
    accessToken: string,
    campaignId: string,
    isEnabled: boolean
  ): Promise<AdminCampaignRecord> {
    const res = await this.callAdminFunction<{ campaign: AdminCampaignRecord }>(accessToken, {
      action: 'toggle_campaign',
      campaignId,
      isEnabled,
    });
    return res.campaign;
  }

  async listCampaignActivations(
    accessToken: string,
    campaignId: string
  ): Promise<AdminLicenseRecord[]> {
    const res = await this.callAdminFunction<{ activations: AdminLicenseRecord[] }>(accessToken, {
      action: 'list_campaign_activations',
      campaignId,
    });
    return res.activations ?? [];
  }

  async getPromoMaintenance(accessToken: string): Promise<AdminPromoMaintenanceState> {
    const res = await this.callAdminFunction<{ maintenance: AdminPromoMaintenanceState }>(
      accessToken,
      { action: 'get_promo_maintenance' }
    );
    return res.maintenance;
  }

  async setPromoMaintenance(
    accessToken: string,
    isEnabled: boolean,
    reason?: string
  ): Promise<AdminPromoMaintenanceState> {
    const res = await this.callAdminFunction<{ maintenance: AdminPromoMaintenanceState }>(
      accessToken,
      {
        action: 'set_promo_maintenance',
        isEnabled,
        ...(reason ? { reason } : {}),
      }
    );
    return res.maintenance;
  }

  /**
   * Executes a zero-write cryptographic signing healthcheck against the owner-only
   * `signing-healthcheck` Edge Function and verifies the returned ECDSA P-256 signature
   * locally against VITE_LICENSE_PUBLIC_KEY without reconstructing payload bytes or
   * persisting/exposing the nonce or signature.
   */
  async runSigningHealthcheck(
    accessToken: string,
    publicKeyPem?: string
  ): Promise<SigningHealthcheckResult> {
    const resolvedPublicKeyPem = (publicKeyPem ?? getLicenseConfigFromEnv().publicKeyPem).trim();
    if (!resolvedPublicKeyPem) {
      throw new AdminAuthError('NOT_CONFIGURED', 'المفتاح العام للترخيص (VITE_LICENSE_PUBLIC_KEY) غير مضبوط.');
    }

    const nonce = generateHealthcheckNonce();
    const res = await this.postOwnerEdgeFunction<{ payload?: unknown; signature?: unknown }>(
      'signing-healthcheck',
      accessToken,
      { nonce }
    );

    const checkedAt = new Date().toISOString();
    const valid =
      typeof res.payload === 'string' &&
      typeof res.signature === 'string' &&
      (await verifyHealthcheckSignature(res.payload, res.signature, nonce, resolvedPublicKeyPem));

    return valid
      ? {
          ok: true,
          status: 'PASS',
          message: 'تم التحقق التشفيري من تطابق مفتاح التوقيع الخاص مع المفتاح العام بنجاح.',
          checkedAt,
        }
      : {
          ok: false,
          status: 'FAIL',
          message: 'فشل التحقق التشفيري: التوقيع أو الحمولة المرجعة لا تطابق المفتاح العام.',
          checkedAt,
        };
  }
}
