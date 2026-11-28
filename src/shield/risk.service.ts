import { Injectable } from '@nestjs/common';
import { hashId, normalizeMsisdn } from '../common/phone';
import { ContextService } from './context.service';
import { ShieldAction } from './entities';
import { IntelService } from './intel.service';
import { defaultBlockOptIn, MESSAGES, officialSenders, RISK } from './risk.config';
import { analyzeText } from './sms-analyzer';

export interface Verdict {
  action: ShieldAction;
  score: number;
  reasons: string[];
  message?: string;
  delayMinutes?: number;
}

class Score {
  total = 0;
  reasons: string[] = [];
  add(points: number, reason: string) {
    this.total += points;
    this.reasons.push(`${points > 0 ? '+' : ''}${points} ${reason}`);
  }
  get value() {
    return Math.max(0, Math.min(100, this.total));
  }
}

const ALLOW = (reasons: string[] = []): Verdict => ({ action: 'allow', score: 0, reasons });

/**
 * Combines live context, the watchlist and learned patterns into one
 * explainable answer per hook. Every point added is listed in `reasons`.
 */
@Injectable()
export class RiskService {
  constructor(
    private readonly ctx: ContextService,
    private readonly intel: IntelService,
  ) {}

  /* ---------------- call.connect ---------------- */

  async onCallConnect(i: {
    caller: unknown;
    callee: unknown;
    network: string | null;
    callRef: string | null;
  }): Promise<Verdict> {
    const callerHash = hashId(i.caller);
    const calleeHash = hashId(i.callee);
    if (callerHash && calleeHash) await this.ctx.callStarted(callerHash, calleeHash, i.network, i.callRef);

    const level = await this.intel.worstLevel(i.caller);
    if (level === 'blocked') {
      const sub = calleeHash ? await this.ctx.subscriber(calleeHash) : null;
      const optIn = sub?.blockOptIn ?? defaultBlockOptIn();
      return optIn
        ? { action: 'reject', score: 100, reasons: ['caller is a confirmed scam number', 'customer opted in to blocking'] }
        : { action: 'warn', score: 90, reasons: ['caller is a confirmed scam number'], message: MESSAGES.callFlagged };
    }
    if (level === 'flagged') {
      return { action: 'warn', score: 60, reasons: ['caller has been reported for scams'], message: MESSAGES.callFlagged };
    }
    return ALLOW();
  }

  /* ---------------- sms.deliver ---------------- */

  async onSmsDeliver(i: { sender: unknown; recipient: unknown; text: string | undefined }): Promise<Verdict> {
    const recipientHash = hashId(i.recipient);
    const senderId = normalizeMsisdn(i.sender);
    const senderKnown = senderId !== undefined;
    const senderOfficial = senderKnown && officialSenders().includes(senderId);
    const a = analyzeText(i.text);
    const s = new Score();
    const w = RISK.sms.weights;

    const level = senderKnown && !senderOfficial ? await this.intel.worstLevel(i.sender) : null;
    if (level === 'blocked') {
      await this.record(recipientHash, senderId, senderOfficial, a, false, 100);
      return { action: 'reject', score: 100, reasons: ['sender is a confirmed scam number'] };
    }
    if (level === 'flagged') s.add(w.senderFlagged, 'sender has been reported for scams');

    let matched = false;
    if (a.isCreditClaim) {
      matched = recipientHash ? await this.ctx.hasMatchingCredit(recipientHash, a.claimedAmount) : false;
      if (senderKnown && !senderOfficial) {
        s.add(w.spoofedCreditAlert, `"money received" text from a non-official sender (${senderId})`);
      } else if (!matched) {
        s.add(w.creditNotFound, 'no matching money arrived in the wallet');
      }
      if (!matched && a.claimedBalance !== undefined && recipientHash) {
        const sub = await this.ctx.subscriber(recipientHash);
        if (sub?.lastKnownBalance != null && Math.abs(sub.lastKnownBalance - a.claimedBalance) > 1) {
          s.add(w.balanceMismatch, 'balance in the text does not match the real balance');
        }
      }
    }

    // Scam asks only count from non-official senders; real providers send codes legitimately.
    if (!senderOfficial) {
      for (const ask of a.scamAsks) s.add(w.ask[ask] ?? 0, `scam ask: ${ask.replace('_', ' ')}`);
      const hits = await this.intel.patternHits(i.text);
      for (const h of hits) s.add(w.patternHit, `matches learned pattern ${h}`);
    }

    const score = s.value;
    const suspicious = score >= RISK.sms.warnAt || (a.isCreditClaim && !matched);
    await this.record(recipientHash, senderId, senderOfficial, a, matched, score, suspicious);

    if (score >= RISK.sms.rejectAt) return { action: 'reject', score, reasons: s.reasons };
    if (score >= RISK.sms.warnAt) {
      const message = a.isCreditClaim && !matched ? MESSAGES.smsFakeCredit : MESSAGES.smsScamAsk;
      return { action: 'warn', score, reasons: s.reasons, message };
    }
    return { action: 'allow', score, reasons: s.reasons };
  }

