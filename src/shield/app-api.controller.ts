import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { hashOpaque } from '../common/phone';
import { DeviceEvent } from './entities';
import { IntelService, LIST_RULES } from './intel.service';
import {
  AcceptedDto,
  AppConfigDto,
  AppEventsDto,
  AppReportBatchDto,
  AppReportDto,
  AppUnblockDto,
  BatchResultItemDto,
  FraudListDto,
  AppTacticDto,
  ReportResultDto,
  TacticLibraryDto,
  TacticResultDto,
  UnblockResultDto,
} from './shield.dto';
import { TacticsService } from './tactics.service';

/**
 * Endpoints for the MoMo Fraud Shield Android app. No account or sign-in:
 * each phone identifies itself only with an anonymous device ID.
 * Nothing here ever accepts message text, codes, PINs or the user's own number.
 */
@ApiTags('Mobile app')
@Controller('app')
export class AppApiController {
  constructor(
    private readonly intel: IntelService,
    private readonly tactics: TacticsService,
    @InjectRepository(DeviceEvent) private readonly events: Repository<DeviceEvent>,
  ) {}

  @Get('config')
  @ApiOperation({
    summary: 'Settings the app needs to use the fraud list',
    description: 'Fetch on first launch and occasionally after. The salt and normalisation rule let the phone hash an incoming number and look it up in its local copy of the list.',
  })
  @ApiOkResponse({ type: AppConfigDto })
  config(): AppConfigDto {
    return {
      listHashSalt: process.env.LIST_HASH_SALT ?? 'momo-shield-list-v1',
      normalisation: 'digits only; a 10-digit number starting with 0 becomes 233 + the last 9 digits (0241234567 -> 233241234567)',
      scoreStatuses: ['reported', 'under_review'],
      reportedNumberPoints: 20,
      syncIntervalMinutes: 360,
      maxReportsPerDay: LIST_RULES.maxReportsPerDevicePerDay,
    };
  }

  @Get('fraud-list')
  @ApiOperation({
    summary: 'Download the shared fraud list (hashed)',
    description:
      'Without `since`: the whole list. With `since` (the `version` from the last sync): only what changed, plus `removed` hashes to delete. ' +
      'Numbers are sent only as hashes, so the list cannot be read off the phone. `confirmed` = reject before it rings; `reported`/`under_review` = +20 risk points.',
  })
  @ApiQuery({ name: 'since', required: false, description: 'ISO date-time from the previous response `version`.', example: '2026-11-28T06:00:00.000Z' })
  @ApiOkResponse({ type: FraudListDto })
  @ApiBadRequestResponse({ description: '`since` is not a valid date.' })
  fraudList(@Query('since') since?: string) {
    const d = since ? new Date(since) : undefined;
    if (d && isNaN(d.getTime())) throw new BadRequestException('since must be an ISO date');
    return this.intel.fraudList(d);
  }

  @Post('reports')
  @ApiOperation({
    summary: 'Report a scam number',
    description:
      'Sent when the user taps "Yes, this was a scam", keeps an app block for 24 hours, or reports a number by hand. ' +
      'Repeat reports from the same phone count once. 3 different phones within 30 days confirm a number.',
  })
  @ApiCreatedResponse({ type: ReportResultDto })
  @ApiTooManyRequestsResponse({ description: 'This phone reached its daily report limit.' })
  report(@Body() dto: AppReportDto) {
    return this.intel.submitReport({
      number: dto.number,
      reason: dto.reason,
      source: dto.source,
      signals: dto.signals,
      deviceHash: hashOpaque(dto.deviceId),
      reportedAt: dto.reportedAt ? new Date(dto.reportedAt) : undefined,
    });
  }

  @Post('reports/batch')
  @ApiOperation({
    summary: 'Send reports saved while offline',
    description: 'Each report is processed on its own; one failure does not stop the rest. Up to 50 per call.',
  })
  @ApiCreatedResponse({ type: BatchResultItemDto, isArray: true })
  async reportBatch(@Body() dto: AppReportBatchDto): Promise<BatchResultItemDto[]> {
    const deviceHash = hashOpaque(dto.deviceId);
    const out: BatchResultItemDto[] = [];
    for (const r of dto.reports) {
      try {
        const res = await this.intel.submitReport({
          number: r.number,
          reason: r.reason,
          source: r.source,
          signals: r.signals,
          deviceHash,
          reportedAt: r.reportedAt ? new Date(r.reportedAt) : undefined,
        });
        out.push({ number: r.number, ok: true, status: res.status });
      } catch (e) {
        out.push({ number: r.number, ok: false, error: (e as Error).message });
      }
    }
    return out;
  }

  @Post('unblocks')
  @HttpCode(200)
  @ApiOperation({
    summary: '"I know this person": the user unblocked a number',
    description: 'Tells the system a block was a mistake. When 2 or more different phones unblock a number it goes to "under review" instead of being confirmed.',
  })
  @ApiOkResponse({ type: UnblockResultDto })
  unblock(@Body() dto: AppUnblockDto) {
    return this.intel.submitUnblock('number', dto.number, hashOpaque(dto.deviceId));
  }

  @Post('events')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send activity counts for the dashboard',
    description: 'Warnings shown, calls ended, calls rejected, numbers blocked/unblocked. Only the type and time are stored, for the overview figures.',
  })
  @ApiOkResponse({ type: AcceptedDto })
  async events_(@Body() dto: AppEventsDto): Promise<AcceptedDto> {
    const deviceHash = hashOpaque(dto.deviceId);
    const now = Date.now();
    const rows = dto.events.map((e) => {
      const t = e.occurredAt ? new Date(e.occurredAt) : new Date();
      return this.events.create({ deviceHash, type: e.type, tacticId: e.tacticId ?? null, occurredAt: t.getTime() > now ? new Date() : t });
    });
    await this.events.save(rows);
    for (const e of dto.events) {
      if (e.type === 'tactic_fired' || e.type === 'tactic_false_alarm') await this.tactics.recordFeedback(e.tacticId, e.type);
    }
    return { accepted: rows.length };
  }

  @Post('tactics')
  @ApiOperation({
    summary: 'Send a scam tactic (sequence of steps)',
    description:
      'Sent automatically after a stopped scam, from "I was scammed", or from "Report a scam tactic". Only step types, a few labels and the time between steps. ' +
      'Same steps in the same order with similar timing are grouped; a group becomes a candidate at 3 different phones within 30 days, or straight away for a successful scam.',
  })
  @ApiCreatedResponse({ type: TacticResultDto })
  submitTactic(@Body() dto: AppTacticDto) {
    return this.tactics.submit({
      deviceHash: hashOpaque(dto.deviceId),
      kind: dto.kind,
      steps: dto.steps,
      context: dto.context,
      outcome: dto.outcome,
      description: dto.description,
      messageWording: dto.messageWording,
    });
  }

  @Get('tactics')
  @ApiOperation({
    summary: 'Download the approved tactic library',
    description:
      'Download together with the fraud list. Each tactic is an ordered list of steps with points and time limits; as each step happens in order, its points add to the risk score ' +
      '(60 = warning with the tactic message, 100 during a call = end the call).',
  })
  @ApiQuery({ name: 'since', required: false, description: 'ISO date-time from the previous response `version`.' })
  @ApiOkResponse({ type: TacticLibraryDto })
  tacticLibrary(@Query('since') since?: string) {
    const d = since ? new Date(since) : undefined;
    if (d && isNaN(d.getTime())) throw new BadRequestException('since must be an ISO date');
    return this.tactics.library(d);
  }
}
