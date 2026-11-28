/**
 * All tunable weights and thresholds in one place.
 * Principle: no single signal reaches the action thresholds on its own;
 * only a combination of signals triggers friction.
 */
export const RISK = {
  /** how long context stays relevant */
  windows: {
    activeCallMinutes: 30,
    recentSmsMinutes: 30,
    creditMatchMinutes: 15,
  },

  payment: {
    warnAt: 50,
    delayAt: 80,
    delayMinutes: Number(process.env.DELAY_MINUTES ?? 15),
    weights: {
      payeeFlagged: 40,
      onCallWithStranger: 25,
      payingThePersonOnTheCall: 10,
      firstPaymentToPayee: 15,
      recentFakeCredit: 30,
      amountMatchesFakeCredit: 20,
      recentScamAskSms: 15,
      balanceContradictsClaim: 10,
      trustedPair: -50,
    },
  },

  request: {
    warnAt: 50,
    rejectAt: 80,
    weights: {
      requesterFlagged: 40,
      onCallWithRequester: 30,
      requesterIsStranger: 15,
      scamAskInReference: 25,
      recentFakeCredit: 20,
      trustedPair: -50,
    },
  },

  sms: {
    warnAt: 35,
    rejectAt: 70,
    weights: {
      senderFlagged: 40,
      spoofedCreditAlert: 70,
      creditNotFound: 40,
      balanceMismatch: 25,
      patternHit: 20,
      ask: {
        send_back: 30,
        share_code: 25,
        approve_prompt: 25,
        unblock_fee: 25,
        prize: 15,
        urgency: 5,
      } as Record<string, number>,
    },
  },

  menu: { warnAt: 50 },

  intel: {
    /** distinct reporters before a number is auto-blocked without analyst review */
    autoBlockReporters: Number(process.env.AUTO_BLOCK_REPORTERS ?? 3),
    /** approved-pattern terms that must appear in a text to count as a hit */
    patternTermHits: 2,
  },
};

export function officialSenders(): string[] {
  return (process.env.OFFICIAL_SMS_SENDERS ?? 'MobileMoney,MTN MoMo,MTNMoMo,MoMo,TelecelCash,Telecel Cash,AT Money,ATMoney')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function defaultBlockOptIn(): boolean {
  return (process.env.DEFAULT_BLOCK_OPT_IN ?? 'true') === 'true';
}

/** Short, plain-language messages that fit a USSD screen. */
export const MESSAGES = {
  paymentQuestion:
    'Is someone on the phone telling you to do this? If yes, cancel. Real mistakes are reversed by your network, not by you.',
  paymentDelay:
    'Paused for your safety. Is someone on the phone telling you to do this? Hang up and call your network on its official number to check.',
  requestQuestion:
    'Is someone on the phone telling you to approve this? Approving SENDS money out of your wallet. It is not a refund.',
  callFlagged: 'Warning: this number has been reported for mobile money scams. Never send money or share a code.',
  smsFakeCredit: 'MoMo Shield: no matching money arrived in your wallet. Check your balance yourself. Do not send any money back.',
  smsScamAsk: 'MoMo Shield: possible scam. Never send money back, share a code or approve a prompt for a stranger.',
  menuDuringCall: 'Is someone on the phone telling you to open MoMo? Hang up before you continue.',
};
