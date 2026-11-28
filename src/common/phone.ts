import { createHash, createHmac } from 'crypto';

/* ------------------------------------------------------------------ */
/* Spec Part A3: Ghana E.164 normalisation and number hashes.          */
/* ------------------------------------------------------------------ */

const PRIVATE_WORDS = /^(private|hidden|withheld|unknown|anonymous|restricted|\(withheld\))$/i;

/**
 * Normalises to Ghana E.164 (+233XXXXXXXXX), the literal PRIVATE for hidden caller IDs,
 * or null when the input is not a valid Ghana number (the API answers INVALID_NUMBER).
 * Alphanumeric sender IDs are not phone numbers and also return null.
 */
export function normaliseE164(raw: unknown): string | null {
  if (raw === undefined || raw === null) return 'PRIVATE';
  const trimmed = String(raw).trim();
  if (!trimmed || PRIVATE_WORDS.test(trimmed)) return 'PRIVATE';
  const s = trimmed.replace(/[\s\-().]/g, '');
  if (/^0\d{9}$/.test(s)) return '+233' + s.slice(1);
  if (/^233\d{9}$/.test(s)) return '+' + s;
  if (/^\+233\d{9}$/.test(s)) return s;
  return null;
}

/** A normalised number that can be stored, hashed and reported (not PRIVATE, not invalid). */
export function reportableNumber(raw: unknown): string | null {
  const n = normaliseE164(raw);
  return n && n !== 'PRIVATE' ? n : null;
}

export function numberPepper(): string {
  return process.env.NUMBER_HASH_PEPPER ?? 'MFS-DEMO-2026';
}

/** number_hash = lowercase_hex(SHA-256(UTF-8(pepper + ":" + e164_number))) */
export function numberHash(e164: string): string {
  return createHash('sha256').update(`${numberPepper()}:${e164}`, 'utf8').digest('hex');
}

/* ------------------------------------------------------------------ */
/* Network plug-in helpers (sandbox): loose normalisation + pseudonyms */
/* ------------------------------------------------------------------ */

/** Digits-only form used by the sandbox plug-in (0241234567 -> 233241234567). */
export function normalizeMsisdn(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    return normalizeMsisdn(o.msisdn ?? o.number ?? o.phone ?? o.id);
  }
  const s = String(raw).trim();
  if (!s) return undefined;
  const digits = s.replace(/\D/g, '');
  if (!digits) return s.toLowerCase();
  if (digits.length === 10 && digits.startsWith('0')) return '233' + digits.slice(1);
  return digits;
}

/** One-way pseudonym for a customer number seen by the network plug-in. */
export function hashId(raw: unknown): string | undefined {
  const n = normalizeMsisdn(raw);
  if (!n) return undefined;
  const secret = process.env.HASH_SECRET ?? 'momo-shield-dev-secret';
  return createHmac('sha256', secret).update(n).digest('hex').slice(0, 32);
}

/** Converts the plug-in's digits-only form to E.164 when it is a Ghana number. */
export function msisdnToE164(raw: unknown): string | null {
  const d = normalizeMsisdn(raw);
  if (!d || !/^233\d{9}$/.test(d)) return null;
  return '+' + d;
}

/** Ghana mobile prefixes by network (after +233). Ported numbers keep their original prefix, so this is a best guess. */
export const NETWORK_PREFIXES: Record<'MTN' | 'TELECEL' | 'AIRTELTIGO', string[]> = {
  MTN: ['24', '25', '53', '54', '55', '59'],
  TELECEL: ['20', '50'],
  AIRTELTIGO: ['26', '27', '56', '57'],
};

/** The network a Ghana E.164 number belongs to, from its prefix; null when unknown or not Ghanaian. */
export function networkOf(e164: string | null | undefined): 'MTN' | 'TELECEL' | 'AIRTELTIGO' | null {
  const m = /^\+233(\d{2})\d{7}$/.exec(e164 ?? '');
  if (!m) return null;
  for (const [net, prefixes] of Object.entries(NETWORK_PREFIXES)) {
    if (prefixes.includes(m[1])) return net as 'MTN' | 'TELECEL' | 'AIRTELTIGO';
  }
  return null;
}

/** LIKE patterns for a network, for SQL `number LIKE ANY($n)`. */
export function networkPatterns(network: string): string[] {
  return (NETWORK_PREFIXES[network as keyof typeof NETWORK_PREFIXES] ?? []).map((p) => `+233${p}%`);
}