  private async record(
    recipientHash: string | undefined,
    senderId: string | undefined,
    senderOfficial: boolean,
    a: ReturnType<typeof analyzeText>,
    matched: boolean,
    score: number,
    suspicious = true,
  ) {
    if (!recipientHash) return;
    await this.ctx.recordSms({
      recipientHash,
      senderHash: senderId ? (hashId(senderId) ?? null) : null,
      senderOfficial,
      isCreditClaim: a.isCreditClaim,
      claimedAmount: a.claimedAmount ?? null,
      claimedBalance: a.claimedBalance ?? null,
      matchedRealCredit: matched,
      scamAsks: a.scamAsks,
      suspicious,
      score,
    });
  }

  /* ---------------- payment.authorize ---------------- */

  async onPaymentAuthorize(i: {
    payer: unknown;
    payee: unknown;
    amount?: number;
    balance?: number;
    onCallWith?: unknown;
    paymentsBefore?: number;
  }): Promise<Verdict> {
    const payerHash = hashId(i.payer);
    const payeeHash = hashId(i.payee);
    const w = RISK.payment.weights;
    const s = new Score();

    if (payerHash && i.balance !== undefined) await this.ctx.rememberBalance(payerHash, i.balance);

    const level = await this.intel.worstLevel(i.payee);
    if (level === 'blocked') return { action: 'reject', score: 100, reasons: ['payee is a confirmed scam number/wallet'] };
    if (level === 'flagged') s.add(w.payeeFlagged, 'payee has been reported for scams');

    // Who is the payer on the phone with? Prefer the network's field, fall back to our call log.
    let callWithHash = hashId(i.onCallWith);
    if (!callWithHash && payerHash) callWithHash = await this.ctx.activeCallCounterparty(payerHash);

    const pair = payerHash && payeeHash ? await this.ctx.pair(payerHash, payeeHash) : null;
    if (pair?.trusted) s.add(w.trustedPair, 'customer previously marked this payee as trusted');

    if (callWithHash && payerHash) {
      if (await this.ctx.isStranger(payerHash, callWithHash)) {
        s.add(w.onCallWithStranger, 'on a call with someone they have no history with');
      }
      if (payeeHash && callWithHash === payeeHash) s.add(w.payingThePersonOnTheCall, 'paying the person on the call');
    }

    const priorPayments = Math.max(pair?.payments ?? 0, i.paymentsBefore ?? 0);
    if (priorPayments === 0) s.add(w.firstPaymentToPayee, 'first payment to this payee');

    if (payerHash) {
      const recent = await this.ctx.recentSuspiciousSms(payerHash);
      const fakeCredit = recent.find((e) => e.isCreditClaim && !e.matchedRealCredit);
      if (fakeCredit) {
        s.add(w.recentFakeCredit, 'received an unverified "money received" text in the last 30 min');
        if (
          i.amount !== undefined &&
          fakeCredit.claimedAmount != null &&
          Math.abs(fakeCredit.claimedAmount - i.amount) <= Math.max(1, fakeCredit.claimedAmount * 0.05)
        ) {
          s.add(w.amountMatchesFakeCredit, 'amount matches the unverified credit ("send it back")');
        }
        if (
          fakeCredit.claimedBalance != null &&
          i.balance !== undefined &&
          Math.abs(fakeCredit.claimedBalance - i.balance) > 1
        ) {
          s.add(w.balanceContradictsClaim, 'real balance contradicts the balance in the text');
        }
      } else if (recent.some((e) => e.scamAsks.length > 0)) {
        s.add(w.recentScamAskSms, 'received a scam-style request by text in the last 30 min');
      }
    }

    const score = s.value;
    if (score >= RISK.payment.delayAt) {
      return {
        action: 'delay',
        score,
        reasons: s.reasons,
        message: MESSAGES.paymentDelay,
        delayMinutes: RISK.payment.delayMinutes,
      };
    }
    if (score >= RISK.payment.warnAt) {
      return { action: 'warn', score, reasons: s.reasons, message: MESSAGES.paymentQuestion };
    }
    return { action: 'allow', score, reasons: s.reasons };
  }

