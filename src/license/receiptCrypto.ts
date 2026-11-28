import type { ActivationReceiptPayload } from './types';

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

/**
 * Verifies an ECDSA P-256 (SHA-256) signed activation receipt offline using Web Crypto API.
 * Also enforces that the receipt's bound deviceId matches the current device.
 */
export async function verifyOfflineReceipt(
  receiptToken: string,
  expectedDeviceId: string,
  publicKeyPem: string
): Promise<ActivationReceiptPayload | null> {
  if (!receiptToken || !expectedDeviceId || !publicKeyPem) return null;

  try {
    const parts = receiptToken.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, signatureB64] = parts;
    if (!payloadB64 || !signatureB64) return null;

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

    const signatureValid = await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      signatureBytes,
      signingInput
    );

    if (!signatureValid) return null;

    const payloadJson = new TextDecoder().decode(base64UrlToUint8Array(payloadB64));
    const parsed = JSON.parse(payloadJson) as Partial<ActivationReceiptPayload>;

    if (
      parsed.v !== 1 ||
      typeof parsed.licenseId !== 'string' ||
      !parsed.licenseId ||
      typeof parsed.keyPrefix !== 'string' ||
      typeof parsed.deviceId !== 'string' ||
      parsed.plan !== 'lifetime' ||
      typeof parsed.issuedAt !== 'string'
    ) {
      return null;
    }

    // Strict device binding check
    if (parsed.deviceId !== expectedDeviceId) {
      return null;
    }

    return parsed as ActivationReceiptPayload;
  } catch {
    return null;
  }
}
