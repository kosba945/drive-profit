export interface LifetimeReceiptPayload {
  v: 1;
  licenseId: string;
  keyPrefix: string;
  deviceId: string;
  plan: 'lifetime';
  issuedAt: string;
}

export interface PromotionalReceiptPayload {
  v: 1;
  licenseId: string;
  keyPrefix: string;
  deviceId: string;
  plan: 'promotional';
  campaignId: string;
  expiresAt: string;
  issuedAt: string;
}

export type ActivationReceiptPayload = LifetimeReceiptPayload | PromotionalReceiptPayload;

export interface ServerTimeAttestationPayload {
  v: 1;
  type: 'time_sync';
  deviceId: string;
  serverTime: string;
  issuedAt: string;
  nonce: string;
  seq: number;
}

export interface SigningHealthcheckPayload {
  v: 1;
  purpose: 'signing_healthcheck';
  nonce: string;
}

export interface SigningHealthcheckResult {
  ok: boolean;
  status: 'PASS' | 'FAIL';
  message: string;
  checkedAt: string;
}

export interface StoredClockState {
  maxObservedTimeMs: number;
  maxTrustedServerTimeMs: number;
  lastAttestationSeq: number;
  seenNonces: string[];
}

export interface StoredLicenseRecord {
  receipt: string;
  activatedAt: string;
  lastVerifiedAt: string | null;
}

export type LicenseGateStatus = 'loading' | 'active' | 'unlicensed' | 'revoked' | 'expired';

export type LicenseErrorCode =
  | 'INVALID_KEY'
  | 'INVALID_NAME'
  | 'INVALID_PHONE'
  | 'CLIENT_UPDATE_REQUIRED'
  | 'PROMO_MAINTENANCE'
  | 'LICENSE_REVOKED'
  | 'LICENSE_EXPIRED'
  | 'CAMPAIGN_DISABLED'
  | 'CAMPAIGN_EXPIRED'
  | 'CAMPAIGN_LIMIT_REACHED'
  | 'ALREADY_USED_ON_OTHER_DEVICE'
  | 'RATE_LIMITED'
  | 'OFFLINE'
  | 'NOT_CONFIGURED'
  | 'INVALID_RECEIPT'
  | 'DEVICE_RESET'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR';

export interface ActivateOptions {
  customerName?: string;
  customerPhone?: string;
}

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
  status: 'active' | 'revoked' | 'expired' | 'device_reset' | 'invalid' | 'offline' | 'network_error';
  verifiedAt?: string;
  expiresAt?: string;
  serverTime?: string;
}

export interface LocalVerifyResult {
  valid: boolean;
  corrupted: boolean;
  expired: boolean;
  clockRollbackDetected: boolean;
  payload: ActivationReceiptPayload | null;
  activatedAt: string | null;
  lastVerifiedAt: string | null;
}

export interface LicenseConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  publicKeyPem: string;
}
