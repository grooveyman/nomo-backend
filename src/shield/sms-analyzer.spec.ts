import { analyzeText, scrubPersonalData } from './sms-analyzer';

describe('analyzeText', () => {
  it('reads a fake credit alert with amount and balance', () => {
    const a = analyzeText(
      'Payment received for GHS 450.00 from KOFI MENSAH. Current Balance: GHS 470.50. Transaction ID: 7788.',
    );
    expect(a.isCreditClaim).toBe(true);
    expect(a.claimedAmount).toBe(450);
    expect(a.claimedBalance).toBe(470.5);
  });

  it('spots the "send it back" ask', () => {
    const a = analyzeText('Please I sent 200 cedis to your number by mistake, kindly send it back. It was for my mother.');
    expect(a.scamAsks).toContain('send_back');
    expect(a.claimedAmount).toBe(200);
  });

  it('spots code and approval asks', () => {
    expect(analyzeText('Read me the code we just sent to verify your account').scamAsks).toContain('share_code');
    expect(analyzeText('Approve the prompt on your phone to receive your refund').scamAsks).toContain('approve_prompt');
    expect(analyzeText('Your wallet has been blocked. Pay GHS 20 to unblock your account').scamAsks).toContain(
      'unblock_fee',
    );
  });

  it('spots "approve to receive" wording', () => {
    expect(analyzeText('Approve to receive your refund of GHS 200').scamAsks).toContain('approve_to_receive');
    expect(analyzeText('Your refund is ready, accept the prompt').scamAsks).toContain('approve_to_receive');
    expect(analyzeText('Payment for order 1043, Bonsu Kenkey Spot').scamAsks).not.toContain('approve_to_receive');
  });

  it('does not flag an ordinary message', () => {
    const a = analyzeText('See you at church on Sunday, bring the books.');
    expect(a.isCreditClaim).toBe(false);
    expect(a.scamAsks).toEqual([]);
  });
});

describe('scrubPersonalData', () => {
  it('removes phone numbers but keeps amounts', () => {
    expect(scrubPersonalData('Call 024 123 4567 and send GHS 1,500.00')).toBe('Call [NUMBER] and send GHS 1,500.00');
  });
});
