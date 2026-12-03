const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Excludes ambiguous 0/O/1/I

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

export const SIGNING_HEALTHCHECK_PURPOSE = 'signing_healthcheck' as const;

export interface SigningHealthcheckPayload {
  v: 1;
  purpose: typeof SIGNING_HEALTHCHECK_PURPOSE;
  nonce: string;
}

export function isValidHealthcheckNonce(nonce: unknown): nonce is string {
  return typeof nonce === 'string' && /^[0-9a-f]{32,64}$/.test(nonce);
}

export function normalizeLicenseKey(rawKey: string): string {
  const cleaned = rawKey.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('DP') && cleaned.length === 14) {
    return `DP-${cleaned.slice(2, 6)}-${cleaned.slice(6, 10)}-${cleaned.slice(10, 14)}`;
  }
  return rawKey.trim().toUpperCase();
}

export function isValidKeyFormat(normalizedKey: string): boolean {
  return /^DP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalizedKey);
}

export function normalizePromoCode(rawCode: string): string {
  return rawCode.trim().toUpperCase();
}

export function isValidPromoCodeFormat(normalizedCode: string): boolean {
  return /^[A-Z0-9]{4,32}$/.test(normalizedCode) && !/^DP[A-Z0-9]{12}$/.test(normalizedCode);
}

export function generateLicenseKey(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
  }
  return `DP-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function generateAttestationNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleanedPem = pem
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n');

  const normalized = cleanedPem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');

  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    throw new Error('Invalid PEM base64 payload');
  }

  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes.buffer;
}

async function importSigningPrivateKey(privateKeyPem: string): Promise<CryptoKey> {
  const keyData = pemToArrayBuffer(privateKeyPem);
  return await crypto.subtle.importKey(
    'pkcs8',
    keyData,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

async function importVerifyingPublicKey(publicKeyPem: string): Promise<CryptoKey> {
  const keyData = pemToArrayBuffer(publicKeyPem);
  return await crypto.subtle.importKey(
    'spki',
    keyData,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );
}

/**
 * Validates that LICENSE_SIGNING_PRIVATE_KEY can be imported before mutating database state.
 */
export async function validateSigningPrivateKey(privateKeyPem: string): Promise<boolean> {
  if (!privateKeyPem) return false;
  try {
    await importSigningPrivateKey(privateKeyPem);
    return true;
  } catch {
    return false;
  }
}

async function signCompactPayload(payload: unknown, privateKeyPem: string): Promise<string> {
  const privateKey = await importSigningPrivateKey(privateKeyPem);
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const payloadB64 = bytesToBase64Url(payloadBytes);
  const signingInput = new TextEncoder().encode(payloadB64);

  const signatureBuffer = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    signingInput
  );

  const signatureB64 = bytesToBase64Url(new Uint8Array(signatureBuffer));
  return `${payloadB64}.${signatureB64}`;
}

/**
 * Signs an activation receipt (Lifetime or Promotional) using ECDSA P-256 (SHA-256).
 * Token format: base64url(jsonPayload).base64url(signature)
 */
export async function signActivationReceipt(
  payload: ActivationReceiptPayload,
  privateKeyPem: string
): Promise<string> {
  return await signCompactPayload(payload, privateKeyPem);
}

/**
 * Signs a server-time attestation bound to a deviceId with a unique nonce and monotonic seq.
 */
export async function signServerTimeAttestation(
  payload: ServerTimeAttestationPayload,
  privateKeyPem: string
): Promise<string> {
  return await signCompactPayload(payload, privateKeyPem);
}

/**
 * Signs an owner-only Production signing healthcheck challenge using the exact
 * ECDSA P-256 / SHA-256 compact payload implementation used by license receipts.
 */
export async function signHealthcheckChallenge(
  nonce: string,
  privateKeyPem: string
): Promise<{ payload: string; signature: string }> {
  const payloadObj: SigningHealthcheckPayload = {
    v: 1,
    purpose: SIGNING_HEALTHCHECK_PURPOSE,
    nonce,
  };
  const token = await signCompactPayload(payloadObj, privateKeyPem);
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= token.length - 1) {
    throw new Error('Unexpected compact signature format');
  }
  return {
    payload: token.slice(0, dotIdx),
    signature: token.slice(dotIdx + 1),
  };
}

export async function verifyActivationReceipt(
  token: string,
  publicKeyPem: string
): Promise<ActivationReceiptPayload | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, signatureB64] = parts;

    const publicKey = await importVerifyingPublicKey(publicKeyPem);
    const signingInput = new TextEncoder().encode(payloadB64);
    const signatureBytes = base64UrlToBytes(signatureB64);

    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      signatureBytes,
      signingInput
    );
    if (!valid) return null;

    const payloadJson = new TextDecoder().decode(base64UrlToBytes(payloadB64));
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;

    if (
      parsed.v !== 1 ||
      typeof parsed.licenseId !== 'string' ||
      !parsed.licenseId ||
      typeof parsed.keyPrefix !== 'string' ||
      !parsed.keyPrefix ||
      typeof parsed.deviceId !== 'string' ||
      !parsed.deviceId ||
      typeof parsed.issuedAt !== 'string' ||
      !Number.isFinite(Date.parse(parsed.issuedAt))
    ) {
      return null;
    }

    if (parsed.plan === 'lifetime') {
      if (parsed.expiresAt !== undefined || parsed.campaignId !== undefined) {
        return null;
      }
      return parsed as unknown as LifetimeReceiptPayload;
    }

    if (parsed.plan === 'promotional') {
      if (
        typeof parsed.campaignId !== 'string' ||
        !parsed.campaignId ||
        typeof parsed.expiresAt !== 'string' ||
        !Number.isFinite(Date.parse(parsed.expiresAt))
      ) {
        return null;
      }
      return parsed as unknown as PromotionalReceiptPayload;
    }

    return null;
  } catch {
    return null;
  }
}
