import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PairHistory, Subscriber } from './entities';

/** What the networks have told us about a phone number (caller / texter / payee). */
export interface NumberProfile {
  simRegisteredAt?: number;
  /** most people this number rang today, as reported at call.connect */
  rungToday?: number;
  /** most people this number texted today, as reported at sms.deliver */
  textedToday?: number;
  seenAt: number;
}

export interface Contact {
  otherHash: string;
  kind: 'call' | 'text';
  at: number;
  /** calls/texts between them before this one, as reported by the network */
  historyBefore: number;
  risky: boolean;
}

interface Pair {
  payments: number;
  calls: number;
  trusted: boolean;
}

interface RiskyPayment {
  score: number;
  amount?: number;
  at: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEEP_MS = 2 * HOUR;

/**
 * Short-term memory of what is happening around each customer.
 *
 * Kept in process memory because networks wait at most 2 seconds for an answer:
 * the hot path never waits on the database. Only durable facts (trusted
 * relationships, blocking preferences) are persisted.
 * All identifiers are pseudonymous hashes.
 */
@Injectable()
export class ContextService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Context');
  private readonly profiles = new Map<string, NumberProfile>();
  private readonly contacts = new Map<string, Contact[]>();
  private readonly pairs = new Map<string, Pair>();
  private readonly riskyPayments = new Map<string, RiskyPayment>();
  private readonly blockOptIn = new Map<string, boolean>();
  private sweeper?: NodeJS.Timeout;

  constructor(
    @InjectRepository(PairHistory) private readonly pairRepo: Repository<PairHistory>,
    @InjectRepository(Subscriber) private readonly subscriberRepo: Repository<Subscriber>,
  ) {}

