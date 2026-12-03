import type {
  ActivationReceiptPayload,
  LifetimeReceiptPayload,
  PromotionalReceiptPayload,
  ServerTimeAttestationPayload,
} from './types';

export function normalizeLicenseKey(rawKey: string): string {
  const cleaned = rawKey.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('DP') && cleaned.length === 14) {
    return `DP-${cleaned.slice(2, 6)}-${cleaned.slice(6, 10)}-${cleaned.slice(10, 14)}`;
  }
  return rawKey.trim().toUpperCase();
}

export function isValidLicenseKeyFormat(normalizedKey: string): boolean {
  return /^DP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalizedKey);
}

export function normalizePromoCode(rawCode: string): string {
  return rawCode.trim().toUpperCase();
}

export function isValidPromoCodeFormat(normalizedCode: string): boolean {
  return /^[A-Z0-9]{4,32}$/.test(normalizedCode) && !/^DP[A-Z0-9]{12}$/.test(normalizedCode);
}

/**
 * Normalizes either a Lifetime key (DP-XXXX-XXXX-XXXX) or a promotional campaign code (e.g. PROMO2027).
 */
export function normalizeActivationInput(rawInput: string): string {
  const normalizedLifetime = normalizeLicenseKey(rawInput);
  if (isValidLicenseKeyFormat(normalizedLifetime)) {
    return normalizedLifetime;
  }
  return normalizePromoCode(rawInput);
}

function base64UrlToUint8Array(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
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

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable in this environment.');
  }
  return subtle;
}

async function verifyCompactSignatureParts(
  payloadB64: string,
  signatureB64: string,
  publicKeyPem: string
): Promise<boolean> {
  if (!payloadB64 || !signatureB64 || !publicKeyPem) return false;

  try {
    const subtle = getSubtleCrypto();
    const publicKey = await subtle.importKey(
      'spki',
      pemToArrayBuffer(publicKeyPem),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    const signingInput = new TextEncoder().encode(payloadB64);
    const signatureBytes = base64UrlToUint8Array(signatureB64);

    return await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      signatureBytes,
      signingInput
    );
  } catch {
    return false;
  }
}

async function verifyCompactSignedToken(
  token: string,
  publicKeyPem: string
): Promise<Record<string, unknown> | null> {
  if (!token || !publicKeyPem) return null;

  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, signatureB64] = parts;

    const signatureValid = await verifyCompactSignatureParts(payloadB64, signatureB64, publicKeyPem);
    if (!signatureValid) return null;

    const payloadJson = new TextDecoder().decode(base64UrlToUint8Array(payloadB64));
    const parsed = JSON.parse(payloadJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Generates a 32-byte cryptographically random lowercase hex nonce for signing healthchecks.
 */
export function generateHealthcheckNonce(): string {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error('Cryptographic random generator is unavailable.');
  }
  const bytes = new Uint8Array(32);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Verifies an ECDSA P-256 (SHA-256) signing-healthcheck signature over the exact
 * returned base64url payload bytes (without reconstructing or modifying payload bytes)
 * and confirms the decoded payload matches the expected purpose and client nonce.
 */
export async function verifyHealthcheckSignature(
  payload: string,
  signature: string,
  expectedNonce: string,
  publicKeyPem: string
): Promise<boolean> {
  if (
    typeof payload !== 'string' ||
    typeof signature !== 'string' ||
    typeof expectedNonce !== 'string' ||
    !/^[0-9a-f]{32,64}$/.test(expectedNonce) ||
    !payload ||
    !signature ||
    !publicKeyPem
  ) {
    return false;
  }

  const signatureValid = await verifyCompactSignatureParts(payload, signature, publicKeyPem);
  if (!signatureValid) return false;

  try {
    const payloadJson = new TextDecoder().decode(base64UrlToUint8Array(payload));
    const parsed = JSON.parse(payloadJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }
    const obj = parsed as Record<string, unknown>;
    return (
      Object.keys(obj).length === 3 &&
      obj.v === 1 &&
      obj.purpose === 'signing_healthcheck' &&
      obj.nonce === expectedNonce
    );
  } catch {
    return false;
  }
}

/**
 * Verifies an ECDSA P-256 (SHA-256) signed activation receipt (Lifetime or Promotional)
 * offline using Web Crypto API, and strictly enforces deviceId binding.
 */
export async function verifyOfflineReceipt(
  receiptToken: string,
  expectedDeviceId: string,
  publicKeyPem: string
): Promise<ActivationReceiptPayload | null> {
  if (!receiptToken || !expectedDeviceId || !publicKeyPem) return null;

  const parsed = await verifyCompactSignedToken(receiptToken, publicKeyPem);
  if (!parsed) return null;

  if (
    parsed.v !== 1 ||
    typeof parsed.licenseId !== 'string' ||
    !parsed.licenseId ||
    typeof parsed.keyPrefix !== 'string' ||
    !parsed.keyPrefix ||
    typeof parsed.deviceId !== 'string' ||
    parsed.deviceId !== expectedDeviceId ||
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
}

const MAX_ATTESTATION_TIMESTAMP_DRIFT_MS = 60 * 1000; // serverTime vs issuedAt max delta

/**
 * Verifies an ECDSA P-256 signed server-time attestation bound to expectedDeviceId.
 */
export async function verifyServerTimeAttestation(
  token: string,
  expectedDeviceId: string,
  publicKeyPem: string
): Promise<ServerTimeAttestationPayload | null> {
  if (!token || !expectedDeviceId || !publicKeyPem) return null;

  const parsed = await verifyCompactSignedToken(token, publicKeyPem);
  if (!parsed) return null;

  if (
    parsed.v !== 1 ||
    parsed.type !== 'time_sync' ||
    typeof parsed.deviceId !== 'string' ||
    parsed.deviceId !== expectedDeviceId ||
    typeof parsed.serverTime !== 'string' ||
    typeof parsed.issuedAt !== 'string' ||
    typeof parsed.nonce !== 'string' ||
    parsed.nonce.length < 8 ||
    parsed.nonce.length > 128 ||
    typeof parsed.seq !== 'number' ||
    !Number.isSafeInteger(parsed.seq) ||
    parsed.seq < 1
  ) {
    return null;
  }

  const serverTimeMs = Date.parse(parsed.serverTime);
  const issuedAtMs = Date.parse(parsed.issuedAt);
  if (!Number.isFinite(serverTimeMs) || !Number.isFinite(issuedAtMs)) {
    return null;
  }

  if (Math.abs(serverTimeMs - issuedAtMs) > MAX_ATTESTATION_TIMESTAMP_DRIFT_MS) {
    return null;
  }

  return parsed as unknown as ServerTimeAttestationPayload;
}
