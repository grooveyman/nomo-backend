import { Injectable } from '@nestjs/common';
import { hashId, normalizeMsisdn } from '../common/phone';
import { ContextService } from './context.service';
import { ShieldAction } from './entities';
import { NumbersService } from '../v1/numbers.service';
import { defaultBlockOptIn, MESSAGES, officialSenders, RISK } from './risk.config';
import { analyzeText } from './sms-analyzer';

export interface Verdict {
  action: ShieldAction;
  score: number;
  reasons: string[];
  message?: string;
  minutes?: number;
}

/** A party as the sandbox sends it: { msisdn, name, network, walletType, ... } or a bare number. */
export type Party = Record<string, any> | string | null | undefined;

class Score {
  total = 0;
  reasons: string[] = [];
  add(points: number, reason: string) {
    if (!points) return;
    this.total += points;
    this.reasons.push(`${points > 0 ? '+' : ''}${points} ${reason}`);
  }
  get value() {
    return Math.max(0, Math.min(100, this.total));
  }
}

const msisdnOf = (p: Party): string | undefined =>
  p == null ? undefined : typeof p === 'object' ? (p.msisdn ?? p.number ?? p.accountNumber) : String(p);
const daysSince = (iso: unknown): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(String(iso));
  return Number.isFinite(t) ? (Date.now() - t) / 86_400_000 : undefined;
};

/**
 * Turns what a network tells us at each step into one explainable answer.
 * Synchronous over in-memory context so it always answers well inside the
 * networks' 2-second limit. Every point added is listed in `reasons`.
 */
@Injectable()
export class RiskService {
  constructor(
    private readonly ctx: ContextService,
    private readonly intel: NumbersService,
  ) {}

  /** Risk carried by the phone line itself: brand-new SIM, contacting many people. */
  private lineRisk(
    s: Score,
    hash: string | undefined,
    w: { newSim: number; mass: number; veryMass?: number },
    label: string,
  ) {
    const age = this.ctx.simAgeDays(hash);
    if (age !== undefined && age < RISK.numberRisk.newSimDays) s.add(w.newSim, `${label} is on a SIM registered ${age.toFixed(1)} days ago`);
    const p = this.ctx.profile(hash);
    const reach = Math.max(p?.rungToday ?? 0, p?.textedToday ?? 0);
    if (w.veryMass && reach >= RISK.numberRisk.veryMassContactPerDay) {
      s.add(w.veryMass, `${label} contacted ${reach} people today`);
    } else if (reach >= RISK.numberRisk.massContactPerDay) {
      s.add(w.mass, `${label} contacted ${reach} people today`);
    }
  }

  /* ---------------- call.connect ---------------- */

  onCallConnect(d: Record<string, any>): Verdict {
    const callerHash = hashId(d.from);
    const calleeHash = hashId(d.to);
    const history = Number(d.callsBetweenThemBefore ?? 0);
    if (callerHash) {
      this.ctx.observeNumber(callerHash, {
        simRegisteredAt: d.callerSimRegisteredAt,
        rungToday: d.numbersTheCallerHasRungToday,
      });
    }

    const w = RISK.call.weights;
    const s = new Score();
    const level = this.intel.plugInLevel(d.from);
    if (level === 'blocked') {
      const optIn = this.ctx.blockOptInFor(calleeHash) ?? defaultBlockOptIn();
      this.remember(calleeHash, callerHash, 'call', history, true);
      return optIn
        ? { action: 'reject', score: 100, reasons: ['caller is a confirmed scam number', 'customer opted in to blocking'], message: MESSAGES.callFlagged }
        : { action: 'warn', score: 90, reasons: ['caller is a confirmed scam number'], message: MESSAGES.callFlagged };
    }
    if (level === 'flagged') s.add(w.flagged, 'caller has been reported for scams');
    if (history === 0) s.add(w.noHistory, 'first call between them');
    this.lineRisk(s, callerHash, { newSim: w.newSim, mass: w.massCalling, veryMass: w.veryMassCalling }, 'caller');

    const score = s.value;
    const risky = history === 0 && score >= 30;
    this.remember(calleeHash, callerHash, 'call', history, risky);
    if (score >= RISK.call.warnAt) {
      return { action: 'warn', score, reasons: s.reasons, message: level ? MESSAGES.callFlagged : MESSAGES.callWarn };
    }
    return { action: 'allow', score, reasons: s.reasons };
  }

  private remember(userHash: string | undefined, otherHash: string | undefined, kind: 'call' | 'text', historyBefore: number, risky: boolean) {
    if (userHash && otherHash) this.ctx.recordContact(userHash, { otherHash, kind, historyBefore, risky });
  }

