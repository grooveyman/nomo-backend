import { createHmac } from 'crypto';

/**
 * Normalises a phone number / MSISDN to digits only, Ghana-style international
 * format where possible (0241234567 -> 233241234567).
 */
export function normalizeMsisdn(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    return normalizeMsisdn(o.msisdn ?? o.number ?? o.phone ?? o.id);
  }
  const s = String(raw).trim();
  if (!s) return undefined;
  const digits = s.replace(/\D/g, '');
  // Alphanumeric sender IDs (e.g. "MobileMoney") are kept as lower-case text.
  if (!digits) return s.toLowerCase();
  if (digits.length === 10 && digits.startsWith('0')) return '233' + digits.slice(1);
  return digits;
}

/** One-way pseudonym for an opaque identifier such as an app's anonymous device ID. */
export function hashOpaque(raw: string): string {
  const secret = process.env.HASH_SECRET ?? 'momo-shield-dev-secret';
  return createHmac('sha256', secret).update(`device:${raw.trim()}`).digest('hex').slice(0, 32);
}

/**
 * One-way pseudonym for a customer number. Customer numbers are never stored
 * in clear text; equality checks still work because the hash is deterministic.
 */
export function hashId(raw: unknown): string | undefined {
  const n = normalizeMsisdn(raw);
  if (!n) return undefined;
  const secret = process.env.HASH_SECRET ?? 'momo-shield-dev-secret';
  return createHmac('sha256', secret).update(n).digest('hex').slice(0, 32);
}
