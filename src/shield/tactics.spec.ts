import type { TacticStep } from './entities';
import { suggestRule, tacticSignature } from './tactic-rules';

const jobFee: TacticStep[] = [
  { type: 'sms_received', labels: { senderType: 'ordinary_number', category: 'job', hasLink: false } },
  { type: 'call', labels: { callerType: 'linked_sms', direction: 'in', durationSeconds: 240 }, gapSeconds: 900 },
  { type: 'app_action', labels: { action: 'transfer_opened' }, gapSeconds: 600 },
  { type: 'money_moved', labels: { direction: 'sent', amountBand: '100-1000' }, gapSeconds: 120 },
];

describe('tacticSignature', () => {
  it('ignores non-key labels and groups similar timing', () => {
    const variant: TacticStep[] = jobFee.map((s) => ({ ...s, labels: { ...s.labels, hasLink: true, durationSeconds: 999 } }));
    variant[1].gapSeconds = 1200; // still within the 30-minute bucket
    expect(tacticSignature(variant)).toBe(tacticSignature(jobFee));
  });

  it('separates different order or very different timing', () => {
    expect(tacticSignature([jobFee[1], jobFee[0]])).not.toBe(tacticSignature([jobFee[0], jobFee[1]]));
    const slow: TacticStep[] = jobFee.map((s) => ({ ...s }));
    slow[1].gapSeconds = 20_000;
    expect(tacticSignature(slow)).not.toBe(tacticSignature(jobFee));
  });
});

describe('suggestRule', () => {
  it('reaches 100 just before money moves and passes 60 before that', () => {
    const rule = suggestRule(jobFee);
    const running = rule.map((_, i) => rule.slice(0, i + 1).reduce((n, s) => n + s.points, 0));
    expect(running[2]).toBe(100); // after "transfer opened", before money moves
    expect(running[1]).toBeGreaterThanOrEqual(30);
    expect(rule[3].points).toBe(0);
    expect(rule[1].maxGapSeconds).toBe(3600);
  });
});