  /* ---------------- sms.deliver ---------------- */

  async onSmsDeliver(d: Record<string, any>): Promise<Verdict> {
    const senderHash = hashId(d.from);
    const recipientHash = hashId(d.to);
    const history = Number(d.textsBetweenThemBefore ?? 0);
    const isBusiness = String(d.fromType ?? '').toLowerCase() !== 'person';
    if (senderHash) {
      this.ctx.observeNumber(senderHash, {
        simRegisteredAt: d.senderSimRegisteredAt,
        textedToday: d.numbersTheSenderTextedToday,
      });
    }

    const w = RISK.sms.weights;
    const s = new Score();
    const senderId = normalizeMsisdn(d.from);
    const official = !!senderId && officialSenders().includes(senderId);

    const level = official ? null : this.intel.plugInLevel(d.from);
    if (level === 'blocked') {
      this.remember(recipientHash, senderHash, 'text', history, true);
      return { action: 'reject', score: 100, reasons: ['sender is a confirmed scam number'] };
    }
    if (level === 'flagged') s.add(w.flagged, 'sender has been reported for scams');

    if (!official) {
      if (history === 0) s.add(w.noHistory, 'first text between them');
      this.lineRisk(s, senderHash, { newSim: w.newSim, mass: w.massTexting, veryMass: w.veryMassTexting }, 'sender');
    }

    // Person-to-person texts arrive without their words; business bulk texts include them.
    const text: string | undefined = d.text ?? d.body ?? d.message;
    let businessScam = false;
    if (text && !official) {
      const a = analyzeText(text);
      if (a.isCreditClaim) {
        s.add(w.spoofedCreditAlert, '"money received" alert not sent by the official mobile money sender');
        businessScam = true;
      }
      for (const ask of a.scamAsks) s.add(w.ask[ask] ?? 0, `scam ask: ${ask.replace('_', ' ')}`);
      businessScam ||= a.scamAsks.some((x) => x !== 'urgency');
    }

    const score = s.value;
    this.remember(recipientHash, senderHash, 'text', history, !official && history === 0 && score >= 30);
    if (score >= RISK.sms.rejectAt) return { action: 'reject', score, reasons: s.reasons };
    if (score >= RISK.sms.warnAt) {
      return { action: 'warn', score, reasons: s.reasons, message: businessScam || isBusiness ? MESSAGES.smsBusinessScam : MESSAGES.smsWarn };
    }
    return { action: 'allow', score, reasons: s.reasons };
  }

  /* ---------------- payment.authorize ---------------- */