  /* ---------------- payment.request (request-to-pay / approval prompts) ---------------- */

  async onPaymentRequest(i: {
    payer: unknown;
    requester: unknown;
    amount?: number;
    reference?: string;
  }): Promise<Verdict> {
    const payerHash = hashId(i.payer);
    const requesterHash = hashId(i.requester);
    const w = RISK.request.weights;
    const s = new Score();

    const level = await this.intel.worstLevel(i.requester);
    if (level === 'blocked') return { action: 'reject', score: 100, reasons: ['requester is a confirmed scam number/wallet'] };
    if (level === 'flagged') s.add(w.requesterFlagged, 'requester has been reported for scams');

    if (payerHash && requesterHash) {
      const pair = await this.ctx.pair(payerHash, requesterHash);
      if (pair?.trusted) s.add(w.trustedPair, 'customer previously marked this requester as trusted');
      const onCall = await this.ctx.activeCallCounterparty(payerHash);
      if (onCall && onCall === requesterHash) s.add(w.onCallWithRequester, 'on a call with the requester right now');
      if (await this.ctx.isStranger(payerHash, requesterHash)) s.add(w.requesterIsStranger, 'requester is a stranger');
      const recent = await this.ctx.recentSuspiciousSms(payerHash);
      if (recent.some((e) => e.isCreditClaim && !e.matchedRealCredit)) {
        s.add(w.recentFakeCredit, 'received an unverified "money received" text in the last 30 min');
      }
    }

    const asks = analyzeText(i.reference).scamAsks.filter((a) => a !== 'urgency');
    if (asks.length) s.add(w.scamAskInReference, `request text looks like a scam (${asks.join(', ')})`);

    const score = s.value;
    if (score >= RISK.request.rejectAt) return { action: 'reject', score, reasons: s.reasons };
    if (score >= RISK.request.warnAt) {
      return { action: 'warn', score, reasons: s.reasons, message: MESSAGES.requestQuestion };
    }
    return { action: 'allow', score, reasons: s.reasons };
  }

  /* ---------------- menu.open ---------------- */

  async onMenuOpen(i: { user: unknown; onCallWith?: unknown }): Promise<Verdict> {
    const userHash = hashId(i.user);
    if (!userHash) return ALLOW();
    const s = new Score();
    const callWith = hashId(i.onCallWith) ?? (await this.ctx.activeCallCounterparty(userHash));
    if (callWith && (await this.ctx.isStranger(userHash, callWith))) {
      s.add(RISK.payment.weights.onCallWithStranger, 'opened MoMo during a call with a stranger');
      const recent = await this.ctx.recentSuspiciousSms(userHash);
      if (recent.length) s.add(RISK.payment.weights.recentFakeCredit, 'suspicious text received in the last 30 min');
    }
    const score = s.value;
    if (score >= RISK.menu.warnAt) return { action: 'warn', score, reasons: s.reasons, message: MESSAGES.menuDuringCall };
    return { action: 'allow', score, reasons: s.reasons };
  }
}
