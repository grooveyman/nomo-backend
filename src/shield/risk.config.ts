/**
 * All tunable weights and thresholds in one place.
 * Principle: no single signal reaches an action threshold on its own (except a
 * number on the watchlist); only a combination of signals triggers friction.
 */
export const RISK = {
  windows: {
    /** a stranger's call/text counts as "part of this payment's story" for this long */
    recentContactMinutes: 60,
  },

  /** What makes a phone number look like a fraudster's line */
  numberRisk: {
    newSimDays: 7,
    massContactPerDay: 10,
    veryMassContactPerDay: 25,
  },

  call: {
    warnAt: 50,
    weights: { flagged: 40, newSim: 30, noHistory: 10, massCalling: 25, veryMassCalling: 35 },
  },

  sms: {
    warnAt: 50,
    rejectAt: 90,
    weights: {
      flagged: 40,
      newSim: 30,
      noHistory: 10,
      massTexting: 25,
      veryMassTexting: 35,
      // business bulk texts include their words
      spoofedCreditAlert: 60,
      patternHit: 20,
      ask: {
        send_back: 30,
        share_code: 25,
        approve_prompt: 25,
        unblock_fee: 25,
        prize: 25,
        urgency: 5,
      } as Record<string, number>,
    },
  },

  payment: {
    warnAt: 45,
    delayAt: 70,
    delayMinutes: Number(process.env.DELAY_MINUTES ?? 15),
    weights: {
      payeeFlagged: 40,
      onCallWithStranger: 20,
      payingThePersonOnTheCall: 15,
      counterpartyNewSim: 25,
      counterpartyMassContact: 20,
      payeeContactedPayerRecently: 20,
      riskyStrangerContactedPayer: 15,
      firstPaymentToPayee: 15,
      recentSimSwap: 35,
      drainsWallet: 20,
      manyPaymentsToday: 10,
      trustedPair: -60,
    },
    recentSimSwapHours: 72,
    drainShare: 0.8,
    manyPaymentsPerDay: 5,
  },

  receive: {
    rejectAt: 80,
    weights: {
      payeeFlagged: 50,
      riskyAuthorize: 50,
      newWallet: 25,
      manyPayers: 30,
      firstFromPayer: 10,
      largeInflow: 15,
    },
    newWalletDays: 3,
    manyPayersPerDay: 4,
    largeInflowPerDay: 2000,
  },

  request: {
    rejectAt: 60,
    weights: {
      requesterFlagged: 50,
      onCallWithRequester: 35,
      neverPaidRequester: 15,
      requesterIsPerson: 25,
      requesterNewWallet: 20,
      manyRequestsToday: 15,
      requesterRiskyLine: 20,
      scamAskInMessage: 20,
      receiveWording: 30,
      chargedWithoutAsking: 20,
      trustedPair: -60,
    },
    newWalletDays: 7,
    manyRequestsPerDay: 5,
  },

  menu: { warnAt: 45 },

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

/** Short, plain-language messages; a phone screen holds about 150 characters. */
export const MESSAGES = {
  paymentQuestion:
    'Is someone on the phone telling you to do this? If yes, cancel. Real mistakes are reversed by your network, not by you.',
  paymentDelay:
    'Paused for your safety. Is someone telling you to send this? Hang up and call your network on its official number first.',
  paymentBlocked: 'This number has been reported for scams by other customers. Payment stopped. Call your network if this is wrong.',
  receiveBlocked: 'Payment held: the receiving wallet is under review for fraud.',
  requestBlocked: 'Request blocked: approving it would SEND money from your wallet. It is not a refund.',
  callWarn: 'New number calling many people today. Never send money back or share a code with a caller.',
  callFlagged: 'Warning: reported for mobile money scams. Never send money or share a code.',
  smsWarn: 'Unverified sender (new number, texting many people). Money alerts only come from your network.',
  smsBusinessScam: 'Possible scam. Never send money back, pay a fee for a prize, or share a code.',
  menuDuringCall: 'Is someone on the phone telling you to open MoMo? Hang up before you continue.',
};
