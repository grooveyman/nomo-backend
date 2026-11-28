import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { In, LessThan, MoreThan, MoreThanOrEqual, Repository } from 'typeorm';
import { hashId, normalizeMsisdn } from '../common/phone';
import {
  Appeal,
  FraudNumber,
  NumberKind,
  NumberStatus,
  Report,
  ReportSource,
  ScamPattern,
  StatusChange,
  Unblock,
} from './entities';
import { RISK } from './risk.config';
import { analyzeText, distinctiveTerms, scrubPersonalData } from './sms-analyzer';

export interface ReportInput {
  kind?: NumberKind;
  number: string;
  reason: string;
  source: ReportSource;
  signals?: string[];
  /** already hashed reporter identity */
  deviceHash: string;
  reportedAt?: Date;
  scamType?: string | null;
  note?: string | null;
}

export interface Actor {
  id: string | null;
  name: string;
}

const SYSTEM: Actor = { id: null, name: 'system' };
const DAY = 86_400_000;

export const LIST_RULES = {
  confirmReporters: Number(process.env.CONFIRM_REPORTERS ?? 3),
  confirmWindowDays: 30,
  expiryDays: 90,
  disputeUnblocks: Number(process.env.DISPUTE_UNBLOCKS ?? 2),
  maxReportsPerDevicePerDay: Number(process.env.MAX_REPORTS_PER_DEVICE_PER_DAY ?? 20),
  spikeReports24h: 5,
};

/** Hash phones use to look numbers up without being able to read the list. */
export function listHash(value: string): string {
  const salt = process.env.LIST_HASH_SALT ?? 'momo-shield-list-v1';
  return createHash('sha256').update(`${salt}:${value}`).digest('hex');
}

/**
 * The shared fraud list. Owns number statuses (reported -> confirmed ->
 * under review -> cleared), the reports and unblocks behind them, appeals,
 * the status history, the hashed list phones download, and the in-memory
 * cache the network plug-in reads on its hot path.
 */
