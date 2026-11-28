import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminGuard } from '../common/guards';
import { hashId } from '../common/phone';
import { ContextService } from './context.service';
import { FeedbackDto, PreferenceDto, ReportDto, WatchDto } from './dto';
import { Decision } from './entities';
import { IntelService } from './intel.service';

@Controller()
export class IntelController {
  constructor(
    private readonly intel: IntelService,
    private readonly ctx: ContextService,
    @InjectRepository(Decision) private readonly decisions: Repository<Decision>,
  ) {}

  /* ---------------- customer-facing ---------------- */

  /** Step 9: a customer confirms a scam and consents to share the pattern. */
  @Post('reports')
  async report(@Body() dto: ReportDto) {
    if (dto.consent !== true) throw new BadRequestException('Consent is required before a report can be stored');
    if (dto.decisionId) {
      await this.decisions.update({ id: dto.decisionId }, { outcome: 'confirmed_scam' });
    }
    return this.intel.submitReport({
      scamType: dto.scamType,
      channel: dto.channel,
      scammerNumber: dto.scammerNumber,
      scammerWallet: dto.scammerWallet,
      message: dto.message,
      reporterHash: hashId(dto.reporterNumber) ?? null,
      decisionId: dto.decisionId,
      source: 'user',
    });
  }

  /** Step 12: "this warning was wrong" / "it really was a scam". */
  @Post('feedback')
  @HttpCode(200)
  async feedback(@Body() dto: FeedbackDto) {
    const decision = await this.decisions.findOne({ where: { id: dto.decisionId } });
    if (!decision) throw new NotFoundException('Decision not found');
    decision.outcome = dto.verdict === 'false_alarm' ? 'false_alarm' : 'confirmed_scam';
    await this.decisions.save(decision);
    // A false alarm teaches us this relationship is genuine, so it is not warned again.
    if (dto.verdict === 'false_alarm' && decision.subjectHash && decision.counterpartyHash) {
      await this.ctx.markTrusted(decision.subjectHash, decision.counterpartyHash);
    }
    return { ok: true, outcome: decision.outcome };
  }

  /** Customer opt-in to have confirmed scam numbers rejected before they ring. */
  @Post('preferences')
  @HttpCode(200)
  async preferences(@Body() dto: PreferenceDto) {
    const h = hashId(dto.msisdn);
    if (!h) throw new BadRequestException('msisdn is required');
    await this.ctx.setBlockOptIn(h, dto.blockOptIn);
    return { ok: true, blockOptIn: dto.blockOptIn };
  }

  /* ---------------- distribution (step 11) ---------------- */

  @Get('intel/feed')
  feed(@Query('since') since?: string) {
    const d = since ? new Date(since) : undefined;
    if (d && isNaN(d.getTime())) throw new BadRequestException('since must be an ISO date');
    return this.intel.feed(d);
  }

  /* ---------------- analyst (step 10) ---------------- */

  @Get('intel/patterns')
  @UseGuards(AdminGuard)
  patterns(@Query('status') status?: string) {
    return this.intel.listPatterns(status);
  }

  @Post('intel/patterns/:id/approve')
  @UseGuards(AdminGuard)
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.intel.reviewPattern(id, 'approved');
  }

  @Post('intel/patterns/:id/reject')
  @UseGuards(AdminGuard)
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string) {
    return this.intel.reviewPattern(id, 'rejected');
  }

  @Get('intel/watchlist')
  @UseGuards(AdminGuard)
  watchlist(@Query('level') level?: string) {
    return this.intel.listWatch(level);
  }

  /** Flag, block or clear (appeal upheld) a number or wallet. */
  @Post('intel/watchlist')
  @UseGuards(AdminGuard)
  @HttpCode(200)
  setWatch(@Body() dto: WatchDto) {
    return this.intel.setWatch(dto.kind, dto.value, dto.level, dto.note);
  }

  @Get('decisions')
  @UseGuards(AdminGuard)
  recentDecisions(@Query('limit') limit?: string) {
    const take = Math.min(Math.max(parseInt(limit ?? '50', 10) || 50, 1), 500);
    return this.decisions.find({ order: { createdAt: 'DESC' }, take });
  }

  /* ---------------- metrics ---------------- */

  /** Aggregate numbers only: how much friction we add and how often it is wrong. */
  @Get('stats')
  async stats() {
    const rows: { hook: string; action: string; count: string }[] = await this.decisions
      .createQueryBuilder('d')
      .select('d.hook', 'hook')
      .addSelect('d.action', 'action')
      .addSelect('COUNT(*)', 'count')
      .groupBy('d.hook')
      .addGroupBy('d.action')
      .getRawMany();
    const outcomes: { outcome: string; count: string }[] = await this.decisions
      .createQueryBuilder('d')
      .select('d.outcome', 'outcome')
      .addSelect('COUNT(*)', 'count')
      .where('d.outcome IS NOT NULL')
      .groupBy('d.outcome')
      .getRawMany();

    const byHook: Record<string, Record<string, number>> = {};
    for (const r of rows) (byHook[r.hook] ??= {})[r.action] = Number(r.count);
    const outcomeCounts = Object.fromEntries(outcomes.map((o) => [o.outcome, Number(o.count)]));
    const interventions = rows.filter((r) => r.action !== 'allow').reduce((n, r) => n + Number(r.count), 0);
    const falseAlarms = outcomeCounts['false_alarm'] ?? 0;

    return {
      decisions: byHook,
      interventions,
      outcomes: outcomeCounts,
      falseAlarmRate: interventions ? +(falseAlarms / interventions).toFixed(3) : 0,
      intel: await this.intel.counts(),
    };
  }
}