  async onModuleInit() {
    try {
      const trusted = await this.pairRepo.find({ where: { trusted: true } });
      for (const p of trusted) this.pair(p.aHash, p.bHash).trusted = true;
      const subs = await this.subscriberRepo.find();
      for (const s of subs) if (s.blockOptIn !== null) this.blockOptIn.set(s.msisdnHash, s.blockOptIn);
      this.log.log(`Loaded ${trusted.length} trusted pairs, ${this.blockOptIn.size} preferences`);
    } catch (e) {
      this.log.error(`Could not load durable context: ${(e as Error).message}`);
    }
    this.sweeper = setInterval(() => this.sweep(), 5 * 60_000);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  /* ---------------- number profiles ---------------- */

  observeNumber(hash: string, p: { simRegisteredAt?: string | null; rungToday?: number; textedToday?: number }) {
    const cur = this.profiles.get(hash) ?? { seenAt: Date.now() };
    const sim = p.simRegisteredAt ? Date.parse(p.simRegisteredAt) : NaN;
    if (Number.isFinite(sim)) cur.simRegisteredAt = sim;
    if (p.rungToday !== undefined) cur.rungToday = Math.max(cur.rungToday ?? 0, p.rungToday);
    if (p.textedToday !== undefined) cur.textedToday = Math.max(cur.textedToday ?? 0, p.textedToday);
    cur.seenAt = Date.now();
    this.profiles.set(hash, cur);
  }

  profile(hash: string | undefined): NumberProfile | undefined {
    return hash ? this.profiles.get(hash) : undefined;
  }

  /** Age of a SIM in days, if any network has told us when it was registered. */
  simAgeDays(hash: string | undefined): number | undefined {
    const p = this.profile(hash);
    return p?.simRegisteredAt ? (Date.now() - p.simRegisteredAt) / DAY : undefined;
  }

  /* ---------------- calls and texts ---------------- */

  recordContact(userHash: string, c: Omit<Contact, 'at'>) {
    const list = this.contacts.get(userHash) ?? [];
    list.push({ ...c, at: Date.now() });
    this.contacts.set(userHash, list.filter((x) => Date.now() - x.at < KEEP_MS).slice(-50));
    if (c.kind === 'call') {
      this.pair(userHash, c.otherHash).calls += 1;
      this.pair(c.otherHash, userHash).calls += 1;
    }
  }

  /** Calls/texts the customer received from `otherHash` within the window. */
  recentContactsFrom(userHash: string, otherHash: string | undefined, minutes: number): Contact[] {
    if (!otherHash) return [];
    const since = Date.now() - minutes * 60_000;
    return (this.contacts.get(userHash) ?? []).filter((c) => c.otherHash === otherHash && c.at >= since);
  }

  /** Most recent risky stranger who called or texted the customer within the window. */
  recentRiskyContacts(userHash: string, minutes: number): Contact[] {
    const since = Date.now() - minutes * 60_000;
    return (this.contacts.get(userHash) ?? []).filter((c) => c.risky && c.at >= since);
  }

  /** Who the customer is most likely on the phone with, from our own call log. */
  likelyOnCallWith(userHash: string, minutes = 20): string | undefined {
    const since = Date.now() - minutes * 60_000;
    const calls = (this.contacts.get(userHash) ?? []).filter((c) => c.kind === 'call' && c.at >= since);
    return calls.length ? calls[calls.length - 1].otherHash : undefined;
  }

  /* ---------------- relationships ---------------- */

  private pair(a: string, b: string): Pair {
    const key = `${a}|${b}`;
    let p = this.pairs.get(key);
    if (!p) {
      p = { payments: 0, calls: 0, trusted: false };
      this.pairs.set(key, p);
    }
    return p;
  }

  isTrusted(a: string | undefined, b: string | undefined): boolean {
    return !!a && !!b && !!this.pairs.get(`${a}|${b}`)?.trusted;
  }

  paymentsBetween(a: string | undefined, b: string | undefined): number {
    return a && b ? (this.pairs.get(`${a}|${b}`)?.payments ?? 0) : 0;
  }

  recordPayment(payerHash: string, payeeHash: string) {
    this.pair(payerHash, payeeHash).payments += 1;
  }

  async markTrusted(aHash: string, bHash: string) {
    this.pair(aHash, bHash).trusted = true;
    const existing = await this.pairRepo.findOne({ where: { aHash, bHash } });
    await this.pairRepo.save(existing ? { ...existing, trusted: true } : this.pairRepo.create({ aHash, bHash, trusted: true }));
  }

  /* ---------------- risky payments (authorize -> receive) ---------------- */

  rememberRiskyPayment(payerHash: string, payeeHash: string, score: number, amount?: number) {
    this.riskyPayments.set(`${payerHash}|${payeeHash}`, { score, amount, at: Date.now() });
  }

  riskyPayment(payerHash: string | undefined, payeeHash: string | undefined, minutes = 60): RiskyPayment | undefined {
    if (!payerHash || !payeeHash) return undefined;
    const r = this.riskyPayments.get(`${payerHash}|${payeeHash}`);
    return r && Date.now() - r.at < minutes * 60_000 ? r : undefined;
  }

  /* ---------------- preferences ---------------- */

  blockOptInFor(userHash: string | undefined): boolean | undefined {
    return userHash ? this.blockOptIn.get(userHash) : undefined;
  }

  async setBlockOptIn(userHash: string, optIn: boolean) {
    this.blockOptIn.set(userHash, optIn);
    await this.subscriberRepo.save({ msisdnHash: userHash, blockOptIn: optIn });
  }

  /* ---------------- housekeeping ---------------- */

  private sweep() {
    const now = Date.now();
    for (const [k, list] of this.contacts) {
      const kept = list.filter((c) => now - c.at < KEEP_MS);
      if (kept.length) this.contacts.set(k, kept);
      else this.contacts.delete(k);
    }
    for (const [k, p] of this.profiles) if (now - p.seenAt > DAY) this.profiles.delete(k);
    for (const [k, r] of this.riskyPayments) if (now - r.at > KEEP_MS) this.riskyPayments.delete(k);
  }

  sizes() {
    return { profiles: this.profiles.size, customersWithContacts: this.contacts.size, pairs: this.pairs.size };
  }
}
