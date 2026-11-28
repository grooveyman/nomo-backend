import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Repository } from 'typeorm';
import { Errors } from '../common/errors';
import { AuditService } from './audit.service';
import {
  Correction,
  CorrectionVote,
  OutcomeRow,
  ResponseRow,
  SequenceAdjustment,
  Tactic,
  TacticCandidate,
  TacticReportRow,
  t,
} from './entities';
import { clamp, proposeAdjustment, RULES, suggestItems, tacticSummary, voteFor } from './rules';
import { SettingsService } from './settings.service';

const DAY = 86_400_000;

/**
 * Adaptability (Part A6): outcome votes -> sequence corrections -> shared
 * adjustments; tactic reports and missed scams -> tactic candidates -> tactics.
 */
@Injectable()
export class LearningService {
  constructor(
    @InjectRepository(CorrectionVote) private readonly votes: Repository<CorrectionVote>,
    @InjectRepository(Correction) private readonly corrections: Repository<Correction>,
    @InjectRepository(SequenceAdjustment) private readonly adjustments: Repository<SequenceAdjustment>,
    @InjectRepository(TacticCandidate) private readonly candidates: Repository<TacticCandidate>,
    @InjectRepository(TacticReportRow) private readonly tacticReports: Repository<TacticReportRow>,
    @InjectRepository(Tactic) private readonly tactics: Repository<Tactic>,
    @InjectRepository(OutcomeRow) private readonly outcomes: Repository<OutcomeRow>,
    @InjectRepository(ResponseRow) private readonly responses: Repository<ResponseRow>,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  private async currentAdjustment(signature: string): Promise<number> {
    return (await this.adjustments.findOne({ where: { signature } }))?.adjustment ?? 0;
  }

  /* ---------------- outcomes -> corrections ---------------- */

  /** Applies the correction rule and the missed-scam candidate rule. Returns correction_created. */
  async afterOutcome(o: OutcomeRow): Promise<boolean> {
    let created = false;
    const vote = voteFor(o.outcome, o.level);
    if (vote) {
      await this.votes.insert({
        signature: o.signature,
        reason: vote.reason,
        delta: vote.delta,
        device_id: o.device_id,
        outcome_id: o.outcome_id,
        used: false,
        created_at: new Date(),
      });
      created = await this.maybeCreateCorrection(o.signature, vote.reason, vote.delta);
    }
    if (o.outcome === 'MISSED_SCAM' && o.level === 'LOW') await this.missedScamCandidate(o);
    return created;
  }

  private async maybeCreateCorrection(signature: string, reason: string, delta: number): Promise<boolean> {
    const since = new Date(Date.now() - RULES.windowDays * DAY);
    const unused = await this.votes.find({ where: { signature, reason, used: false, created_at: MoreThanOrEqual(since) } });
    const devices = new Set(unused.map((v) => v.device_id));
    if (devices.size < RULES.candidateDevices) return false;
    if (await this.corrections.findOne({ where: { signature, reason, status: 'PENDING' } })) return false;
    const current = await this.currentAdjustment(signature);
    const proposed = proposeAdjustment(current, delta);
    if (proposed === null) return false; // blocked by the limits
    await this.corrections.insert({
      signature,
      reason,
      delta,
      distinct_devices: devices.size,
      current_adjustment: current,
      proposed_adjustment: proposed,
      status: 'PENDING',
      created_at: new Date(),
    });
    await this.votes.update({ id: In(unused.map((v) => v.id)) }, { used: true });
    return true;
  }

  listCorrections(status: string | undefined, page: number, pageSize: number) {
    return this.corrections
      .findAndCount({ where: status ? { status } : {}, order: { created_at: 'DESC' }, skip: (page - 1) * pageSize, take: pageSize })
      .then(([items, total]) => ({ items, total }));
  }

  async decideCorrection(id: string, approve: boolean, note: string | undefined, byEmail: string) {
    const c = await this.corrections.findOne({ where: { correction_id: id } });
    if (!c) throw Errors.notFound('Correction');
    if (c.status !== 'PENDING') throw Errors.conflict('CORRECTION_DECIDED', 'This correction has already been decided');
    c.status = approve ? 'APPROVED' : 'REJECTED';
    c.note = note ?? null;
    c.decided_by = byEmail;
    c.decided_at = new Date();
    if (approve) {
      const current = await this.currentAdjustment(c.signature);
      const value = clamp(current + c.delta, RULES.sharedMin, RULES.sharedMax);
      await this.adjustments.save({ signature: c.signature, adjustment: value, updated_at: new Date() });
      await this.settings.bump();
    }
    await this.corrections.save(c);
    await this.audit.record(byEmail, approve ? 'CORRECTION_APPROVED' : 'CORRECTION_REJECTED', `correction:${id}`, {
      signature: c.signature,
      delta: c.delta,
      note: note ?? null,
    });
    return c;
  }

  /* ---------------- sequences ---------------- */

  async sequences(page: number, pageSize: number) {
    const rows: any[] = await this.responses.query(
      `WITH sigs AS (
         SELECT signature FROM ${t('responses')}
         UNION SELECT signature FROM ${t('outcomes')}
         UNION SELECT signature FROM ${t('sequence_adjustments')}
       ),
       r AS (SELECT signature, COUNT(*)::int AS responses, MAX(occurred_at) AS last_seen FROM ${t('responses')} GROUP BY signature),
       o AS (SELECT signature,
               COUNT(*) FILTER (WHERE outcome = 'REAL_SCAM')::int AS real_scams,
               COUNT(*) FILTER (WHERE outcome = 'FALSE_ALARM')::int AS false_alarms,
               COUNT(*) FILTER (WHERE outcome = 'MISSED_SCAM')::int AS missed_scams,
               MAX(occurred_at) AS last_seen
             FROM ${t('outcomes')} GROUP BY signature)
       SELECT s.signature,
              COALESCE(a.adjustment, 0)::int AS shared_adjustment,
              COALESCE(r.responses, 0) AS responses,
              COALESCE(o.real_scams, 0) AS real_scams,
              COALESCE(o.false_alarms, 0) AS false_alarms,
              COALESCE(o.missed_scams, 0) AS missed_scams,
              GREATEST(r.last_seen, o.last_seen) AS last_seen_at
       FROM sigs s
       LEFT JOIN r ON r.signature = s.signature
       LEFT JOIN o ON o.signature = s.signature
       LEFT JOIN ${t('sequence_adjustments')} a ON a.signature = s.signature
       ORDER BY responses DESC, s.signature`,
    );
    return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length };
  }

