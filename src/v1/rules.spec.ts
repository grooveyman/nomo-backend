import { normaliseE164, numberHash } from '../common/phone';
import { proposeAdjustment, statusAfterReport, statusAfterUnblock, suggestItems, syncListOf, tacticGroupKey, tacticSummary, voteFor } from './rules';

describe('Part A3: normalisation', () => {
  it.each([
    ['024 123 4567', '+233241234567'],
    ['233551112222', '+233551112222'],
    ['+233 55 111 2222', '+233551112222'],
    ['(024) 123-4567', '+233241234567'],
    ['', 'PRIVATE'],
    ['withheld', 'PRIVATE'],
    [null, 'PRIVATE'],
  ])('%p -> %p', (input, expected) => {
    expect(normaliseE164(input)).toBe(expected);
  });

  it('rejects anything else', () => {
    expect(normaliseE164('12345')).toBeNull();
    expect(normaliseE164('MobileMoney')).toBeNull();
    expect(normaliseE164('+447700900123')).toBeNull();
  });
});

describe('Part A3: number hash test vectors', () => {
  it('reproduces the vectors with pepper MFS-DEMO-2026', () => {
    expect(numberHash('+233241234567')).toBe('e62025cd03c067948e37e06df7ead6576892ce0f7ac592f48b81ba3eaab28fea');
    expect(numberHash('+233551112222')).toBe('762db6cec1170cd3febb968869ead7a9c4926a4649e924d7cfe2bcc77dae7291');
  });
});

describe('Part A6: number status rules', () => {
  it('report received', () => {
    expect(statusAfterReport(null, 1, 0)).toBe('REPORTED');
    expect(statusAfterReport('REPORTED', 2, 0)).toBe('REPORTED');
    expect(statusAfterReport('REPORTED', 3, 0)).toBe('CONFIRMED');
    expect(statusAfterReport('REPORTED', 3, 1)).toBe('CONFIRMED');
    expect(statusAfterReport('REPORTED', 3, 2)).toBe('UNDER_REVIEW');
    expect(statusAfterReport('UNDER_REVIEW', 9, 0)).toBe('UNDER_REVIEW');
    expect(statusAfterReport('CLEARED', 9, 0)).toBe('CLEARED');
  });

  it('unblock received', () => {
    expect(statusAfterUnblock('CONFIRMED', 1)).toBe('CONFIRMED');
    expect(statusAfterUnblock('CONFIRMED', 2)).toBe('UNDER_REVIEW');
    expect(statusAfterUnblock('REPORTED', 2)).toBe('UNDER_REVIEW');
    expect(statusAfterUnblock('CLEARED', 5)).toBe('CLEARED');
  });

  it('sync lists', () => {
    expect(syncListOf('CONFIRMED')).toBe('confirmed');
    expect(syncListOf('REPORTED')).toBe('reported');
    expect(syncListOf('UNDER_REVIEW')).toBe('reported');
    expect(syncListOf('CLEARED')).toBeNull();
  });
});

describe('Part A6: sequence corrections', () => {
  it('votes', () => {
    expect(voteFor('MISSED_SCAM', 'LOW')).toEqual({ reason: 'MISSED_SCAM', delta: 10 });
    expect(voteFor('MISSED_SCAM', 'MEDIUM')).toEqual({ reason: 'MISSED_SCAM', delta: 10 });
    expect(voteFor('MISSED_SCAM', 'HIGH')).toBeNull();
    expect(voteFor('FALSE_ALARM', 'HIGH')).toEqual({ reason: 'FALSE_ALARM_HIGH', delta: -10 });
    expect(voteFor('FALSE_ALARM', 'MEDIUM')).toEqual({ reason: 'FALSE_ALARM_MEDIUM', delta: -5 });
    expect(voteFor('REAL_SCAM', 'HIGH')).toBeNull();
    expect(voteFor('LIKELY_HONEST', 'MEDIUM')).toBeNull();
  });

  it('clamps to -30..+50 and is blocked at the limit', () => {
    expect(proposeAdjustment(0, 10)).toBe(10);
    expect(proposeAdjustment(45, 10)).toBe(50);
    expect(proposeAdjustment(50, 10)).toBeNull();
    expect(proposeAdjustment(-25, -10)).toBe(-30);
    expect(proposeAdjustment(-30, -5)).toBeNull();
  });
});

describe('Part A6: tactic candidates', () => {
  const report = { start_channel: 'SMS', posed_as: 'EMPLOYER', claim: 'JOB', asked_to: ['SEND_MONEY', 'DIAL_CODE'] };

  it('group key and summary', () => {
    expect(tacticGroupKey(report)).toBe('SMS|EMPLOYER|JOB|DIAL_CODE,SEND_MONEY');
    expect(tacticSummary({ ...report, asked_to: ['SEND_MONEY'] })).toBe('SMS · EMPLOYER · JOB · SEND_MONEY');
  });

  it('suggested items mapping', () => {
    expect(suggestItems({ ...report, asked_to: ['SEND_MONEY'] })).toEqual(['BAIT_SMISHING', 'CALLER_UNFAMILIAR', 'ACTION_MENU_DURING_CALL']);
    expect(suggestItems({ start_channel: 'CALL', posed_as: 'MISTAKEN_SENDER', claim: 'MISTAKEN_TRANSFER', asked_to: ['APPROVE_PROMPT'] })).toEqual([
      'BAIT_FAKE_ALERT',
      'CALLER_UNFAMILIAR',
      'ACTION_AUTH_DURING_CALL',
    ]);
    expect(suggestItems({ start_channel: 'WHATSAPP', posed_as: 'EMPLOYER', claim: 'JOB', asked_to: ['SEND_MONEY'] })).toEqual(['ACTION_MENU_DURING_CALL']);
  });
});
