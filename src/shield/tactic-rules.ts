import type { TacticRuleStep, TacticStep } from './entities';

/* Pure tactic logic (no framework imports), shared by the service and unit tests. */

/** Labels that define "the same step" when grouping. Others are kept on the report but ignored for grouping. */
const KEY_LABELS: Record<string, string[]> = {
  sms_received: ['senderType', 'category'],
  call: ['callerType', 'direction'],
  code_arrived: ['codeType'],
  transaction_started: ['transactionType', 'startedBy'],
  approval_prompt: ['promptType'],
  money_moved: ['direction', 'linkedToEarlierEvent'],
  app_action: ['action'],
  contact: ['channel', 'claimedIdentity'],
  offer: ['offer'],
  ask: ['ask'],
};

/** Steps where money actually leaves; the tactic should reach 100 just before them. */
const HARMFUL = new Set(['money_moved', 'approval_prompt', 'transaction_started']);

function gapBucket(seconds?: number): string {
  if (seconds === undefined || seconds === null) return '';
  if (seconds <= 300) return '5m';
  if (seconds <= 1800) return '30m';
  if (seconds <= 7200) return '2h';
  return 'long';
}

const BUCKET_MAX: Record<string, number | null> = { '5m': 600, '30m': 3600, '2h': 3 * 3600, long: null, '': null };

function keyLabels(step: TacticStep): Record<string, string | number | boolean> {
  const keys = KEY_LABELS[step.type] ?? [];
  const out: Record<string, string | number | boolean> = {};
  for (const k of keys) if (step.labels?.[k] !== undefined) out[k] = step.labels[k];
  return out;
}

/** Same steps, same order, similar timing -> same signature. */
export function tacticSignature(steps: TacticStep[]): string {
  return steps
    .map((s, i) => {
      const labels = Object.entries(keyLabels(s))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join(',');
      const gap = i === 0 ? '' : `@${gapBucket(s.gapSeconds)}`;
      return `${s.type}${labels ? `[${labels}]` : ''}${gap}`;
    })
    .join('>');
}

/**
 * Suggested points: the steps before the first harmful step share 100 points,
 * growing towards the end, so the score passes 60 (warning) before the harmful
 * step and reaches 100 at the step just before money moves. Harmful steps get 0
 * (by then the main rule or the provider takes over). Reviewers can adjust.
 */
export function suggestRule(steps: TacticStep[]): TacticRuleStep[] {
  const firstHarm = steps.findIndex((s, i) => i > 0 && HARMFUL.has(s.type));
  const scoring = firstHarm === -1 ? steps.length : firstHarm;
  const weights = steps.map((_, i) => (i < scoring ? i + 1 : 0));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let running = 0;
  return steps.map((s, i) => {
    let points = Math.round((weights[i] / total) * 100);
    if (i === scoring - 1) points = 100 - running; // land exactly on 100
    if (i >= scoring) points = 0;
    running += points;
    return { type: s.type, labels: keyLabels(s), maxGapSeconds: i === 0 ? null : BUCKET_MAX[gapBucket(s.gapSeconds)], points };
  });
}
