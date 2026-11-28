import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { normalizeMsisdn } from '../common/phone';
import { Report, ScamPattern, WatchEntry, WatchLevel } from './entities';
import { RISK } from './risk.config';
import { analyzeText, distinctiveTerms, scrubPersonalData } from './sms-analyzer';

export interface ReportInput {
  scamType: string;
  channel?: string | null;
  scammerNumber?: string | null;
  scammerWallet?: string | null;
  message?: string | null;
  reporterHash?: string | null;
  decisionId?: string | null;
  source?: string;
}

const CACHE_MS = 30_000;

/**
 * The learning loop: consented reports are grouped into scam patterns,
 * an analyst approves them, and approved patterns plus flagged numbers and
 * wallets are pushed back out to every network plug-in.
 */
@Injectable()
export class IntelService {
  private patternCache: { at: number; patterns: ScamPattern[] } | null = null;

  constructor(
    @InjectRepository(Report) private readonly reports: Repository<Report>,
    @InjectRepository(ScamPattern) private readonly patterns: Repository<ScamPattern>,
    @InjectRepository(WatchEntry) private readonly watch: Repository<WatchEntry>,
  ) {}

  /* ---------------- watchlist lookups (hot path) ---------------- */

  async watchLevel(kind: 'number' | 'wallet', raw: unknown): Promise<WatchLevel | null> {
    const value = normalizeMsisdn(raw);
    if (!value) return null;
    const entry = await this.watch.findOne({ where: { kind, value } });
    return entry && entry.level !== 'cleared' ? entry.level : null;
  }

  /** Worst level across a number and the same value used as a wallet id. */
  async worstLevel(raw: unknown): Promise<WatchLevel | null> {
    const [n, w] = await Promise.all([this.watchLevel('number', raw), this.watchLevel('wallet', raw)]);
    if (n === 'blocked' || w === 'blocked') return 'blocked';
    if (n === 'flagged' || w === 'flagged') return 'flagged';
    return null;
  }

  async approvedPatterns(): Promise<ScamPattern[]> {
    if (this.patternCache && Date.now() - this.patternCache.at < CACHE_MS) return this.patternCache.patterns;
    const patterns = await this.patterns.find({ where: { status: 'approved' } });
    this.patternCache = { at: Date.now(), patterns };
    return patterns;
  }

  /** Names of approved patterns whose learned terms appear in the text. */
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

  /* ---------------- reports ---------------- */

  async submitReport(input: ReportInput) {
    if (!input.scamType) throw new BadRequestException('scamType is required');
    const message = scrubPersonalData(input.message);
    const features = analyzeText(message).scamAsks.filter((f) => f !== 'urgency').sort();
    const channel = input.channel ?? null;
    const signature = [input.scamType, channel ?? 'any', features.join('+') || 'unspecified'].join(':');

    const report = await this.reports.save(
      this.reports.create({
        scamType: input.scamType,
        channel,
        scammerNumber: normalizeMsisdn(input.scammerNumber) ?? null,
        scammerWallet: normalizeMsisdn(input.scammerWallet) ?? null,
        message,
        reporterHash: input.reporterHash ?? null,
        source: input.source ?? 'user',
        signature,
        decisionId: input.decisionId ?? null,
      }),
    );

    const pattern = await this.upsertPattern(signature, input.scamType, channel, features, message);
    const watched: WatchEntry[] = [];
    if (report.scammerNumber) watched.push(await this.addSighting('number', report.scammerNumber, report.reporterHash));
    if (report.scammerWallet) watched.push(await this.addSighting('wallet', report.scammerWallet, report.reporterHash));

    return { reportId: report.id, pattern: { id: pattern.id, signature, status: pattern.status }, watched };
  }

  private async upsertPattern(
    signature: string,
    scamType: string,
    channel: string | null,
    features: string[],
    message: string | null,
  ) {
    let pattern = await this.patterns.findOne({ where: { signature } });
    if (!pattern) {
      pattern = this.patterns.create({ signature, scamType, channel, features, terms: {}, examples: [], reportCount: 0 });
    }
    pattern.reportCount += 1;
    for (const t of distinctiveTerms(message)) pattern.terms[t] = (pattern.terms[t] ?? 0) + 1;
    if (message && pattern.examples.length < 5) pattern.examples = [...pattern.examples, message];
    const saved = await this.patterns.save(pattern);
    this.patternCache = null;
    return saved;
  }