  onPaymentAuthorize(d: Record<string, any>): Verdict {
    const payer: Party = d.payer;
    const payee: Party = d.payee;
    const payerHash = hashId(msisdnOf(payer));
    const payeeHash = hashId(msisdnOf(payee));
    const amount = Number(d.amount ?? 0) || undefined;
    const p = typeof payer === 'object' && payer ? payer : {};
    const w = RISK.payment.weights;
    const s = new Score();

    const level = this.intel.plugInLevel(msisdnOf(payee));
    if (level === 'blocked') {
      return { action: 'reject', score: 100, reasons: ['payee is a confirmed scam number/wallet'], message: MESSAGES.paymentBlocked };
    }
    if (level === 'flagged') s.add(w.payeeFlagged, 'payee has been reported for scams');

    if (this.ctx.isTrusted(payerHash, payeeHash)) s.add(w.trustedPair, 'customer marked this payee as trusted');

    const priorPayments = Math.max(Number(d.paymentsToThisPayeeBefore ?? 0), this.ctx.paymentsBetween(payerHash, payeeHash));
    const knownPayee = priorPayments > 0;
    if (!knownPayee) s.add(w.firstPaymentToPayee, 'first payment to this payee');

    // The phone call around the payment
    const onCallWith = msisdnOf(p.onCallWith);
    const callHash = hashId(onCallWith) ?? (payerHash ? this.ctx.likelyOnCallWith(payerHash) : undefined);
    if (callHash && payerHash) {
      const callHistory = this.ctx.recentContactsFrom(payerHash, callHash, 120);
      const stranger = !this.ctx.isTrusted(payerHash, callHash) && this.ctx.paymentsBetween(payerHash, callHash) === 0 &&
        callHistory.every((c) => c.historyBefore === 0);
      if (stranger) s.add(w.onCallWithStranger, 'on a call with someone they have no history with');
      if (callHash === payeeHash && !knownPayee) s.add(w.payingThePersonOnTheCall, 'paying the person on the call');
    }

    // The payee's (or caller's) line and recent contact with the payer
    if (!knownPayee) {
      const counterparty = payeeHash ?? callHash;
      const line = new Score();
      this.lineRisk(line, counterparty, { newSim: w.counterpartyNewSim, mass: w.counterpartyMassContact }, 'payee');
      if (callHash && callHash !== payeeHash) {
        this.lineRisk(line, callHash, { newSim: w.counterpartyNewSim, mass: w.counterpartyMassContact }, 'caller');
      }
      // cap the line-risk contribution so it cannot dominate on its own
      for (const r of line.reasons.slice(0, 2)) s.add(parseInt(r, 10), r.replace(/^[+-]?\d+ /, ''));

      if (payerHash && payeeHash && this.ctx.recentContactsFrom(payerHash, payeeHash, RISK.windows.recentContactMinutes).some((c) => c.historyBefore === 0)) {
        s.add(w.payeeContactedPayerRecently, 'payee called or texted the payer for the first time in the last hour');
      } else if (payerHash && this.ctx.recentRiskyContacts(payerHash, RISK.windows.recentContactMinutes).length) {
        s.add(w.riskyStrangerContactedPayer, 'a suspicious new number contacted the payer in the last hour');
      }
    }

    // Account-takeover shape: fresh SIM swap, draining the wallet to a new payee
    const swapHours = (daysSince(p.lastSimSwapAt) ?? Infinity) * 24;
    if (swapHours < RISK.payment.recentSimSwapHours && !knownPayee) {
      s.add(w.recentSimSwap, `payer's SIM was replaced ${swapHours.toFixed(0)} hours ago`);
    }
    const balance = Number(p.balance);
    if (amount && Number.isFinite(balance) && balance > 0 && amount / balance >= RISK.payment.drainShare && !knownPayee) {
      s.add(w.drainsWallet, `sends ${Math.round((amount / balance) * 100)}% of the balance`);
    }
    if (Number(p.paymentsInLast24Hours ?? 0) >= RISK.payment.manyPaymentsPerDay && !knownPayee) {
      s.add(w.manyPaymentsToday, `payer already made ${p.paymentsInLast24Hours} payments today`);
    }

    const score = s.value;
    if (payerHash && payeeHash && score >= RISK.payment.warnAt) this.ctx.rememberRiskyPayment(payerHash, payeeHash, score, amount);

    // After a pause the customer has had time to check; only a very strong case stays stopped.
    if (d.afterDelay === true) {
      if (score >= 95) return { action: 'reject', score, reasons: [...s.reasons, 'still high risk after the pause'], message: MESSAGES.paymentBlocked };
      if (score >= RISK.payment.warnAt) return { action: 'warn', score, reasons: [...s.reasons, 'asked again after the pause'], message: MESSAGES.paymentQuestion };
      return { action: 'allow', score, reasons: s.reasons };
    }
    if (score >= RISK.payment.delayAt) {
      return { action: 'delay', score, reasons: s.reasons, message: MESSAGES.paymentDelay, minutes: RISK.payment.delayMinutes };
    }
    if (score >= RISK.payment.warnAt) return { action: 'warn', score, reasons: s.reasons, message: MESSAGES.paymentQuestion };
    return { action: 'allow', score, reasons: s.reasons };
  }

  /* ---------------- payment.receive (hold before cash-out) ---------------- */

  onPaymentReceive(d: Record<string, any>): Verdict {
    const payerHash = hashId(msisdnOf(d.payer));
    const payeeHash = hashId(msisdnOf(d.payee));
    if (payerHash && payeeHash) this.ctx.recordPayment(payerHash, payeeHash);
    const pe = typeof d.payee === 'object' && d.payee ? d.payee : {};
    const w = RISK.receive.weights;
    const s = new Score();

    if (this.ctx.isTrusted(payerHash, payeeHash)) return { action: 'allow', score: 0, reasons: ['trusted relationship'] };

    const level = this.intel.plugInLevel(msisdnOf(d.payee));
    if (level === 'blocked') return { action: 'reject', score: 100, reasons: ['receiving wallet is a confirmed scam wallet'], message: MESSAGES.receiveBlocked };
    if (level === 'flagged') s.add(w.payeeFlagged, 'receiving wallet has been reported for scams');

    const risky = this.ctx.riskyPayment(payerHash, payeeHash);
    if (risky && risky.score >= RISK.payment.delayAt) s.add(w.riskyAuthorize, `the payer's side scored this payment ${risky.score}`);

    const firstFromPayer = Number(d.paymentsFromThisPayerBefore ?? 0) === 0;
    if (firstFromPayer) {
      if ((daysSince(pe.walletOpenedAt) ?? Infinity) < RISK.receive.newWalletDays) s.add(w.newWallet, 'receiving wallet opened in the last 3 days');
      if (Number(pe.differentPayersInLast24Hours ?? 0) >= RISK.receive.manyPayersPerDay) {
        s.add(w.manyPayers, `receiving wallet was paid by ${pe.differentPayersInLast24Hours} different people today`);
      }
      if (Number(pe.amountReceivedInLast24Hours ?? 0) >= RISK.receive.largeInflowPerDay) s.add(w.largeInflow, 'large inflow today');
      s.add(w.firstFromPayer, 'first payment from this payer');
    }

    const score = s.value;
    if (score >= RISK.receive.rejectAt) return { action: 'reject', score, reasons: s.reasons, message: MESSAGES.receiveBlocked };
    return { action: 'allow', score, reasons: s.reasons };
  }

