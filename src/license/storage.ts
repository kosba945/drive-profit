import type {
  ServerTimeAttestationPayload,
  StoredClockState,
  StoredLicenseRecord,
} from './types';

export const DEVICE_ID_STORAGE_KEY = 'drive-profit-device-id-v1';
export const LICENSE_RECEIPT_STORAGE_KEY = 'drive-profit-license-receipt-v1';
export const CLOCK_HWM_STORAGE_KEY = 'drive-profit-clock-hwm-v1';

const META_DB_NAME = 'DriveProfitMetaDB';
const META_STORE_NAME = 'meta';
const META_CLOCK_KEY = 'clock_hwm';
const MAX_SEEN_NONCES = 50;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ClockMirrorStore {
  read(): Promise<StoredClockState | null>;
  write(state: StoredClockState): Promise<void>;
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

// ── Monotonic Clock High-Water Mark & Replay-Protected Attestation Storage ───

export function emptyClockState(): StoredClockState {
  return {
    maxObservedTimeMs: 0,
    maxTrustedServerTimeMs: 0,
    lastAttestationSeq: 0,
    seenNonces: [],
  };
}

function sanitizeClockState(raw: unknown): StoredClockState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Partial<StoredClockState>;
  const maxObservedTimeMs =
    typeof obj.maxObservedTimeMs === 'number' && Number.isFinite(obj.maxObservedTimeMs) && obj.maxObservedTimeMs >= 0
      ? obj.maxObservedTimeMs
      : 0;
  const maxTrustedServerTimeMs =
    typeof obj.maxTrustedServerTimeMs === 'number' &&
    Number.isFinite(obj.maxTrustedServerTimeMs) &&
    obj.maxTrustedServerTimeMs >= 0
      ? obj.maxTrustedServerTimeMs
      : 0;
  const lastAttestationSeq =
    typeof obj.lastAttestationSeq === 'number' &&
    Number.isSafeInteger(obj.lastAttestationSeq) &&
    obj.lastAttestationSeq >= 0
      ? obj.lastAttestationSeq
      : 0;
  const seenNonces = Array.isArray(obj.seenNonces)
    ? obj.seenNonces
        .filter((n): n is string => typeof n === 'string' && n.length > 0)
        .slice(-MAX_SEEN_NONCES)
    : [];

  return {
    maxObservedTimeMs: Math.max(maxObservedTimeMs, maxTrustedServerTimeMs),
    maxTrustedServerTimeMs,
    lastAttestationSeq,
    seenNonces,
  };
}

/**
 * Monotonically merges two ClockState snapshots — high-water marks NEVER decrease.
 */
export function mergeClockStates(
  a: StoredClockState | null | undefined,
  b: StoredClockState | null | undefined
): StoredClockState {
  const left = a ?? emptyClockState();
  const right = b ?? emptyClockState();

  const maxTrustedServerTimeMs = Math.max(left.maxTrustedServerTimeMs, right.maxTrustedServerTimeMs);
  const maxObservedTimeMs = Math.max(
    left.maxObservedTimeMs,
    right.maxObservedTimeMs,
    maxTrustedServerTimeMs
  );
  const lastAttestationSeq = Math.max(left.lastAttestationSeq, right.lastAttestationSeq);

  const seenSet = new Set<string>([...left.seenNonces, ...right.seenNonces]);
  const seenNonces = Array.from(seenSet).slice(-MAX_SEEN_NONCES);

  return {
    maxObservedTimeMs,
    maxTrustedServerTimeMs,
    lastAttestationSeq,
    seenNonces,
  };
}

