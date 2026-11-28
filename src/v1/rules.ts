/*
 * Pure server rules from Part A6 (no framework imports), unit-tested directly.
 */
import type { CorrectionReason, Level, NumberStatus } from './enums';

export const RULES = {
  windowDays: 30,
  confirmReporters: 3,
  disputeUnblockers: 2,
  candidateDevices: 3,
  sharedMin: -30,
  sharedMax: 50,
};

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** Report received (A6). */
export function statusAfterReport(current: NumberStatus | null, reporters30d: number, unblockers30d: number): NumberStatus {
  if (current === 'UNDER_REVIEW' || current === 'CLEARED') return current; // reviewers decide
  if (reporters30d >= RULES.confirmReporters) {
    return unblockers30d >= RULES.disputeUnblockers ? 'UNDER_REVIEW' : 'CONFIRMED';
  }
  return 'REPORTED';
}

/** Unblock received (A6). */
export function statusAfterUnblock(current: NumberStatus, unblockers30d: number): NumberStatus {
  if (unblockers30d >= RULES.disputeUnblockers && (current === 'REPORTED' || current === 'CONFIRMED')) return 'UNDER_REVIEW';
  return current;
}

/** Which sync list a status puts the number in. */
export function syncListOf(status: NumberStatus | null): 'confirmed' | 'reported' | null {
  if (status === 'CONFIRMED') return 'confirmed';
  if (status === 'REPORTED' || status === 'UNDER_REVIEW') return 'reported';
  return null;
}

/** Outcome -> correction vote (A6). */
export function voteFor(outcome: string, level: Level | string): { reason: CorrectionReason; delta: number } | null {
  if (outcome === 'MISSED_SCAM' && (level === 'LOW' || level === 'MEDIUM')) return { reason: 'MISSED_SCAM', delta: 10 };
  if (outcome === 'FALSE_ALARM' && level === 'HIGH') return { reason: 'FALSE_ALARM_HIGH', delta: -10 };
  if (outcome === 'FALSE_ALARM' && level === 'MEDIUM') return { reason: 'FALSE_ALARM_MEDIUM', delta: -5 };
  return null;
}

/** Proposed shared adjustment, or null when the limits block the change. */
export function proposeAdjustment(current: number, delta: number): number | null {
  const proposed = clamp(current + delta, RULES.sharedMin, RULES.sharedMax);
  return proposed === current ? null : proposed;
}

export interface TacticAnswers {
  start_channel: string;
  posed_as: string;
  claim: string;
  asked_to: string[];
}

/** group_key = start_channel|posed_as|claim|asked_to sorted and joined by "," */
export function tacticGroupKey(r: TacticAnswers): string {
  return [r.start_channel, r.posed_as, r.claim, [...r.asked_to].sort().join(',')].join('|');
}

/** e.g. "WHATSAPP · EMPLOYER · JOB · SEND_MONEY" */
export function tacticSummary(r: TacticAnswers): string {
  return [r.start_channel, r.posed_as, r.claim, [...r.asked_to].sort().join(' + ')].join(' · ');
}

/** suggested_required_items mapping for tactic reports (A6). */
export function suggestItems(r: TacticAnswers): string[] {
  const items = new Set<string>();
  if (r.claim === 'MISTAKEN_TRANSFER') items.add('BAIT_FAKE_ALERT');
  if (['PRIZE', 'JOB', 'LOAN'].includes(r.claim) && r.start_channel === 'SMS') items.add('BAIT_SMISHING');
  if (r.start_channel === 'SMS' || r.start_channel === 'CALL') items.add('CALLER_UNFAMILIAR');
  if (r.asked_to.some((a) => ['SHARE_CODE', 'APPROVE_PROMPT', 'ENTER_PIN'].includes(a))) items.add('ACTION_AUTH_DURING_CALL');
  if (r.asked_to.includes('SEND_MONEY')) items.add('ACTION_MENU_DURING_CALL');
  const order = ['BAIT_FAKE_ALERT', 'BAIT_SMISHING', 'CALLER_UNFAMILIAR', 'ACTION_MENU_DURING_CALL', 'ACTION_AUTH_DURING_CALL'];
  return order.filter((i) => items.has(i));
}