  /* ---------------- tactic reports -> candidates ---------------- */

  async afterTacticReport(r: TacticReportRow) {
    const since = new Date(Date.now() - RULES.windowDays * DAY);
    const group = await this.tacticReports.find({ where: { group_key: r.group_key, received_at: MoreThanOrEqual(since) } });
    const devices = new Set(group.map((g) => g.device_id)).size;
    const open = await this.candidates.findOne({ where: { group_key: r.group_key, status: 'OPEN' } });
    if (open) {
      if (open.distinct_devices !== devices) await this.candidates.update(open.candidate_id, { distinct_devices: devices });
      return;
    }
    if (devices < RULES.candidateDevices) return;
    await this.candidates.insert({
      source: 'TACTIC_REPORTS',
      group_key: r.group_key,
      summary: tacticSummary(r),
      distinct_devices: devices,
      suggested_required_items: suggestItems(r),
      status: 'OPEN',
      created_at: new Date(),
    });
  }

  private async missedScamCandidate(o: OutcomeRow) {
    if (await this.candidates.findOne({ where: { group_key: o.signature, status: 'OPEN' } })) return;
    await this.candidates.insert({
      source: 'MISSED_SCAM',
      group_key: o.signature,
      summary: o.signature,
      distinct_devices: 1,
      suggested_required_items: o.items,
      status: 'OPEN',
      created_at: new Date(),
    });
  }