  /* ---------------- payment.request (allow / reject only) ---------------- */

  onPaymentRequest(d: Record<string, any>): Verdict {
    const requester: Party = d.requester;
    const customerHash = hashId(msisdnOf(d.customer));
    const requesterHash = hashId(msisdnOf(requester));
    const r = typeof requester === 'object' && requester ? requester : {};
    const w = RISK.request.weights;
    const s = new Score();

    const level = this.intel.plugInLevel(msisdnOf(requester));
    if (level === 'blocked') return { action: 'reject', score: 100, reasons: ['requester is a confirmed scam number/wallet'], message: MESSAGES.requestBlocked };
    if (level === 'flagged') s.add(w.requesterFlagged, 'requester has been reported for scams');
    if (this.ctx.isTrusted(customerHash, requesterHash)) s.add(w.trustedPair, 'customer marked this requester as trusted');

    if (d.customerHasPaidThisRequesterBefore !== true) s.add(w.neverPaidRequester, 'customer has never paid this requester');
    if (String(r.walletType ?? '').toLowerCase() === 'person') s.add(w.requesterIsPerson, 'request comes from a personal wallet, not a business');
    if ((daysSince(r.walletOpenedAt) ?? Infinity) < RISK.request.newWalletDays) s.add(w.requesterNewWallet, 'requester wallet is less than a week old');
    if (Number(d.requestsFromThisRequesterToday ?? 0) >= RISK.request.manyRequestsPerDay) {
      s.add(w.manyRequestsToday, `requester sent ${d.requestsFromThisRequesterToday} requests today`);
    }
    if (d.chargedWithoutAsking === true) s.add(w.chargedWithoutAsking, 'charged without the customer asking');

    if (customerHash && requesterHash) {
      if (this.ctx.likelyOnCallWith(customerHash, 30) === requesterHash) s.add(w.onCallWithRequester, 'customer is on a call with the requester');
      const line = new Score();
      this.lineRisk(line, requesterHash, { newSim: w.requesterRiskyLine, mass: w.requesterRiskyLine }, 'requester');
      if (line.total) s.add(w.requesterRiskyLine, line.reasons.map((x) => x.replace(/^[+-]?\d+ /, '')).join('; '));
    }

    const asks = analyzeText(d.message ?? d.reference).scamAsks.filter((a) => a !== 'urgency');
    if (asks.length) s.add(w.scamAskInMessage, `request text looks like a scam (${asks.join(', ')})`);
    if (asks.includes('approve_to_receive')) s.add(w.receiveWording, 'asks the customer to approve a payment in order to receive money');

    const score = s.value;
    if (score >= RISK.request.rejectAt) return { action: 'reject', score, reasons: s.reasons, message: MESSAGES.requestBlocked };
    return { action: 'allow', score, reasons: s.reasons };
  }

  /* ---------------- menu.open ---------------- */

  onMenuOpen(d: Record<string, any>): Verdict {
    const userHash = hashId(d.msisdn);
    if (!userHash) return { action: 'allow', score: 0, reasons: [] };
    const s = new Score();
    const callHash = hashId(msisdnOf(d.onCallWith));
    if (callHash) {
      const fromThem = this.ctx.recentContactsFrom(userHash, callHash, 120);
      if (fromThem.some((c) => c.risky)) s.add(30, 'opened MoMo during a call with a suspicious new number');
      else if (fromThem.every((c) => c.historyBefore === 0) && this.ctx.paymentsBetween(userHash, callHash) === 0) {
        s.add(15, 'opened MoMo during a call with a stranger');
      }
      if (this.ctx.recentRiskyContacts(userHash, RISK.windows.recentContactMinutes).some((c) => c.kind === 'text')) {
        s.add(20, 'received a suspicious text in the last hour');
      }
    }
    const score = s.value;
    if (score >= RISK.menu.warnAt) return { action: 'warn', score, reasons: s.reasons, message: MESSAGES.menuDuringCall };
    return { action: 'allow', score, reasons: s.reasons };
  }
}