  private async addSighting(kind: 'number' | 'wallet', value: string, reporterHash: string | null) {
    let entry = await this.watch.findOne({ where: { kind, value } });
    if (!entry) {
      entry = this.watch.create({ kind, value, level: 'flagged', reporterHashes: [], reportCount: 0, source: 'reports' });
    }
    entry.reportCount += 1;
    if (reporterHash && !entry.reporterHashes.includes(reporterHash)) {
      entry.reporterHashes = [...entry.reporterHashes, reporterHash];
    }
    // A cleared entry (appeal upheld) needs fresh evidence from new reporters before it is flagged again.
    if (entry.level === 'cleared' && entry.reporterHashes.length >= RISK.intel.autoBlockReporters) {
      entry.level = 'flagged';
    }
    if (entry.level === 'flagged' && entry.reporterHashes.length >= RISK.intel.autoBlockReporters) {
      entry.level = 'blocked';
      entry.note = `Auto-blocked after ${entry.reporterHashes.length} independent reports`;
    }
    return this.watch.save(entry);
  }

  /* ---------------- analyst actions ---------------- */

  async listPatterns(status?: string) {
    return this.patterns.find({
      where: status ? { status: status as any } : {},
      order: { reportCount: 'DESC', updatedAt: 'DESC' },
    });
  }

  async reviewPattern(id: string, status: 'approved' | 'rejected') {
    const pattern = await this.patterns.findOne({ where: { id } });
    if (!pattern) throw new NotFoundException('Pattern not found');
    pattern.status = status;
    pattern.reviewedAt = new Date();
    this.patternCache = null;
    return this.patterns.save(pattern);
  }

  async listWatch(level?: string) {
    return this.watch.find({ where: level ? { level: level as any } : {}, order: { updatedAt: 'DESC' } });
  }

  async setWatch(kind: 'number' | 'wallet', raw: string, level: WatchLevel, note?: string) {
    const value = normalizeMsisdn(raw);
    if (!value) throw new BadRequestException('value is required');
    let entry = await this.watch.findOne({ where: { kind, value } });
    if (!entry) entry = this.watch.create({ kind, value, reporterHashes: [], reportCount: 0, source: 'analyst' });
    entry.level = level;
    entry.note = note ?? entry.note ?? null;
    if (level === 'cleared') entry.reporterHashes = []; // start over: protects wrongly-accused numbers
    return this.watch.save(entry);
  }

  /* ---------------- distribution ---------------- */

  /** Everything a network plug-in or phone app needs to update its local rules. */
  async feed(since?: Date) {
    const where = since ? { updatedAt: MoreThan(since) } : {};
    const [watch, patterns] = await Promise.all([
      this.watch.find({ where }),
      this.patterns.find({ where: { status: 'approved', ...(since ? { updatedAt: MoreThan(since) } : {}) } }),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      blockedNumbers: watch.filter((w) => w.kind === 'number' && w.level === 'blocked').map((w) => w.value),
      flaggedNumbers: watch.filter((w) => w.kind === 'number' && w.level === 'flagged').map((w) => w.value),
      blockedWallets: watch.filter((w) => w.kind === 'wallet' && w.level === 'blocked').map((w) => w.value),
      flaggedWallets: watch.filter((w) => w.kind === 'wallet' && w.level === 'flagged').map((w) => w.value),
      cleared: watch.filter((w) => w.level === 'cleared').map((w) => ({ kind: w.kind, value: w.value })),
      patterns: patterns.map((p) => ({
        signature: p.signature,
        scamType: p.scamType,
        features: p.features,
        terms: topTerms(p.terms, 6),
      })),
    };
  }

  async counts() {
    const [reports, candidates, approved, flagged, blocked] = await Promise.all([
      this.reports.count(),
      this.patterns.count({ where: { status: 'candidate' } }),
      this.patterns.count({ where: { status: 'approved' } }),
      this.watch.count({ where: { level: 'flagged' } }),
      this.watch.count({ where: { level: 'blocked' } }),
    ]);
    return { reports, patterns: { candidate: candidates, approved }, watchlist: { flagged, blocked } };
  }
}

function topTerms(terms: Record<string, number>, n: number): string[] {
  return Object.entries(terms ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([t]) => t);
}