  async listCandidates(status: string | undefined, page: number, pageSize: number) {
    const [rows, total] = await this.candidates.findAndCount({
      where: status ? { status } : {},
      order: { created_at: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const items = await Promise.all(
      rows.map(async (c) => ({
        candidate_id: c.candidate_id,
        source: c.source,
        summary: c.summary,
        distinct_devices: c.distinct_devices,
        examples: await this.examples(c),
        suggested_required_items: c.suggested_required_items,
        status: c.status,
        note: c.note,
        decided_by: c.decided_by,
        decided_at: c.decided_at,
        created_at: c.created_at,
      })),
    );
    return { items, total };
  }

  private async examples(c: TacticCandidate) {
    if (c.source === 'TACTIC_REPORTS') {
      const reports = await this.tacticReports.find({ where: { group_key: c.group_key }, order: { received_at: 'DESC' }, take: 5 });
      return reports.map((r) => ({
        type: 'TACTIC_REPORT',
        start_channel: r.start_channel,
        posed_as: r.posed_as,
        claim: r.claim,
        asked_to: r.asked_to,
        happened_to: r.happened_to,
        result: r.result,
        description: r.description,
        message_wording: r.message_wording,
        occurred_at: r.occurred_at,
      }));
    }
    const outs = await this.outcomes.find({ where: { signature: c.group_key, outcome: 'MISSED_SCAM' }, order: { received_at: 'DESC' }, take: 5 });
    return outs.map((o) => ({
      type: 'OUTCOME',
      signature: o.signature,
      items: o.items,
      modifiers: o.modifiers,
      score: o.score,
      level: o.level,
      label_source: o.label_source,
      occurred_at: o.occurred_at,
    }));
  }

  async approveCandidate(id: string, body: TacticInput, byEmail: string) {
    const c = await this.candidates.findOne({ where: { candidate_id: id } });
    if (!c) throw Errors.notFound('Tactic candidate');
    if (c.status !== 'OPEN') throw Errors.conflict('CANDIDATE_DECIDED', 'This candidate has already been decided');
    const tactic = await this.createTactic(body, byEmail, false);
    c.status = 'APPROVED';
    c.decided_by = byEmail;
    c.decided_at = new Date();
    await this.candidates.save(c);
    await this.audit.record(byEmail, 'CANDIDATE_APPROVED', `candidate:${id}`, { tactic_id: tactic.tactic_id, name: tactic.name });
    return tactic;
  }

  async rejectCandidate(id: string, note: string | undefined, byEmail: string) {
    const c = await this.candidates.findOne({ where: { candidate_id: id } });
    if (!c) throw Errors.notFound('Tactic candidate');
    if (c.status !== 'OPEN') throw Errors.conflict('CANDIDATE_DECIDED', 'This candidate has already been decided');
    c.status = 'REJECTED';
    c.note = note ?? null;
    c.decided_by = byEmail;
    c.decided_at = new Date();
    await this.candidates.save(c);
    await this.audit.record(byEmail, 'CANDIDATE_REJECTED', `candidate:${id}`, { note: note ?? null });
    return c;
  }

  /* ---------------- tactic library ---------------- */

  async createTactic(body: TacticInput, byEmail: string, audit = true) {
    const now = new Date();
    const tactic = await this.tactics.save(
      this.tactics.create({
        name: body.name,
        required_items: [...new Set(body.required_items)],
        bonus: body.bonus,
        messages: body.messages,
        status: 'ACTIVE',
        created_by: byEmail,
        created_at: now,
        updated_at: now,
      }),
    );
    await this.settings.bump();
    if (audit) await this.audit.record(byEmail, 'TACTIC_CREATED', `tactic:${tactic.tactic_id}`, { name: tactic.name });
    return this.tacticView(tactic);
  }

  async updateTactic(id: string, patch: { status?: string; bonus?: number }, byEmail: string) {
    const tactic = await this.tactics.findOne({ where: { tactic_id: id } });
    if (!tactic) throw Errors.notFound('Tactic');
    if (patch.status !== undefined) tactic.status = patch.status;
    if (patch.bonus !== undefined) tactic.bonus = patch.bonus;
    tactic.updated_at = new Date();
    await this.tactics.save(tactic);
    await this.settings.bump();
    await this.audit.record(byEmail, 'TACTIC_UPDATED', `tactic:${id}`, patch);
    return this.tacticView(tactic);
  }

  async listTactics(page: number, pageSize: number) {
    const [rows, total] = await this.tactics.findAndCount({ order: { created_at: 'DESC' }, skip: (page - 1) * pageSize, take: pageSize });
    return { items: await Promise.all(rows.map((r) => this.tacticView(r))), total };
  }

  private async tacticView(tactic: Tactic) {
    const [fired] = await this.responses.query(`SELECT COUNT(*)::int AS c FROM ${t('responses')} WHERE tactic_id = $1`, [tactic.tactic_id]);
    const [fa] = await this.outcomes.query(
      `SELECT COUNT(*)::int AS c FROM ${t('outcomes')} o
       WHERE o.outcome = 'FALSE_ALARM' AND o.incident_id IN (SELECT incident_id FROM ${t('responses')} WHERE tactic_id = $1)`,
      [tactic.tactic_id],
    );
    return {
      tactic_id: tactic.tactic_id,
      name: tactic.name,
      required_items: tactic.required_items,
      bonus: tactic.bonus,
      messages: tactic.messages,
      status: tactic.status,
      times_fired: fired?.c ?? 0,
      false_alarms: fa?.c ?? 0,
      created_at: tactic.created_at,
    };
  }
}

export interface TacticInput {
  name: string;
  required_items: string[];
  bonus: number;
  messages: Record<string, string>;
}
