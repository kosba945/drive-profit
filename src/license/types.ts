export interface ActivationReceiptPayload {
  v: 1;
  licenseId: string;
  keyPrefix: string;
  deviceId: string;
  plan: 'lifetime';
  issuedAt: string;
}

export interface StoredLicenseRecord {
  receipt: string;
  activatedAt: string;
  lastVerifiedAt: string | null;
}

export type LicenseGateStatus = 'loading' | 'active' | 'unlicensed' | 'revoked';

export type LicenseErrorCode =
  | 'INVALID_KEY'
  | 'LICENSE_REVOKED'
  | 'ALREADY_USED_ON_OTHER_DEVICE'
  | 'RATE_LIMITED'
  | 'OFFLINE'
  | 'NOT_CONFIGURED'
  | 'INVALID_RECEIPT'
  | 'DEVICE_RESET'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR';

export interface ActivateResult {
  ok: boolean;
  code?: LicenseErrorCode;
  message?: string;
  retryAfterSeconds?: number;
  payload?: ActivationReceiptPayload;
}

export interface VerifyOnlineResult {
  checked: boolean;
  valid: boolean;
  status: 'active' | 'revoked' | 'device_reset' | 'invalid' | 'offline' | 'network_error';
  verifiedAt?: string;
}

export interface LicenseConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  publicKeyPem: string;
}