@Injectable()
export class IntelService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('FraudList');
  private patternCache: { at: number; patterns: ScamPattern[] } | null = null;
  /** `${kind}:${value}` -> status; read synchronously by the plug-in */
  private readonly cache = new Map<string, NumberStatus>();
  private timers: NodeJS.Timeout[] = [];

  constructor(
    @InjectRepository(FraudNumber) private readonly numbers: Repository<FraudNumber>,
    @InjectRepository(Report) private readonly reports: Repository<Report>,
    @InjectRepository(Unblock) private readonly unblocks: Repository<Unblock>,
    @InjectRepository(Appeal) private readonly appeals: Repository<Appeal>,
    @InjectRepository(StatusChange) private readonly history: Repository<StatusChange>,
    @InjectRepository(ScamPattern) private readonly patterns: Repository<ScamPattern>,
  ) {}

  async onModuleInit() {
    await this.refreshCache();
    this.timers.push(setInterval(() => void this.refreshCache(), 15_000));
    this.timers.push(setInterval(() => void this.expireStale(), 60 * 60_000));
    this.timers.forEach((t) => t.unref());
  }

  onModuleDestroy() {
    this.timers.forEach((t) => clearInterval(t));
  }

  /* ---------------- hot-path lookups (no I/O) ---------------- */

  private async refreshCache() {
    try {
      const rows = await this.numbers.find({ select: { kind: true, value: true, status: true } });
      this.cache.clear();
      for (const r of rows) this.cacheRow(r);
    } catch (e) {
      this.log.error(`Cache refresh failed: ${(e as Error).message}`);
    }
  }

  private cacheRow(n: Pick<FraudNumber, 'kind' | 'value' | 'status'>) {
    const key = `${n.kind}:${n.value}`;
    if (n.status === 'cleared') this.cache.delete(key);
    else this.cache.set(key, n.status);
  }

  status(kind: NumberKind, raw: unknown): NumberStatus | null {
    const value = normalizeMsisdn(raw);
    return value ? (this.cache.get(`${kind}:${value}`) ?? null) : null;
  }

  /**
   * Plug-in view of a number: 'blocked' when confirmed, 'flagged' when reported
   * or under review, null otherwise.
   */
  worstLevel(raw: unknown): 'blocked' | 'flagged' | null {
    const levels = [this.status('number', raw), this.status('wallet', raw)];
    if (levels.includes('confirmed')) return 'blocked';
    if (levels.includes('reported') || levels.includes('under_review')) return 'flagged';
    return null;
  }

  /* ---------------- reports ---------------- */

  async submitReport(input: ReportInput) {
    const value = normalizeMsisdn(input.number);
    if (!value) throw new BadRequestException('number is required');
    const kind = input.kind ?? 'number';

    if (input.source !== 'provider' && input.source !== 'sandbox') {
      const today = await this.reports.count({
        where: { deviceHash: input.deviceHash, createdAt: MoreThan(new Date(Date.now() - DAY)) },
      });
      if (today >= LIST_RULES.maxReportsPerDevicePerDay) {
        throw new HttpException('Daily report limit reached for this phone', HttpStatus.TOO_MANY_REQUESTS);
      }
    }

    const number = await this.getOrCreate(kind, value);
    const report = await this.reports.save(
      this.reports.create({
        numberId: number.id,
        deviceHash: input.deviceHash,
        reason: input.reason,
        source: input.source,
        signals: [...new Set(input.signals ?? [])],
        scamType: input.scamType ?? null,
        note: scrubPersonalData(input.note),
        reportedAt: input.reportedAt && input.reportedAt.getTime() <= Date.now() ? input.reportedAt : new Date(),
      }),
    );

    number.totalReports += 1;
    number.reasons = { ...number.reasons, [input.reason]: (number.reasons[input.reason] ?? 0) + 1 };
    const signals = { ...number.signals };
    for (const s of report.signals) signals[s] = (signals[s] ?? 0) + 1;
    number.signals = signals;
    number.firstReportedAt ??= report.reportedAt;
    number.lastReportedAt = report.reportedAt;
    await this.numbers.save(number);

    if (report.note) await this.learnPattern(input.scamType ?? input.reason, report.note);
    const updated = await this.recompute(number.id);
    return { reportId: report.id, numberId: updated.id, status: updated.status };
  }

  /** "I know this person": the number is disputed rather than confirmed. */
  async submitUnblock(kind: NumberKind, raw: string, deviceHash: string) {
    const value = normalizeMsisdn(raw);
    if (!value) throw new BadRequestException('number is required');
    const number = await this.numbers.findOne({ where: { kind, value } });
    if (!number) return { numberId: null, status: null };
    const exists = await this.unblocks.findOne({ where: { numberId: number.id, deviceHash } });
    if (!exists) await this.unblocks.save(this.unblocks.create({ numberId: number.id, deviceHash }));
    const updated = await this.recompute(number.id);
    return { numberId: updated.id, status: updated.status };
  }

  private async getOrCreate(kind: NumberKind, value: string) {
    const existing = await this.numbers.findOne({ where: { kind, value } });
    if (existing) return existing;
    return this.numbers.save(
      this.numbers.create({
        kind,
        value,
        listHash: listHash(value),
        status: 'reported',
        reasons: {},
        signals: {},
        totalReports: 0,
        reporters30d: 0,
        reporters90d: 0,
        unblockCount: 0,
      }),
    );
  }

  /**
   * Applies the list rules:
   *  - open appeal or 2+ unblocks          -> under_review
   *  - 3+ distinct phones in 30 days       -> confirmed
   *  - 1+ distinct phone in 90 days        -> reported
   *  - nothing left                        -> cleared (expired)
   * A reviewer's confirmed / under_review decision is kept (reviewLocked).
   */
  async recompute(numberId: string, actor: Actor = SYSTEM): Promise<FraudNumber> {
    const n = await this.numbers.findOneOrFail({ where: { id: numberId } });
    const since = n.countSince ?? new Date(0);
    const now = Date.now();
    const after = (days: number) => new Date(Math.max(since.getTime(), now - days * DAY));

    const distinct = async (from: Date) =>
      Number(
        (
          await this.reports
            .createQueryBuilder('r')
            .select('COUNT(DISTINCT r.deviceHash)', 'c')
            .where('r.numberId = :id AND r.reportedAt >= :from', { id: n.id, from })
            .getRawOne<{ c: string }>()
        )?.c ?? 0,
      );

    n.reporters30d = await distinct(after(LIST_RULES.confirmWindowDays));
    n.reporters90d = await distinct(after(LIST_RULES.expiryDays));
    n.unblockCount = await this.unblocks.count({ where: { numberId: n.id, createdAt: MoreThanOrEqual(since) } });
    const openAppeals = await this.appeals.count({ where: { numberId: n.id, status: 'open' } });

    let next: NumberStatus = n.status;
    let reason = n.statusReason ?? '';
    if (!n.reviewLocked) {
      if (openAppeals > 0) {
        next = 'under_review';
        reason = 'Open appeal';
      } else if (n.unblockCount >= LIST_RULES.disputeUnblocks) {
        next = 'under_review';
        reason = `${n.unblockCount} users said they know this number`;
      } else if (n.reporters30d >= LIST_RULES.confirmReporters) {
        next = 'confirmed';
        reason = `${n.reporters30d} different phones reported it within 30 days`;
      } else if (n.reporters90d >= 1) {
        next = 'reported';
        reason = `${n.reporters90d} phone(s) reported it`;
      } else if (n.status !== 'cleared') {
        next = 'cleared';
        reason = n.countSince ? n.statusReason ?? 'Cleared' : 'All reports expired';
      }
    }

    const saved = await this.applyStatus(n, next, reason, actor);
    return saved;
  }

  private async applyStatus(n: FraudNumber, next: NumberStatus, reason: string, actor: Actor) {
    const prev = n.status;
    n.status = next;
    n.statusReason = reason;
    if (next === 'confirmed' && prev !== 'confirmed') n.confirmedAt = new Date();
    const saved = await this.numbers.save(n);
    if (prev !== next) {
      await this.history.save(
        this.history.create({ numberId: n.id, fromStatus: prev, toStatus: next, reason, actorId: actor.id, actorName: actor.name }),
      );
      this.log.log(`${n.kind} ${n.value}: ${prev} -> ${next} (${reason})`);
    }
    this.cacheRow(saved);
    return saved;
  }

  /** Reviewer decision. Confirmed / under_review are kept until a reviewer changes them; cleared starts the count over. */
  async setStatus(numberId: string, status: NumberStatus, reason: string, actor: Actor) {
    if (!reason?.trim()) throw new BadRequestException('A reason is required');
    const n = await this.numbers.findOne({ where: { id: numberId } });
    if (!n) throw new NotFoundException('Number not found');
    if (status === 'cleared') {
      n.reviewLocked = false;
      n.countSince = new Date();
    } else if (status === 'reported') {
      n.reviewLocked = false;
    } else {
      n.reviewLocked = true;
    }
    return this.applyStatus(n, status, reason.trim(), actor);
  }

  /** Hourly: let old reports expire and re-evaluate numbers that went quiet. */
  private async expireStale() {
    try {
      const cutoff = new Date(Date.now() - LIST_RULES.confirmWindowDays * DAY);
      const stale = await this.numbers.find({
        where: { status: In(['reported', 'confirmed']), reviewLocked: false, lastReportedAt: LessThan(cutoff) },
        select: { id: true },
      });
      for (const s of stale) await this.recompute(s.id);
    } catch (e) {
      this.log.error(`Expiry sweep failed: ${(e as Error).message}`);
    }
  }

  /* ---------------- appeals ---------------- */

  async createAppeal(raw: string, contact: string, explanation: string) {
    const value = normalizeMsisdn(raw);
    if (!value) throw new BadRequestException('number is required');
    const number = await this.numbers.findOne({ where: { kind: 'number', value } });
    if (!number || number.status === 'cleared') {
      throw new NotFoundException('This number is not on the fraud list');
    }
    const appeal = await this.appeals.save(this.appeals.create({ numberId: number.id, contact, explanation }));
    // An appeal always puts the number under review, even after a reviewer confirmed it.
    number.reviewLocked = false;
    await this.numbers.save(number);
    await this.recompute(number.id);
    return appeal;
  }

  async decideAppeal(id: string, decision: 'upheld' | 'rejected', reason: string, actor: Actor) {
    if (!reason?.trim()) throw new BadRequestException('A reason is required');
    const appeal = await this.appeals.findOne({ where: { id } });
    if (!appeal) throw new NotFoundException('Appeal not found');
    if (appeal.status !== 'open') throw new BadRequestException('Appeal already decided');
    appeal.status = decision;
    appeal.decisionReason = reason.trim();
    appeal.decidedById = actor.id;
    appeal.decidedAt = new Date();
    await this.appeals.save(appeal);
    const number =
      decision === 'upheld'
        ? await this.setStatus(appeal.numberId, 'cleared', `Appeal upheld: ${reason.trim()}`, actor)
        : await this.setStatus(appeal.numberId, 'confirmed', `Appeal rejected: ${reason.trim()}`, actor);
    return { appeal, number };
  }

  /* ---------------- the list phones download ---------------- */

  async fraudList(since?: Date) {
    const where = since ? { updatedAt: MoreThan(since) } : {};
    const rows = await this.numbers.find({
      where,
      select: { listHash: true, status: true, kind: true, updatedAt: true },
      order: { updatedAt: 'ASC' },
    });
    return {
      version: new Date().toISOString(),
      full: !since,
      hashAlgorithm: 'sha256(LIST_HASH_SALT + ":" + normalisedNumber)',
      entries: rows.filter((r) => r.status !== 'cleared').map((r) => ({ hash: r.listHash, status: r.status, kind: r.kind })),
      removed: since ? rows.filter((r) => r.status === 'cleared').map((r) => r.listHash) : [],
    };
  }

  /* ---------------- learned scam scripts (text from providers/analysts) ---------------- */

  async approvedPatterns(): Promise<ScamPattern[]> {
    if (this.patternCache && Date.now() - this.patternCache.at < 30_000) return this.patternCache.patterns;
    const patterns = await this.patterns.find({ where: { status: 'approved' } });
    this.patternCache = { at: Date.now(), patterns };
    return patterns;
  }

  async patternHits(text: string | undefined | null): Promise<string[]> {
    if (!text) return [];
    const words = new Set(distinctiveTerms(text));
    const hits: string[] = [];
    for (const p of await this.approvedPatterns()) {
      const top = topTerms(p.terms, 6);
      const matched = top.filter((t) => words.has(t)).length;
      if (top.length && matched >= Math.min(RISK.intel.patternTermHits, top.length)) hits.push(p.signature);
    }
    return hits;
  }

  private async learnPattern(scamType: string, note: string) {
    const features = analyzeText(note).scamAsks.filter((f) => f !== 'urgency').sort();
    const signature = `${scamType}:${features.join('+') || 'unspecified'}`;
    let p = await this.patterns.findOne({ where: { signature } });
    p ??= this.patterns.create({ signature, scamType, features, terms: {}, examples: [], reportCount: 0 });
    p.reportCount += 1;
    for (const t of distinctiveTerms(note)) p.terms[t] = (p.terms[t] ?? 0) + 1;
    if (p.examples.length < 5) p.examples = [...p.examples, note];
    await this.patterns.save(p);
    this.patternCache = null;
  }

  async listPatterns(status?: string) {
    return this.patterns.find({ where: status ? { status: status as any } : {}, order: { reportCount: 'DESC' } });
  }

  async reviewPattern(id: string, status: 'approved' | 'rejected') {
    const p = await this.patterns.findOne({ where: { id } });
    if (!p) throw new NotFoundException('Pattern not found');
    p.status = status;
    p.reviewedAt = new Date();
    this.patternCache = null;
    return this.patterns.save(p);
  }

  /** Hash for a reporter identity that is not a phone app (provider complaints, sandbox events). */
  reporterHash(raw: unknown): string {
    return hashId(raw) ?? 'unknown';
  }
}

function topTerms(terms: Record<string, number>, n: number): string[] {
  return Object.entries(terms ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([t]) => t);
}
