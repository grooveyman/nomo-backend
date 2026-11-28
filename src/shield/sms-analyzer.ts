/**
 * Pure text analysis for SMS bodies and payment references.
 * No I/O, so it is easy to unit test and to run anywhere.
 */

const MONEY = String.raw`(?:GHS|GH¢|GHC|GH₵|¢|₵)`;
const NUMBER = String.raw`([\d,]+(?:\.\d{1,2})?)`;

const BALANCE_RE = new RegExp(
  String.raw`(?:new\s+|current\s+|available\s+)?bal(?:ance)?\.?\s*(?:is|:)?\s*${MONEY}?\s*${NUMBER}`,
  'i',
);
const AMOUNT_RE = new RegExp(
  String.raw`${MONEY}\s*${NUMBER}|${NUMBER}\s*(?:cedis?|GHS)\b`,
  'i',
);
const CREDIT_RE =
  /\b(you have received|you've received|received|credited|cash[\s-]?in|payment received|has sent you|sent you|deposited)\b/i;

/** Known scam asks. Keys are stable feature names used across the system. */
export const SCAM_ASKS: Record<string, RegExp> = {
  send_back:
    /\b(send|return|refund|reverse|transfer|pay)\b[^.]{0,25}\b(back|it back|the money)\b|\breversal\b|\bwrong(ly)?\s+(number|transfer|account|person)\b|\bmistaken(ly)?\b|\bby mistake\b|\bin error\b/i,
  share_code: /\b(otp|one[\s-]?time|verification code|security code|the code|code sent|pin|token)\b/i,
  /** "Approve to receive": approving a request to pay always sends money out, never in. */
  approve_to_receive:
    /\b(approve|accept|confirm|authori[sz]e)\b[^.]{0,40}\bto\s+(receive|get|claim|collect)\b|\b(refund|reversal|cash\s?back|prize|winnings)\b[^.]{0,40}\b(approve|accept|confirm|prompt)\b/i,
  approve_prompt: /\b(approve|accept|confirm|authori[sz]e)\b[^.]{0,30}\b(prompt|request|pop[\s-]?up|transaction|payment)\b/i,
  unblock_fee:
    /\b(unblock|blocked|suspend(ed)?|deactivat(e|ed)|restore|frozen|freeze)\b[^.]{0,40}\b(account|wallet|sim|number)\b/i,
  prize: /\b(won|winner|promo(tion)?|prize|reward|bonus|lucky)\b/i,
  urgency: /\b(urgent(ly)?|immediately|right now|asap|within \d+\s?(min|mins|minutes|hours?))\b/i,
};

export interface TextAnalysis {
  isCreditClaim: boolean;
  claimedAmount?: number;
  claimedBalance?: number;
  scamAsks: string[];
}

function toNumber(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = parseFloat(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

export function analyzeText(text: string | undefined | null): TextAnalysis {
  const t = (text ?? '').toString();
  if (!t.trim()) return { isCreditClaim: false, scamAsks: [] };

  const balMatch = BALANCE_RE.exec(t);
  const claimedBalance = balMatch ? toNumber(balMatch[1]) : undefined;

  // Look for the credited amount outside the balance clause.
  const withoutBalance = balMatch ? t.replace(balMatch[0], ' ') : t;
  const amtMatch = AMOUNT_RE.exec(withoutBalance);
  const claimedAmount = amtMatch ? toNumber(amtMatch[1] ?? amtMatch[2]) : undefined;

  const isCreditClaim = CREDIT_RE.test(t) && claimedAmount !== undefined;
  const scamAsks = Object.entries(SCAM_ASKS)
    .filter(([, re]) => re.test(t))
    .map(([k]) => k);

  return { isCreditClaim, claimedAmount, claimedBalance, scamAsks };
}

const STOPWORDS = new Set(
  'the and you your for with this that have from are was will has our not but can all any its out who get now just please dear sir madam momo mobile money'.split(
    ' ',
  ),
);

/** Distinctive lower-case words, used to learn new scam scripts from reports. */
export function distinctiveTerms(text: string | undefined | null): string[] {
  const words = (text ?? '')
    .toLowerCase()
    .replace(/\[number\]/g, ' ')
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
  return [...new Set(words)];
}

/** Removes phone numbers, long digit runs and e-mail addresses from free text. */
export function scrubPersonalData(text: string | undefined | null): string | null {
  if (!text) return null;
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]')
    .replace(/\+?\d[\d\s-]{6,}\d/g, '[NUMBER]')
    .slice(0, 500);
}
