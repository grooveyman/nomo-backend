import { Body, Controller, Get, HttpCode, Post, Query, Res, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { Repository } from 'typeorm';
import { Errors } from '../common/errors';
import { reportableNumber } from '../common/phone';
import { CurrentDevice, DeviceAuthGuard, DeviceService } from './auth';
import {
  AcceptedDto,
  AlertDto,
  AlertResultDto,
  ErrorDto,
  HealthDto,
  OutcomeDto,
  OutcomeResultDto,
  RegisterDeviceDto,
  RegisterDeviceResultDto,
  ReportDto,
  ReportResultDto,
  ResponseEventDto,
  SyncDto,
  SyncQuery,
  TacticReportDto,
  UnblockDto,
  UnblockResultDto,
} from './dto';
import { AlertRow, Device, OutcomeRow, ReportRow, ResponseRow, TacticReportRow, UnblockRow } from './entities';
import { isUniqueViolation, replay } from './idempotency';
import { LearningService } from './learning.service';
import { NumbersService } from './numbers.service';
import { tacticGroupKey } from './rules';
import { SettingsService } from './settings.service';

const at = (iso: string) => {
  const d = new Date(iso);
  return d.getTime() > Date.now() + 5 * 60_000 ? new Date() : d; // clock skew guard
};
const optionalNumber = (raw: string | null | undefined) => {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = reportableNumber(raw);
  if (!n) throw Errors.invalidNumber();
  return n;
};

@ApiTags('Device: health, registration, sync')
@Controller('v1')
export class HealthDevicesController {
  constructor(
    private readonly settings: SettingsService,
    private readonly devices: DeviceService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Health check', description: 'Public. Also returns the current sync_version.' })
  @ApiOkResponse({ type: HealthDto })
  async health() {
    return { status: 'ok', sync_version: await this.settings.version() };
  }

  @Post('devices')
  @HttpCode(201)
  @ApiOperation({ summary: 'Register an install', description: 'Public. Call once after onboarding; store device_id and device_token securely.' })
  @ApiCreatedResponse({ type: RegisterDeviceResultDto })
  @ApiUnprocessableEntityResponse({ type: ErrorDto })
  register(@Body() dto: RegisterDeviceDto) {
    return this.devices.register(dto.app_version, dto.language, dto.provider ?? null);
  }
}

@ApiTags('Device: events and reports')
@ApiBearerAuth('device')
@ApiUnauthorizedResponse({ type: ErrorDto, description: 'Missing or unknown device token' })
@ApiUnprocessableEntityResponse({ type: ErrorDto, description: 'Validation error or INVALID_NUMBER' })
@Controller('v1')
@UseGuards(DeviceAuthGuard)
export class DeviceEventsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly numbers: NumbersService,
    private readonly learning: LearningService,
    @InjectRepository(ResponseRow) private readonly responses: Repository<ResponseRow>,
    @InjectRepository(ReportRow) private readonly reports: Repository<ReportRow>,
    @InjectRepository(UnblockRow) private readonly unblocks: Repository<UnblockRow>,
    @InjectRepository(OutcomeRow) private readonly outcomes: Repository<OutcomeRow>,
    @InjectRepository(AlertRow) private readonly alerts: Repository<AlertRow>,
    @InjectRepository(TacticReportRow) private readonly tacticReports: Repository<TacticReportRow>,
  ) {}

  @Get('sync')
  @ApiOperation({
    summary: 'Download config, lists, tactics and adjustments',
    description: 'If `version` equals the current version: `{ version, changed: false }`. Otherwise the full snapshot. Call on start, every 15 minutes and on "Sync now".',
  })
  @ApiOkResponse({ type: SyncDto })
  async sync(@Query() q: SyncQuery) {
    const version = await this.settings.version();
    if (q.version !== undefined && q.version === version) return { version, changed: false };
    return this.settings.snapshot();
  }

  @Post('responses')
  @HttpCode(201)
  @ApiOperation({ summary: 'Record a MEDIUM or HIGH response the app made', description: 'One per response (VOICE_WARNING, FULLSCREEN_WARNING, CALL_ENDED, STOP_SCREEN, REJECTED_CONFIRMED).' })
  @ApiCreatedResponse({ type: AcceptedDto, description: '201 first time; 200 for a repeated client_response_id' })
  async response(@Body() dto: ResponseEventDto, @CurrentDevice() device: Device, @Res({ passthrough: true }) res: Response) {
    if (await this.responses.findOne({ where: { client_response_id: dto.client_response_id } })) return replay(res, { accepted: true });
    try {
      await this.responses.insert({
        client_response_id: dto.client_response_id,
        device_id: device.device_id,
        incident_id: dto.incident_id,
        signature: dto.signature,
        items: dto.items,
        modifiers: dto.modifiers,
        score: dto.score,
        level: dto.level,
        action: dto.action,
        tactic_id: dto.tactic_id ?? null,
        occurred_at: at(dto.occurred_at),
        received_at: new Date(),
      });
    } catch (e) {
      if (isUniqueViolation(e)) return replay(res, { accepted: true });
      throw e;
    }
    return { accepted: true };
  }

  @Post('reports')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Report a scam number',
    description: 'USER_CONFIRMED ("Yes, this was a scam"), KEPT_BLOCKED (block kept 24 h) or MANUAL (incident fields null). 3 distinct devices in 30 days confirm a number.',
  })
  @ApiOkResponse({ type: ReportResultDto })
  async report(@Body() dto: ReportDto, @CurrentDevice() device: Device, @Res({ passthrough: true }) res: Response) {
    const existing = await this.reports.findOne({ where: { client_report_id: dto.client_report_id } });
    if (existing) return replay(res, existing.result);
    const number = reportableNumber(dto.number);
    if (!number) throw Errors.invalidNumber();
    let row: ReportRow;
    try {
      row = await this.reports.save(
        this.reports.create({
          client_report_id: dto.client_report_id,
          device_id: device.device_id,
          number,
          source: dto.source,
          reason: dto.reason,
          incident_id: dto.incident_id ?? null,
          signature: dto.signature ?? null,
          score: dto.score ?? null,
          level: dto.level ?? null,
          note: dto.note?.trim() || null,
          occurred_at: at(dto.occurred_at),
          received_at: new Date(),
          result: null,
        }),
      );
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await this.reports.findOne({ where: { client_report_id: dto.client_report_id } });
        return replay(res, again?.result);
      }
      throw e;
    }
    const result = await this.numbers.applyReport(number);
    await this.reports.update(row.report_id, { result } as any);
    return result;
  }

  @Post('unblocks')
  @HttpCode(200)
  @ApiOperation({ summary: '"I know this person" signal', description: '2+ distinct devices in 30 days move a REPORTED or CONFIRMED number to UNDER_REVIEW.' })
  @ApiOkResponse({ type: UnblockResultDto })
  async unblock(@Body() dto: UnblockDto, @CurrentDevice() device: Device, @Res({ passthrough: true }) res: Response) {
    const existing = await this.unblocks.findOne({ where: { client_unblock_id: dto.client_unblock_id } });
    if (existing) return replay(res, existing.result);
    const number = reportableNumber(dto.number);
    if (!number) throw Errors.invalidNumber();
    let row: UnblockRow;
    try {
      row = await this.unblocks.save(
        this.unblocks.create({
          client_unblock_id: dto.client_unblock_id,
          device_id: device.device_id,
          number,
          incident_id: dto.incident_id ?? null,
          signature: dto.signature ?? null,
          occurred_at: at(dto.occurred_at),
          received_at: new Date(),
          result: null,
        }),
      );
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await this.unblocks.findOne({ where: { client_unblock_id: dto.client_unblock_id } });
        return replay(res, again?.result);
      }
      throw e;
    }
    const result = await this.numbers.applyUnblock(number);
    await this.unblocks.update(row.unblock_id, { result } as any);
    return result;
  }

  @Post('outcomes')
  @HttpCode(201)
  @ApiOperation({
    summary: 'Outcome of an incident',
    description:
      'REAL_SCAM, FALSE_ALARM, MISSED_SCAM or LIKELY_HONEST. MISSED_SCAM (LOW/MEDIUM) and FALSE_ALARM (HIGH/MEDIUM) are votes; 3 devices create a PENDING correction. A LOW missed scam also creates a tactic candidate.',
  })
  @ApiCreatedResponse({ type: OutcomeResultDto })
  async outcome(@Body() dto: OutcomeDto, @CurrentDevice() device: Device, @Res({ passthrough: true }) res: Response) {
    const existing = await this.outcomes.findOne({ where: { client_outcome_id: dto.client_outcome_id } });
    if (existing) return replay(res, existing.result);
    const number = optionalNumber(dto.number);
    let row: OutcomeRow;
    try {
      row = await this.outcomes.save(
        this.outcomes.create({
          client_outcome_id: dto.client_outcome_id,
          device_id: device.device_id,
          incident_id: dto.incident_id ?? null,
          signature: dto.signature,
          items: dto.items,
          modifiers: dto.modifiers,
          score: dto.score,
          level: dto.level,
          outcome: dto.outcome,
          label_source: dto.label_source,
          number,
          occurred_at: at(dto.occurred_at),
          received_at: new Date(),
          result: null,
        }),
      );
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await this.outcomes.findOne({ where: { client_outcome_id: dto.client_outcome_id } });
        return replay(res, again?.result);
      }
      throw e;
    }
    const correction_created = await this.learning.afterOutcome(row);
    const result = { accepted: true, correction_created };
    await this.outcomes.update(row.outcome_id, { result } as any);
    return result;
  }

  @Post('alerts')
  @HttpCode(201)
  @ApiOperation({ summary: 'Provider alert at HIGH', description: 'Shown live on the dashboard /alerts page. Forwarding to real providers is out of scope for the demo.' })
  @ApiCreatedResponse({ type: AlertResultDto })
  async alert(@Body() dto: AlertDto, @CurrentDevice() device: Device, @Res({ passthrough: true }) res: Response) {
    const existing = await this.alerts.findOne({ where: { client_alert_id: dto.client_alert_id } });
    if (existing) return replay(res, { alert_id: existing.alert_id });
    try {
      const row = await this.alerts.save(
        this.alerts.create({
          client_alert_id: dto.client_alert_id,
          device_id: device.device_id,
          incident_id: dto.incident_id ?? null,
          provider: dto.provider,
          user_wallet_number: optionalNumber(dto.user_wallet_number),
          scam_number: optionalNumber(dto.scam_number),
          signature: dto.signature,
          items: dto.items,
          score: dto.score,
          level: dto.level,
          involved_auth: dto.involved_auth,
          call_in_progress: dto.call_in_progress,
          occurred_at: at(dto.occurred_at),
          received_at: new Date(),
        }),
      );
      return { alert_id: row.alert_id };
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await this.alerts.findOne({ where: { client_alert_id: dto.client_alert_id } });
        return replay(res, { alert_id: again?.alert_id });
      }
      throw e;
    }
  }

  @Post('tactic-reports')
  @HttpCode(201)
  @ApiOperation({
    summary: '"Report a scam tactic"',
    description: 'Grouped by start_channel + posed_as + claim + sorted asked_to; 3 distinct devices in 30 days create a tactic candidate for review.',
  })
  @ApiCreatedResponse({ type: AcceptedDto })
  async tacticReport(@Body() dto: TacticReportDto, @CurrentDevice() device: Device, @Res({ passthrough: true }) res: Response) {
    if (await this.tacticReports.findOne({ where: { client_tactic_report_id: dto.client_tactic_report_id } })) return replay(res, { accepted: true });
    const asked = [...new Set(dto.asked_to)];
    let row: TacticReportRow;
    try {
      row = await this.tacticReports.save(
        this.tacticReports.create({
          client_tactic_report_id: dto.client_tactic_report_id,
          device_id: device.device_id,
          start_channel: dto.start_channel,
          posed_as: dto.posed_as,
          claim: dto.claim,
          asked_to: asked,
          happened_to: dto.happened_to,
          result: dto.result,
          description: dto.description ?? null,
          message_wording: dto.message_wording ?? null,
          group_key: tacticGroupKey({ ...dto, asked_to: asked }),
          occurred_at: at(dto.occurred_at),
          received_at: new Date(),
        }),
      );
    } catch (e) {
      if (isUniqueViolation(e)) return replay(res, { accepted: true });
      throw e;
    }
    await this.learning.afterTacticReport(row);
    return { accepted: true };
  }
}
