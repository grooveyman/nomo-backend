import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { Tactic, TacticReport, TacticReportKind, TacticRuleStep, TacticStatus, TacticStep } from './entities';
import { suggestRule, tacticSignature } from './tactic-rules';

export { suggestRule, tacticSignature } from './tactic-rules';
import { scrubPersonalData } from './sms-analyzer';

const DAY = 86_400_000;

export const TACTIC_RULES = {
  candidatePhones: Number(process.env.TACTIC_CANDIDATE_PHONES ?? 3),
  windowDays: 30,
  maxSteps: 12,
};

export interface TacticInput {
  deviceHash: string;
  kind: TacticReportKind;
  steps: TacticStep[];
  context?: Record<string, string>;
  outcome?: string;
  description?: string;
  messageWording?: string;
}

/**
 * Learning loop for scam tactics: collect sequences from phones, group them,
 * promote groups to candidates (3 phones in 30 days, or one successful scam),
 * let a reviewer name/approve them, and serve the approved library to phones.
 */
@Injectable()
export class TacticsService {
  private readonly log = new Logger('Tactics');

  constructor(
    @InjectRepository(Tactic) private readonly tactics: Repository<Tactic>,
    @InjectRepository(TacticReport) private readonly reports: Repository<TacticReport>,
  ) {}

  async submit(input: TacticInput) {
    if (!input.steps?.length) throw new BadRequestException('At least one step is required');
    if (input.steps.length > TACTIC_RULES.maxSteps) throw new BadRequestException(`At most ${TACTIC_RULES.maxSteps} steps`);

    const signature = tacticSignature(input.steps);
    let tactic = await this.tactics.findOne({ where: { signature } });
    tactic ??= await this.tactics.save(
      this.tactics.create({
        signature,
        status: 'collecting',
        steps: suggestRule(input.steps),
        messages: {},
        reportCount: 0,
        phones30d: 0,
        successfulCount: 0,
        firedCount: 0,
        falseAlarmCount: 0,
      }),
    );

    const report = await this.reports.save(
      this.reports.create({
        tacticId: tactic.id,
        deviceHash: input.deviceHash,
        kind: input.kind,
        steps: input.steps,
        context: input.context ?? {},
        outcome: input.outcome ?? null,
        description: scrubTactic(input.description),
        messageWording: scrubTactic(input.messageWording),
      }),
    );

    tactic.reportCount += 1;
    if (input.kind === 'successful') tactic.successfulCount += 1;
    tactic.phones30d = Number(
      (
        await this.reports
          .createQueryBuilder('r')
          .select('COUNT(DISTINCT r.deviceHash)', 'c')
          .where('r.tacticId = :id AND r.createdAt >= :from', { id: tactic.id, from: new Date(Date.now() - TACTIC_RULES.windowDays * DAY) })
          .getRawOne<{ c: string }>()
      )?.c ?? 0,
    );
    if (tactic.status === 'collecting' && (tactic.phones30d >= TACTIC_RULES.candidatePhones || tactic.successfulCount > 0)) {
      tactic.status = 'candidate';
      this.log.log(`New candidate tactic ${tactic.signature}`);
    }
    await this.tactics.save(tactic);
    return { reportId: report.id, tacticId: tactic.id, status: tactic.status };
  }

  /** Approved tactics for phones; with `since`, only changes plus ids to remove. */
  async library(since?: Date) {
    const where = since ? { updatedAt: MoreThan(since) } : {};
    const rows = await this.tactics.find({ where, order: { updatedAt: 'ASC' } });
    return {
      version: new Date().toISOString(),
      full: !since,
      tactics: rows
        .filter((t) => t.status === 'approved')
        .map((t) => ({ id: t.id, name: t.name, messages: t.messages, steps: t.steps, updatedAt: t.updatedAt })),
      removed: since ? rows.filter((t) => t.status !== 'approved' && t.reviewedAt).map((t) => t.id) : [],
    };
  }

  async list(status?: TacticStatus) {
    return this.tactics.find({
      where: status ? { status } : {},
      order: { status: 'ASC', phones30d: 'DESC', updatedAt: 'DESC' },
    });
  }

  async detail(id: string) {
    const tactic = await this.tactics.findOne({ where: { id } });
    if (!tactic) throw new NotFoundException('Tactic not found');
    const examples = await this.reports.find({ where: { tacticId: id }, order: { createdAt: 'DESC' }, take: 20 });
    return {
      tactic,
      examples: examples.map((r) => ({
        id: r.id,
        kind: r.kind,
        reporter: r.deviceHash.slice(0, 8),
        steps: r.steps,
        context: r.context,
        outcome: r.outcome,
        description: r.description,
        messageWording: r.messageWording,
        createdAt: r.createdAt,
      })),
    };
  }

  async update(id: string, patch: { name?: string; messages?: Record<string, string>; steps?: TacticRuleStep[] }) {
    const t = await this.tactics.findOne({ where: { id } });
    if (!t) throw new NotFoundException('Tactic not found');
    if (patch.name !== undefined) t.name = patch.name;
    if (patch.messages !== undefined) t.messages = { ...t.messages, ...patch.messages };
    if (patch.steps !== undefined) {
      if (patch.steps.length !== t.steps.length) throw new BadRequestException('Steps must match the tactic (adjust points and gaps only)');
      t.steps = t.steps.map((s, i) => ({
        ...s,
        points: Math.max(0, Math.min(100, Math.round(patch.steps![i].points ?? s.points))),
        maxGapSeconds: patch.steps![i].maxGapSeconds === undefined ? s.maxGapSeconds : patch.steps![i].maxGapSeconds,
      }));
    }
    return this.tactics.save(t);
  }

  async review(id: string, status: 'approved' | 'rejected' | 'disabled', note: string, reviewerId: string) {
    const t = await this.tactics.findOne({ where: { id } });
    if (!t) throw new NotFoundException('Tactic not found');
    if (status === 'approved') {
      if (!t.name?.trim()) throw new BadRequestException('Name the tactic before approving it');
      if (!t.messages?.en?.trim()) throw new BadRequestException('Write the English warning message before approving it');
    }
    t.status = status;
    t.reviewNote = note;
    t.reviewedById = reviewerId;
    t.reviewedAt = new Date();
    return this.tactics.save(t);
  }

  async recordFeedback(tacticId: string | null | undefined, type: 'tactic_fired' | 'tactic_false_alarm', count = 1) {
    if (!tacticId) return;
    const field = type === 'tactic_fired' ? 'firedCount' : 'falseAlarmCount';
    await this.tactics.increment({ id: tacticId }, field, count).catch(() => undefined);
  }
}

/** Removes numbers, codes, amounts, e-mails and capitalised names before storing user-shared wording. */
function scrubTactic(text?: string | null): string | null {
  const base = scrubPersonalData(text);
  if (!base) return null;
  return base
    .replace(/\b(GHS|GH¢|GHC|GH₵|¢|₵)\s*[\d,.]+/gi, '[AMOUNT]')
    .replace(/\b[\d,.]+\s*(cedis?|GHS)\b/gi, '[AMOUNT]')
    .replace(/\b\d{4,8}\b/g, '[CODE]')
    .replace(/\b([A-Z][a-z]{2,})(\s+[A-Z][a-z]{2,})+\b/g, '[NAME]');
}
