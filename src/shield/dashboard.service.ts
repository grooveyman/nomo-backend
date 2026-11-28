import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../auth/auth.guard';
import { Appeal, Decision, DeviceEvent, FraudNumber, Report, StatusChange } from './entities';
import { LIST_RULES } from './intel.service';
import { ListNumbersQuery } from './shield.dto';

const DAY = 86_400_000;
type Daily = { date: string; count: number }[];

/** Read models for the oversight dashboard. */
@Injectable()
export class DashboardService {
  constructor(
    @InjectRepository(FraudNumber) private readonly numbers: Repository<FraudNumber>,
    @InjectRepository(Report) private readonly reports: Repository<Report>,
    @InjectRepository(Appeal) private readonly appeals: Repository<Appeal>,
    @InjectRepository(StatusChange) private readonly history: Repository<StatusChange>,
    @InjectRepository(DeviceEvent) private readonly events: Repository<DeviceEvent>,
    @InjectRepository(Decision) private readonly decisions: Repository<Decision>,
  ) {}

  /* ---------------- overview ---------------- */

  async overview(days: number) {
    const from = new Date(Date.now() - days * DAY);

    const daily = async (repo: Repository<any>, alias: string, dateCol: string, where: string, params: object): Promise<Daily> => {
      const rows = await repo
        .createQueryBuilder(alias)
        .select(`to_char(date_trunc('day', ${alias}."${dateCol}"), 'YYYY-MM-DD')`, 'date')
        .addSelect('COUNT(*)', 'count')
        .where(`${alias}."${dateCol}" >= :from`, { from })
        .andWhere(where, params)
        .groupBy('1')
        .orderBy('1')
        .getRawMany<{ date: string; count: string }>();
      return rows.map((r) => ({ date: r.date, count: Number(r.count) }));
    };
    const sum = (d: Daily) => d.reduce((n, x) => n + x.count, 0);

    const [reports, confirmations, callsEnded, warnings, rejected, interventions] = await Promise.all([
      daily(this.reports, 'r', 'reportedAt', '1=1', {}),
      daily(this.history, 'h', 'createdAt', 'h."toStatus" = :s', { s: 'confirmed' }),
      daily(this.events, 'e', 'occurredAt', 'e."type" = :t', { t: 'call_ended' }),
      daily(this.events, 'e', 'occurredAt', 'e."type" = :t', { t: 'warning_shown' }),
      daily(this.events, 'e', 'occurredAt', 'e."type" = :t', { t: 'call_rejected' }),
      daily(this.decisions, 'd', 'createdAt', `d."action" <> 'allow'`, {}),
    ]);

    const byStatus = await this.numbers
      .createQueryBuilder('n')
      .select('n.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('n.status')
      .getRawMany<{ status: string; count: string }>();

    const grouped = async (col: string) =>
      Object.fromEntries(
        (
          await this.reports
            .createQueryBuilder('r')
            .select(`r."${col}"`, 'k')
            .addSelect('COUNT(*)', 'c')
            .where('r."reportedAt" >= :from', { from })
            .andWhere(`r."${col}" IS NOT NULL`)
            .groupBy(`r."${col}"`)
            .orderBy('c', 'DESC')
            .limit(10)
            .getRawMany<{ k: string; c: string }>()
        ).map((r) => [r.k, Number(r.c)]),
      );

    const decisionRows = await this.decisions
      .createQueryBuilder('d')
      .select('d.hook', 'hook')
      .addSelect('d.action', 'action')
      .addSelect('COUNT(*)', 'count')
      .where('d."createdAt" >= :from', { from })
      .groupBy('d.hook')
      .addGroupBy('d.action')
      .getRawMany<{ hook: string; action: string; count: string }>();
    const networkDecisions: Record<string, Record<string, number>> = {};
    for (const r of decisionRows) (networkDecisions[r.hook] ??= {})[r.action] = Number(r.count);

    const [openAppeals, queue] = await Promise.all([this.appeals.count({ where: { status: 'open' } }), this.reviewQueue()]);

    return {
      days,
      totals: {
        reportsReceived: sum(reports),
        numbersConfirmed: sum(confirmations),
        callsEnded: sum(callsEnded),
        callsRejected: sum(rejected),
        warningsShown: sum(warnings),
        networkInterventions: sum(interventions),
        openAppeals,
        reviewQueue: queue.length,
      },
      numbersByStatus: Object.fromEntries(byStatus.map((r) => [r.status, Number(r.count)])),
      topReasons: await grouped('reason'),
      topScamTypes: await grouped('scamType'),
      networkDecisions,
      trends: { reports, confirmations, callsEnded, warningsShown: warnings, networkInterventions: interventions },
    };
  }

  /* ---------------- numbers ---------------- */

  async listNumbers(q: ListNumbersQuery, user: AuthUser) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 25;
    const qb = this.numbers.createQueryBuilder('n');
    // Partners only ever see confirmed numbers.
    const status = user.role === 'partner' ? 'confirmed' : q.status;
    if (status) qb.andWhere('n.status = :status', { status });
    if (q.search) {
      const digits = q.search.replace(/\D/g, '');
      const local = digits.startsWith('0') ? digits.slice(1) : digits;
      qb.andWhere('n.value LIKE :s', { s: `%${local || q.search.toLowerCase()}%` });
    }
    const sortCol = { reports: 'n.reporters90d', lastReported: 'n.lastReportedAt', created: 'n.createdAt' }[q.sort ?? 'lastReported'];
    qb.orderBy(sortCol, (q.order ?? 'desc').toUpperCase() as 'ASC' | 'DESC', 'NULLS LAST');
    const [items, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { items, total, page, limit };
  }

  async numberDetail(id: string, user: AuthUser) {
    const number = await this.numbers.findOne({ where: { id } });
    if (!number) throw new NotFoundException('Number not found');
    if (user.role === 'partner' && number.status !== 'confirmed') throw new ForbiddenException('Partners see confirmed numbers only');

    const [reports, reportsByDay, appeals, history] = await Promise.all([
      this.reports.find({ where: { numberId: id }, order: { reportedAt: 'DESC' }, take: 100 }),
      this.reports
        .createQueryBuilder('r')
        .select(`to_char(date_trunc('day', r."reportedAt"), 'YYYY-MM-DD')`, 'date')
        .addSelect('COUNT(*)', 'count')
        .where('r."numberId" = :id', { id })
        .groupBy('1')
        .orderBy('1')
        .getRawMany<{ date: string; count: string }>(),
      user.role === 'partner' ? Promise.resolve([]) : this.appeals.find({ where: { numberId: id }, order: { createdAt: 'DESC' } }),
      this.history.find({ where: { numberId: id }, order: { createdAt: 'DESC' } }),
    ]);

    return {
      number,
      reports: reports.map((r) => ({
        id: r.id,
        reporter: r.deviceHash.slice(0, 8),
        reason: r.reason,
        source: r.source,
        signals: r.signals,
        scamType: r.scamType,
        reportedAt: r.reportedAt,
      })),
      reportsByDay: reportsByDay.map((r) => ({ date: r.date, count: Number(r.count) })),
      appeals,
      history,
    };
  }

  /* ---------------- review queue ---------------- */

  async reviewQueue() {
    const since24h = new Date(Date.now() - DAY);
    const staleBefore = new Date(Date.now() - LIST_RULES.expiryDays * DAY);

    const spikes = await this.reports
      .createQueryBuilder('r')
      .select('r."numberId"', 'id')
      .addSelect('COUNT(*)', 'c')
      .where('r."reportedAt" >= :since', { since: since24h })
      .groupBy('r."numberId"')
      .getRawMany<{ id: string; c: string }>();
    const recent = new Map(spikes.map((s) => [s.id, Number(s.c)]));
    const spikeIds = spikes.filter((s) => Number(s.c) >= LIST_RULES.spikeReports24h).map((s) => s.id);

    const openAppealIds = (await this.appeals.find({ where: { status: 'open' }, select: { numberId: true } })).map((a) => a.numberId);

    const qb = this.numbers
      .createQueryBuilder('n')
      .where('n.status = :ur', { ur: 'under_review' })
      .orWhere('n."unblockCount" >= :u AND n.status <> :cleared', { u: LIST_RULES.disputeUnblocks, cleared: 'cleared' })
      .orWhere('n.status = :c AND n."lastReportedAt" < :stale', { c: 'confirmed', stale: staleBefore });
    const ids = [...new Set([...spikeIds, ...openAppealIds])];
    if (ids.length) qb.orWhere('n.id IN (:...ids)', { ids });
    const rows = await qb.orderBy('n."updatedAt"', 'DESC').getMany();

    const openSet = new Set(openAppealIds);
    return rows.map((n) => {
      const queueReasons: string[] = [];
      if (n.status === 'under_review') queueReasons.push('under_review');
      if (openSet.has(n.id)) queueReasons.push('open_appeal');
      if (n.unblockCount >= LIST_RULES.disputeUnblocks) queueReasons.push('unblocked_by_users');
      if ((recent.get(n.id) ?? 0) >= LIST_RULES.spikeReports24h) queueReasons.push('report_spike');
      if (n.status === 'confirmed' && n.lastReportedAt && n.lastReportedAt < staleBefore) queueReasons.push('stale_confirmed');
      return { number: n, queueReasons, reports24h: recent.get(n.id) ?? 0 };
    });
  }

  /* ---------------- appeals ---------------- */

  async listAppeals(status: string | undefined, page: number, limit: number) {
    const qb = this.appeals
      .createQueryBuilder('a')
      .leftJoin('a.number', 'n')
      .addSelect(['n.value'])
      .orderBy('a.createdAt', 'DESC');
    if (status) qb.where('a.status = :status', { status });
    const [rows, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    const items = rows.map(({ number, ...a }) => ({ ...a, numberValue: number?.value }));
    return { items, total, page, limit };
  }

  /* ---------------- export ---------------- */

  async confirmedCsv(): Promise<{ csv: string; rows: number }> {
    const rows = await this.numbers.find({ where: { status: 'confirmed' }, order: { lastReportedAt: 'DESC' } });
    const esc = (v: unknown) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['number', 'kind', 'reporting_phones_30d', 'reporting_phones_90d', 'total_reports', 'first_reported', 'last_reported', 'confirmed_at', 'scam_types'];
    const lines = rows.map((n) =>
      [
        n.value,
        n.kind,
        n.reporters30d,
        n.reporters90d,
        n.totalReports,
        n.firstReportedAt?.toISOString(),
        n.lastReportedAt?.toISOString(),
        n.confirmedAt?.toISOString(),
        Object.entries(n.reasons)
          .sort((a, b) => b[1] - a[1])
          .map(([k, c]) => `${k}:${c}`)
          .join('; '),
      ]
        .map(esc)
        .join(','),
    );
    return { csv: [header.join(','), ...lines].join('\n') + '\n', rows: rows.length };
  }

  /* ---------------- network plug-in decisions ---------------- */

  recentDecisions(page: number, limit: number) {
    return this.decisions.find({ order: { createdAt: 'DESC' }, skip: (page - 1) * limit, take: limit });
  }

  async decisionFeedback(id: string) {
    const d = await this.decisions.findOne({ where: { id } });
    if (!d) throw new NotFoundException('Decision not found');
    return d;
  }

  async saveDecision(d: Decision) {
    return this.decisions.save(d);
  }
}
