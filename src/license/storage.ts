import type { StoredLicenseRecord } from './types';

export const DEVICE_ID_STORAGE_KEY = 'drive-profit-device-id-v1';
export const LICENSE_RECEIPT_STORAGE_KEY = 'drive-profit-license-receipt-v1';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStore(): KeyValueStore | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getOrCreateDeviceId(store: KeyValueStore | null = getDefaultStore()): string {
  if (store) {
    try {
      const existing = store.getItem(DEVICE_ID_STORAGE_KEY);
      if (existing && existing.length >= 8) {
        return existing;
      }
      const fresh = `dev_${generateUuid()}`;
      store.setItem(DEVICE_ID_STORAGE_KEY, fresh);
      return fresh;
    } catch {
      // fallback below
    }
  }
  return `dev_${generateUuid()}`;
}

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Unknown Device';
  const ua = navigator.userAgent || '';
  const isIphone = /iPhone/i.test(ua);
  const isIpad = /iPad/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isMac = /Macintosh/i.test(ua);
  const isWindows = /Windows/i.test(ua);

  const os = isIphone
    ? 'iPhone'
    : isIpad
      ? 'iPad'
      : isAndroid
        ? 'Android'
        : isMac
          ? 'macOS'
          : isWindows
            ? 'Windows'
            : 'Browser';

  const browser = /CriOS|Chrome/i.test(ua)
    ? 'Chrome'
    : /Safari/i.test(ua)
      ? 'Safari'
      : /Firefox/i.test(ua)
        ? 'Firefox'
        : 'Web';

  return `${os} (${browser})`;
}

export function loadStoredLicense(
  store: KeyValueStore | null = getDefaultStore()
): StoredLicenseRecord | null {
  if (!store) return null;
  try {
    const raw = store.getItem(LICENSE_RECEIPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredLicenseRecord>;
    if (typeof parsed.receipt !== 'string' || !parsed.receipt) {
      return null;
    }
    return {
      receipt: parsed.receipt,
      activatedAt: typeof parsed.activatedAt === 'string' ? parsed.activatedAt : new Date().toISOString(),
      lastVerifiedAt: typeof parsed.lastVerifiedAt === 'string' ? parsed.lastVerifiedAt : null,
    };
  } catch {
    return null;
  }
}

export function saveStoredLicense(
  record: StoredLicenseRecord,
  store: KeyValueStore | null = getDefaultStore()
): void {
  if (!store) return;
  store.setItem(LICENSE_RECEIPT_STORAGE_KEY, JSON.stringify(record));
}

export function clearStoredLicense(store: KeyValueStore | null = getDefaultStore()): void {
  if (!store) return;
  store.removeItem(LICENSE_RECEIPT_STORAGE_KEY);
}
