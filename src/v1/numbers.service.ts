import { buildPartnerReport, PartnerReportRow } from './report-xlsx';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Errors } from '../common/errors';
import { msisdnToE164, numberHash, networkOf, networkPatterns } from '../common/phone';
import { createHash, randomUUID } from 'crypto';
import { Appeal, Device, NumberHistory, NumberRow, ReportRow, UnblockRow, t } from './entities';
import type { NumberStatus } from './enums';
import { RULES, statusAfterReport, statusAfterUnblock, syncListOf } from './rules';
import { SettingsService } from './settings.service';

const DAY = 86_400_000;

/**
 * Number statuses (Part A6): reports, unblocks, appeals and reviewer changes,
 * with history and sync_version bumps. Also keeps an in-memory status map the
 * network plug-in reads within its 2-second budget.
 */
@Injectable()
export class NumbersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Numbers');
  private readonly statusCache = new Map<string, NumberStatus>();
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectRepository(NumberRow) private readonly numbers: Repository<NumberRow>,
    @InjectRepository(NumberHistory) private readonly history: Repository<NumberHistory>,
    @InjectRepository(ReportRow) private readonly reports: Repository<ReportRow>,
    @InjectRepository(UnblockRow) private readonly unblocks: Repository<UnblockRow>,
    @InjectRepository(Appeal) private readonly appeals: Repository<Appeal>,
    @InjectRepository(Device) private readonly devices: Repository<Device>,
    private readonly settings: SettingsService,
  ) {}

  async onModuleInit() {
    await this.refreshCache();
    this.timer = setInterval(() => void this.refreshCache(), 15_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async refreshCache() {
    try {
      const rows = await this.numbers.find({ select: { number: true, status: true } });
      this.statusCache.clear();
      for (const r of rows) this.statusCache.set(r.number, r.status as NumberStatus);
    } catch (e) {
      this.log.error(`Status cache refresh failed: ${(e as Error).message}`);
    }
  }

  /** For the network plug-in: 'blocked' (CONFIRMED), 'flagged' (REPORTED / UNDER_REVIEW) or null. */
  plugInLevel(raw: unknown): 'blocked' | 'flagged' | null {
    const e164 = msisdnToE164(raw);
    const s = e164 ? this.statusCache.get(e164) : undefined;
    if (s === 'CONFIRMED') return 'blocked';
    if (s === 'REPORTED' || s === 'UNDER_REVIEW') return 'flagged';
    return null;
  }

  /**
   * A report that comes from the network plug-in (a customer cancelling after a
   * warning, or a customer-care complaint). Each reporter key maps to one
   * deterministic pseudonymous device, so "distinct devices" still counts people.
   */
  async reportFromNetwork(rawNumber: unknown, reporterKey: string, source: 'USER_CONFIRMED' | 'MANUAL', provider: string | null) {
    const number = msisdnToE164(rawNumber);
    if (!number) return null;
    const h = createHash('sha256').update(`network:${reporterKey}`).digest('hex');
    const device_id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    await this.devices
      .createQueryBuilder()
      .insert()
      .values({ device_id, token_hash: h, app_version: 'network-plugin', language: null, provider: provider?.toUpperCase() ?? null, is_fake: false, created_at: new Date() })
      .orIgnore()
      .execute();
    const row = await this.reports.save(
      this.reports.create({
        client_report_id: randomUUID(),
        device_id,
        number,
        source,
        reason: 'OTHER',
        incident_id: null,
        signature: null,
        score: null,
        level: null,
        occurred_at: new Date(),
        received_at: new Date(),
        result: null,
      }),
    );
    const result = await this.applyReport(number);
    await this.reports.update(row.report_id, { result } as any);
    return result;
  }

  /* ---------------- counting ---------------- */

  private async distinct(table: 'reports' | 'unblocks', number: string): Promise<number> {
    const repo = table === 'reports' ? this.reports : this.unblocks;
    const row = await repo
      .createQueryBuilder('t')
      .select('COUNT(DISTINCT t.device_id)', 'c')
      .where('t.number = :number AND t.occurred_at >= :from', { number, from: new Date(Date.now() - RULES.windowDays * DAY) })
      .getRawOne<{ c: string }>();
    return Number(row?.c ?? 0);
  }

  async distinctReportersAllTime(number: string): Promise<number> {
    const row = await this.reports
      .createQueryBuilder('t')
      .select('COUNT(DISTINCT t.device_id)', 'c')
      .where('t.number = :number', { number })
      .getRawOne<{ c: string }>();
    return Number(row?.c ?? 0);
  }

  /* ---------------- status changes ---------------- */

  private async changeStatus(row: NumberRow, next: NumberStatus, by: string, reason: string, isNew = false) {
    const prev = isNew ? null : (row.status as NumberStatus);
    if (!isNew && prev === next) return row;
    row.status = next;
    row.updated_at = new Date();
    await this.numbers.save(row);
    await this.history.insert({ number: row.number, from_status: prev, to_status: next, by, reason, at: new Date() });
    this.statusCache.set(row.number, next);
    if (syncListOf(prev) !== syncListOf(next)) await this.settings.bump();
    return row;
  }

  /** Called after a report row is stored. */
  async applyReport(number: string): Promise<{ number_status: NumberStatus; distinct_reporters: number }> {
    const [reporters30, unblockers30] = await Promise.all([this.distinct('reports', number), this.distinct('unblocks', number)]);
    let row = await this.numbers.findOne({ where: { number } });
    const next = statusAfterReport((row?.status as NumberStatus) ?? null, reporters30, unblockers30);
    const reason =
      next === 'CONFIRMED'
        ? `${reporters30} distinct devices reported it in 30 days`
        : next === 'UNDER_REVIEW' && row?.status !== 'UNDER_REVIEW'
          ? `${reporters30} reporters but ${unblockers30} devices unblocked it`
          : `${reporters30} distinct device(s) reported it`;
    if (!row) {
      const now = new Date();
      row = this.numbers.create({ number, number_hash: numberHash(number), status: next, previous_status: null, created_at: now, updated_at: now });
      await this.changeStatus(row, next, 'SYSTEM', reason, true);
    } else {
      await this.changeStatus(row, next, 'SYSTEM', reason);
    }
    return { number_status: row.status as NumberStatus, distinct_reporters: reporters30 };
  }

  /** Called after an unblock row is stored. Unknown numbers get no row (status null). */
  async applyUnblock(number: string): Promise<{ number_status: NumberStatus | null }> {
    const row = await this.numbers.findOne({ where: { number } });
    if (!row) return { number_status: null };
    const unblockers30 = await this.distinct('unblocks', number);
    const next = statusAfterUnblock(row.status as NumberStatus, unblockers30);
    await this.changeStatus(row, next, 'SYSTEM', `${unblockers30} devices said "I know this person"`);
    return { number_status: row.status as NumberStatus };
  }

  /** Reviewer change: any status, reason required. */
  async reviewerSetStatus(number: string, status: NumberStatus, reason: string, byEmail: string) {
    if (!reason?.trim()) throw Errors.validation('reason is required');
    const row = await this.numbers.findOne({ where: { number } });
    if (!row) throw Errors.notFound('Number');
    await this.changeStatus(row, status, byEmail, reason.trim());
    return this.listItem(row);
  }

  /* ---------------- appeals ---------------- */

  async submitAppeal(number: string, contact: string, message: string) {
    const appeal = await this.appeals.save(this.appeals.create({ number, contact, message, status: 'OPEN', created_at: new Date() }));
    const row = await this.numbers.findOne({ where: { number } });
    if (row && row.status !== 'CLEARED' && row.status !== 'UNDER_REVIEW') {
      row.previous_status = row.status;
      await this.changeStatus(row, 'UNDER_REVIEW', 'SYSTEM', 'Appeal submitted');
    }
    return appeal;
  }

  async decideAppeal(appealId: string, status: 'UPHELD' | 'REJECTED', note: string | undefined, byEmail: string) {
    const appeal = await this.appeals.findOne({ where: { appeal_id: appealId } });
    if (!appeal) throw Errors.notFound('Appeal');
    if (appeal.status !== 'OPEN') throw Errors.conflict('APPEAL_DECIDED', 'This appeal has already been decided');
    appeal.status = status;
    appeal.note = note ?? null;
    appeal.decided_by = byEmail;
    appeal.decided_at = new Date();
    await this.appeals.save(appeal);

    const row = await this.numbers.findOne({ where: { number: appeal.number } });
    if (row) {
      if (status === 'UPHELD') {
        await this.changeStatus(row, 'CLEARED', byEmail, `Appeal upheld${note ? `: ${note}` : ''}`);
      } else if (row.status === 'UNDER_REVIEW' && row.previous_status) {
        const back = row.previous_status as NumberStatus;
        row.previous_status = null;
        await this.changeStatus(row, back, byEmail, `Appeal rejected${note ? `: ${note}` : ''}`);
      }
    }
    return appeal;
  }

  /* ---------------- read models ---------------- */

  async listItem(row: NumberRow) {
    const [counts] = await this.reports.query(
      `SELECT
         (SELECT COUNT(*) FROM ${t('reports')} WHERE number = $1)::int AS report_count,
         (SELECT COUNT(DISTINCT device_id) FROM ${t('reports')} WHERE number = $1)::int AS distinct_reporters,
         (SELECT COUNT(DISTINCT device_id) FROM ${t('unblocks')} WHERE number = $1)::int AS unblock_count,
         (SELECT MIN(occurred_at) FROM ${t('reports')} WHERE number = $1) AS first_reported_at,
         (SELECT MAX(occurred_at) FROM ${t('reports')} WHERE number = $1) AS last_reported_at`,
      [row.number],
    );
    return { number: row.number, status: row.status, network: networkOf(row.number), ...counts };
  }

  async list(status: string | undefined, q: string | undefined, page: number, pageSize: number, network?: string) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (network) {
      params.push(networkPatterns(network));
      where.push(`n.number LIKE ANY($${params.length})`);
    }
    if (status) {
      params.push(status);
      where.push(`n.status = $${params.length}`);
    }
    if (q?.trim()) {
      const digits = q.replace(/\D/g, '');
      const needle = digits.startsWith('0') ? digits.slice(1) : digits.startsWith('233') ? digits.slice(3) : digits;
      params.push(`%${needle || q.trim()}%`);
      where.push(`n.number LIKE $${params.length}`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [{ total }] = await this.numbers.query(`SELECT COUNT(*)::int AS total FROM ${t('numbers')} n ${w}`, params);
    params.push(pageSize, (page - 1) * pageSize);
    const items = await this.numbers.query(
      `SELECT n.number, n.status,
         COALESCE(r.report_count, 0)::int AS report_count,
         COALESCE(r.distinct_reporters, 0)::int AS distinct_reporters,
         COALESCE(u.unblock_count, 0)::int AS unblock_count,
         r.first_reported_at, r.last_reported_at
       FROM ${t('numbers')} n
       LEFT JOIN (SELECT number, COUNT(*) AS report_count, COUNT(DISTINCT device_id) AS distinct_reporters,
                         MIN(occurred_at) AS first_reported_at, MAX(occurred_at) AS last_reported_at
                  FROM ${t('reports')} GROUP BY number) r ON r.number = n.number
       LEFT JOIN (SELECT number, COUNT(DISTINCT device_id) AS unblock_count FROM ${t('unblocks')} GROUP BY number) u ON u.number = n.number
       ${w}
       ORDER BY r.last_reported_at DESC NULLS LAST, n.updated_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { items: items.map((i: any) => ({ ...i, network: networkOf(i.number) })), total };
  }

  async detail(number: string) {
    const row = await this.numbers.findOne({ where: { number } });
    if (!row) throw Errors.notFound('Number');
    const [base, reports, unblocks, appeals, history] = await Promise.all([
      this.listItem(row),
      this.reports.find({ where: { number }, order: { occurred_at: 'DESC' }, take: 200 }),
      this.unblocks.find({ where: { number }, order: { occurred_at: 'DESC' }, take: 200 }),
      this.appeals.find({ where: { number }, order: { created_at: 'DESC' } }),
      this.history.find({ where: { number }, order: { at: 'DESC' } }),
    ]);
    return {
      ...base,
      reports: reports.map((r) => ({
        source: r.source,
        reason: r.reason,
        signature: r.signature,
        level: r.level,
        note: r.note ?? null,
        occurred_at: r.occurred_at,
        device_id: r.device_id.slice(0, 8),
      })),
      unblocks: unblocks.map((u) => ({ signature: u.signature, occurred_at: u.occurred_at, device_id: u.device_id.slice(0, 8) })),
      appeals: appeals.map((a) => ({
        appeal_id: a.appeal_id,
        contact: a.contact,
        message: a.message,
        status: a.status,
        note: a.note,
        decided_by: a.decided_by,
        decided_at: a.decided_at,
        created_at: a.created_at,
      })),
      history: history.map((h) => ({ from_status: h.from_status, to_status: h.to_status, by: h.by, reason: h.reason, at: h.at })),
    };
  }

  /** Rows for partner exports: numbers in the given statuses, optionally on one network. */
  async exportRows(statuses: string[], network?: string): Promise<PartnerReportRow[]> {
    const params: unknown[] = [statuses];
    let netWhere = '';
    if (network) {
      params.push(networkPatterns(network));
      netWhere = ' AND n.number LIKE ANY($2)';
    }
    const rows: any[] = await this.numbers.query(
      `SELECT n.number, n.status,
         (SELECT COUNT(DISTINCT device_id) FROM ${t('reports')} r WHERE r.number = n.number)::int AS distinct_reporters,
         (SELECT COUNT(*) FROM ${t('reports')} r WHERE r.number = n.number)::int AS report_count,
         (SELECT MAX(score) FROM ${t('reports')} r WHERE r.number = n.number) AS max_score,
         (SELECT MIN(occurred_at) FROM ${t('reports')} r WHERE r.number = n.number) AS first_reported_at,
         (SELECT MAX(occurred_at) FROM ${t('reports')} r WHERE r.number = n.number) AS last_reported_at,
         (SELECT reason FROM ${t('reports')} r WHERE r.number = n.number GROUP BY reason ORDER BY COUNT(*) DESC, reason LIMIT 1) AS top_reason,
         (SELECT signature FROM ${t('reports')} r WHERE r.number = n.number AND signature IS NOT NULL AND signature <> ''
            GROUP BY signature ORDER BY COUNT(*) DESC, signature LIMIT 1) AS top_signature
       FROM ${t('numbers')} n WHERE n.status = ANY($1)${netWhere} ORDER BY last_reported_at DESC NULLS LAST`,
      params,
    );
    return rows.map((r) => ({
      number: r.number,
      status: r.status,
      network: networkOf(r.number),
      report_count: r.report_count,
      distinct_reporters: r.distinct_reporters,
      max_score: r.max_score === null || r.max_score === undefined ? null : Number(r.max_score),
      first_reported_at: r.first_reported_at,
      last_reported_at: r.last_reported_at,
      top_reason: r.top_reason,
      top_pattern: signatureInWords(r.top_signature),
    }));
  }

  /**
   * Partner export of CONFIRMED numbers. The first six columns are the Part A5 contract; network, report_count,
   * max_score and top_pattern are added at the end (non-breaking) so a telco can act on its own lines.
   */
  async confirmedCsv(network?: string): Promise<{ csv: string; rows: number }> {
    const rows = await this.exportRows(['CONFIRMED'], network);
    const iso = (d: Date | null) => (d ? new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z') : '');
    const cell = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = rows.map((r) =>
      [
        r.number, r.status, r.distinct_reporters, iso(r.first_reported_at), iso(r.last_reported_at), r.top_reason ?? '',
        r.network ?? '', r.report_count, r.max_score ?? '', r.top_pattern,
      ].map(cell).join(','),
    );
    const header = 'number,status,distinct_reporters,first_reported_at,last_reported_at,top_reason,network,report_count,max_score,top_pattern';
    return { csv: [header, ...lines].join('\n') + '\n', rows: rows.length };
  }

  /** (added) Branded Excel report for telco partners: summary, confirmed numbers and watch list. */
  async partnerReport(network: string | undefined, generatedBy: string): Promise<{ file: Buffer; rows: number }> {
    const [confirmed, watch] = await Promise.all([
      this.exportRows(['CONFIRMED'], network),
      this.exportRows(['REPORTED', 'UNDER_REVIEW'], network),
    ]);
    const file = await buildPartnerReport({ confirmed, watch, network: network ?? null, generatedBy, generatedAt: new Date() });
    return { file, rows: confirmed.length + watch.length };
  }
}

const ITEM_WORDS: Record<string, string> = {
  BAIT_FAKE_ALERT: 'Fake credit alert',
  BAIT_SMISHING: 'Scam SMS',
  CALLER_UNFAMILIAR: 'Unknown caller',
  CALLER_HIDDEN: 'Hidden number',
  CALLER_LINKED_BAIT: 'Caller linked to the SMS',
  CALLER_REPORTED: 'Reported number',
  ACTION_MENU_DURING_CALL: 'Opened MoMo menu on the call',
  ACTION_AUTH_AFTER_CALL: 'Code or payment just after the call',
  ACTION_AUTH_DURING_CALL: 'Code or payment during the call',
  MOD_FAMILIAR: 'Familiar caller',
  MOD_USER_STARTED: 'User started the payment',
};

/** "BAIT_FAKE_ALERT>CALLER_UNFAMILIAR" -> "Fake credit alert > Unknown caller" (Part D2 labels). */
export function signatureInWords(sig: string | null | undefined): string {
  if (!sig) return '';
  return sig.split('>').map((i) => ITEM_WORDS[i] ?? i).join(' > ');
}
