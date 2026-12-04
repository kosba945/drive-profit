const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

export const EGYPTIAN_E164_REGEX = /^\+201[0125][0-9]{8}$/;

/**
 * Normalizes and validates a customer full name (Arabic or Latin script, 2–120 chars).
 * Rejects control characters and digit/punctuation-only strings.
 */
export function normalizeCustomerName(rawName: unknown): string | null {
  if (typeof rawName !== 'string') return null;
  if (/[\u0000-\u001F\u007F\u2028\u2029]/.test(rawName)) return null;
  const cleaned = rawName
    .replace(/[ \u00A0\u1680\u2000-\u200B\u202F\u205F\u3000\uFEFF]+/g, ' ')
    .replace(/^ +| +$/g, '');
  if (cleaned.length < 2 || cleaned.length > 120) return null;

  const letterMatches = cleaned.match(/\p{L}/gu);
  if (!letterMatches || letterMatches.length < 2) return null;

  return cleaned;
}

/**
 * Converts Arabic-Indic and Eastern Arabic digits into ASCII 0-9.
 */
export function toAsciiDigits(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9) {
      out += String(code - ARABIC_INDIC_ZERO);
    } else if (code >= EXTENDED_ARABIC_INDIC_ZERO && code <= EXTENDED_ARABIC_INDIC_ZERO + 9) {
      out += String(code - EXTENDED_ARABIC_INDIC_ZERO);
    } else {
      out += input[i];
    }
  }
  return out;
}

/**
 * Validates and normalizes Egyptian mobile numbers into E.164 format (+201XXXXXXXXX).
 * Accepts: 01XXXXXXXXX, 1XXXXXXXXX, +201XXXXXXXXX, 00201XXXXXXXXX, 201XXXXXXXXX
 * (with optional spaces, hyphens, parentheses, or Arabic-Indic digits).
 */
export function normalizeEgyptianPhone(rawPhone: unknown): string | null {
  if (typeof rawPhone !== 'string') return null;

  const cleaned = toAsciiDigits(rawPhone)
    .replace(/[\u200E\u200F\u202A-\u202E\s\-().]/g, '')
    .trim();

  if (!cleaned) return null;

  let nationalPart: string | null = null;
  if (cleaned.startsWith('+20')) {
    nationalPart = cleaned.slice(3);
  } else if (cleaned.startsWith('0020')) {
    nationalPart = cleaned.slice(4);
  } else if (cleaned.startsWith('20') && cleaned.length === 12) {
    nationalPart = cleaned.slice(2);
  } else if (cleaned.startsWith('01') && cleaned.length === 11) {
    nationalPart = cleaned.slice(1);
  } else if (cleaned.startsWith('1') && cleaned.length === 10) {
    nationalPart = cleaned;
  }

  if (!nationalPart || !/^1[0125][0-9]{8}$/.test(nationalPart)) {
    return null;
  }

  return `+20${nationalPart}`;
}

export function isValidEgyptianE164(phone: unknown): phone is string {
  return typeof phone === 'string' && EGYPTIAN_E164_REGEX.test(phone);
}

export function formatEgyptianPhoneDisplay(phone: string): string {
  const normalized = normalizeEgyptianPhone(phone);
  if (!normalized) return phone;
  // +20 10 2068 6336
  return `+20 ${normalized.slice(3, 5)} ${normalized.slice(5, 9)} ${normalized.slice(9)}`;
}

/**
 * Matches stored E.164 or legacy local contact strings against Admin search queries
 * (supports +2010..., 010..., 10..., Arabic numerals, and spaces/dashes).
 */
export function matchesEgyptianPhoneQuery(
  storedPhone: string | null | undefined,
  rawQuery: string
): boolean {
  if (!storedPhone) return false;
  const trimmedQuery = rawQuery.trim();
  if (!trimmedQuery) return true;

  if (storedPhone.toLowerCase().includes(trimmedQuery.toLowerCase())) {
    return true;
  }

  const normalizedQuery = normalizeEgyptianPhone(trimmedQuery);
  const normalizedStored = normalizeEgyptianPhone(storedPhone);
  if (normalizedQuery && normalizedStored && normalizedQuery === normalizedStored) {
    return true;
  }

  const queryDigits = toAsciiDigits(trimmedQuery).replace(/\D/g, '');
  if (!queryDigits) return false;

  const storedDigits = toAsciiDigits(storedPhone).replace(/\D/g, '');
  if (storedDigits.includes(queryDigits)) return true;

  // Match local "010..." query against stored "2010..."
  if (normalizedStored) {
    const localDigits = `0${normalizedStored.slice(3)}`;
    if (localDigits.includes(queryDigits)) return true;
  }

  return false;
}