function createIndexedDbClockMirror(): ClockMirrorStore | null {
  if (typeof indexedDB === 'undefined') return null;

  const openDb = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(META_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(META_STORE_NAME)) {
          db.createObjectStore(META_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

  return {
    async read(): Promise<StoredClockState | null> {
      try {
        const db = await openDb();
        try {
          const val = await new Promise<unknown>((resolve, reject) => {
            const tx = db.transaction(META_STORE_NAME, 'readonly');
            const req = tx.objectStore(META_STORE_NAME).get(META_CLOCK_KEY);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          return sanitizeClockState(val);
        } finally {
          db.close();
        }
      } catch {
        return null;
      }
    },
    async write(state: StoredClockState): Promise<void> {
      try {
        const db = await openDb();
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(META_STORE_NAME, 'readwrite');
            tx.objectStore(META_STORE_NAME).put(state, META_CLOCK_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
      } catch {
        // ignore mirror write failures (e.g. private browsing restrictions)
      }
    },
  };
}

export function loadClockStateSync(
  store: KeyValueStore | null = getDefaultStore()
): StoredClockState {
  if (!store) return emptyClockState();
  try {
    const raw = store.getItem(CLOCK_HWM_STORAGE_KEY);
    if (!raw) return emptyClockState();
    return sanitizeClockState(JSON.parse(raw)) ?? emptyClockState();
  } catch {
    return emptyClockState();
  }
}

export async function loadPersistentClockState(
  store?: KeyValueStore | null,
  mirror?: ClockMirrorStore | null
): Promise<StoredClockState> {
  const kv = store === undefined ? getDefaultStore() : store;
  const fromKv = loadClockStateSync(kv);

  // Only use browser IndexedDB mirror by default when using browser localStorage
  const activeMirror =
    mirror !== undefined ? mirror : store === undefined ? createIndexedDbClockMirror() : null;
  const fromMirror = activeMirror ? await activeMirror.read() : null;

  return mergeClockStates(fromKv, fromMirror);
}

export async function persistMonotonicClockState(
  incoming: StoredClockState,
  store?: KeyValueStore | null,
  mirror?: ClockMirrorStore | null
): Promise<StoredClockState> {
  const existing = await loadPersistentClockState(store, mirror);
  const merged = mergeClockStates(existing, incoming);

  const kv = store === undefined ? getDefaultStore() : store;
  if (kv) {
    try {
      kv.setItem(CLOCK_HWM_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // ignore storage quota errors
    }
  }

  const activeMirror =
    mirror !== undefined ? mirror : store === undefined ? createIndexedDbClockMirror() : null;
  if (activeMirror) {
    await activeMirror.write(merged);
  }

  return merged;
}

export type AttestationApplyResult =
  | { accepted: true; state: StoredClockState }
  | {
      accepted: false;
      reason: 'REPLAYED_NONCE' | 'STALE_SEQ' | 'STALE_SERVER_TIME';
      state: StoredClockState;
    };

/**
 * Validates monotonic sequence & nonce replay resistance before advancing trusted server time.
 * Never lowers maxObservedTimeMs or maxTrustedServerTimeMs.
 */
export function applyVerifiedTimeAttestation(
  current: StoredClockState,
  attestation: ServerTimeAttestationPayload
): AttestationApplyResult {
  if (current.seenNonces.includes(attestation.nonce)) {
    return { accepted: false, reason: 'REPLAYED_NONCE', state: current };
  }

  if (attestation.seq <= current.lastAttestationSeq) {
    return { accepted: false, reason: 'STALE_SEQ', state: current };
  }

  const serverTimeMs = Date.parse(attestation.serverTime);
  if (!Number.isFinite(serverTimeMs) || serverTimeMs < current.maxTrustedServerTimeMs) {
    return { accepted: false, reason: 'STALE_SERVER_TIME', state: current };
  }

  const nextTrusted = Math.max(current.maxTrustedServerTimeMs, serverTimeMs);
  const nextObserved = Math.max(current.maxObservedTimeMs, nextTrusted);
  const nextNonces = [...current.seenNonces, attestation.nonce].slice(-MAX_SEEN_NONCES);

  return {
    accepted: true,
    state: {
      maxObservedTimeMs: nextObserved,
      maxTrustedServerTimeMs: nextTrusted,
      lastAttestationSeq: attestation.seq,
      seenNonces: nextNonces,
    },
  };
}
