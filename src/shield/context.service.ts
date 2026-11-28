import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThan, Repository } from 'typeorm';
import { CallSession, ObservedCredit, PairHistory, SmsEvent, Subscriber } from './entities';
import { RISK } from './risk.config';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

/**
 * Remembers what is happening around each customer: active calls, recent
 * texts, money that really arrived, and who they already know.
 * All identifiers here are pseudonymous hashes.
 */
@Injectable()
export class ContextService {
  constructor(
    @InjectRepository(CallSession) private readonly calls: Repository<CallSession>,
    @InjectRepository(SmsEvent) private readonly sms: Repository<SmsEvent>,
    @InjectRepository(ObservedCredit) private readonly credits: Repository<ObservedCredit>,
    @InjectRepository(PairHistory) private readonly pairs: Repository<PairHistory>,
    @InjectRepository(Subscriber) private readonly subscribers: Repository<Subscriber>,
  ) {}

  /* ---------------- calls ---------------- */

  async callStarted(callerHash: string, calleeHash: string, network: string | null, callRef: string | null) {
    await this.calls.save(
      this.calls.create({ callerHash, calleeHash, network, callRef, startedAt: new Date(), endedAt: null }),
    );
    await this.bumpPair(calleeHash, callerHash, 'calls');
    await this.bumpPair(callerHash, calleeHash, 'calls');
  }

  async callEnded(callerHash: string | undefined, calleeHash: string | undefined, callRef: string | undefined) {
    const where: any[] = [];
    if (callRef) where.push({ callRef, endedAt: IsNull() });
    if (callerHash && calleeHash) where.push({ callerHash, calleeHash, endedAt: IsNull() });
    if (!where.length) return;
    await this.calls.update(where[0], { endedAt: new Date() });
    if (where[1]) await this.calls.update(where[1], { endedAt: new Date() });
  }

  /** The counterparty of the customer's active call, if any (either direction). */
  async activeCallCounterparty(userHash: string): Promise<string | undefined> {
    const since = minutesAgo(RISK.windows.activeCallMinutes);
    const session = await this.calls.findOne({
      where: [
        { calleeHash: userHash, endedAt: IsNull(), startedAt: MoreThan(since) },
        { callerHash: userHash, endedAt: IsNull(), startedAt: MoreThan(since) },
      ],
      order: { startedAt: 'DESC' },
    });
    if (!session) return undefined;
    return session.calleeHash === userHash ? session.callerHash : session.calleeHash;
  }

  /* ---------------- relationships ---------------- */

  async pair(aHash: string, bHash: string): Promise<PairHistory | null> {
    return this.pairs.findOne({ where: { aHash, bHash } });
  }

  async bumpPair(aHash: string, bHash: string, field: 'calls' | 'payments') {
    const existing = await this.pair(aHash, bHash);
    if (existing) {
      existing[field] += 1;
      await this.pairs.save(existing);
    } else {
      await this.pairs.save(this.pairs.create({ aHash, bHash, [field]: 1 }));
    }
  }

  async markTrusted(aHash: string, bHash: string) {
    const existing = await this.pair(aHash, bHash);
    if (existing) {
      existing.trusted = true;
      await this.pairs.save(existing);
    } else {
      await this.pairs.save(this.pairs.create({ aHash, bHash, trusted: true }));
    }
  }

  /**
   * Someone the customer does not know: no payments to them and no calls
   * before the current one (the active call itself counts as one).
   */
  async isStranger(userHash: string, otherHash: string, paymentsBefore?: number): Promise<boolean> {
    const p = await this.pair(userHash, otherHash);
    if (p?.trusted) return false;
    const payments = Math.max(p?.payments ?? 0, paymentsBefore ?? 0);
    const priorCalls = Math.max((p?.calls ?? 0) - 1, 0);
    return payments === 0 && priorCalls === 0;
  }

  /* ---------------- money ---------------- */

  async recordCredit(payeeHash: string, payerHash: string | null, amount: number | null) {
    await this.credits.save(this.credits.create({ payeeHash, payerHash, amount }));
    if (payerHash) await this.bumpPair(payerHash, payeeHash, 'payments');
  }

  /** Did real money matching this amount arrive for the customer recently? */
  async hasMatchingCredit(payeeHash: string, amount?: number): Promise<boolean> {
    const recent = await this.credits.find({
      where: { payeeHash, createdAt: MoreThan(minutesAgo(RISK.windows.creditMatchMinutes)) },
    });
    if (amount === undefined) return recent.length > 0;
    return recent.some((c) => c.amount !== null && Math.abs(c.amount - amount) <= Math.max(0.01, amount * 0.01));
  }

  async rememberBalance(userHash: string, balance: number) {
    await this.subscribers.save({ msisdnHash: userHash, lastKnownBalance: balance, balanceAt: new Date() });
  }

  async subscriber(userHash: string): Promise<Subscriber | null> {
    return this.subscribers.findOne({ where: { msisdnHash: userHash } });
  }

  async setBlockOptIn(userHash: string, optIn: boolean) {
    await this.subscribers.save({ msisdnHash: userHash, blockOptIn: optIn });
  }

  /* ---------------- texts ---------------- */

  async recordSms(event: Partial<SmsEvent>) {
    await this.sms.save(this.sms.create(event));
  }

  async recentSuspiciousSms(recipientHash: string): Promise<SmsEvent[]> {
    return this.sms.find({
      where: {
        recipientHash,
        suspicious: true,
        createdAt: MoreThan(minutesAgo(RISK.windows.recentSmsMinutes)),
      },
      order: { createdAt: 'DESC' },
      take: 5,
    });
  }
}
