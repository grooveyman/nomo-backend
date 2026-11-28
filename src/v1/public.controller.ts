import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import { Errors } from '../common/errors';
import { reportableNumber } from '../common/phone';
import { AuditService } from './audit.service';
import type { JwtUser } from './auth';
import { CurrentUser, DeviceService, JwtAuthGuard, Roles, UserAuthService } from './auth';
import {
  CreateAppealDto,
  CreateAppealResultDto,
  ErrorDto,
  LoginDto,
  LoginResultDto,
  OkDto,
  SimulateOutcomesDto,
  SimulateOutcomesResultDto,
  SimulateReportsDto,
  SimulateReportsResultDto,
} from './dto';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OutcomeRow, ReportRow } from './entities';
import { LearningService } from './learning.service';
import { NumbersService } from './numbers.service';
import { SeedService } from './seed.service';

@ApiTags('Dashboard: sign-in')
@Controller('v1/auth')
export class AuthController {
  constructor(
    private readonly auth: UserAuthService,
    private readonly audit: AuditService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Dashboard sign-in', description: 'Returns a JWT valid for 12 hours. Every sign-in is audited.' })
  @ApiOkResponse({ type: LoginResultDto })
  @ApiUnauthorizedResponse({ type: ErrorDto })
  async login(@Body() dto: LoginDto) {
    const res = await this.auth.login(dto.email, dto.password);
    await this.audit.record(res.user.email, 'LOGIN', `user:${res.user.user_id}`, {});
    return res;
  }
}

@ApiTags('Public appeal page')
@Controller('v1/appeals')
export class PublicAppealsController {
  constructor(private readonly numbers: NumbersService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({
    summary: 'Submit an appeal (public, no sign-in)',
    description: 'If the number is on the list and not CLEARED it moves to UNDER_REVIEW (its previous status is remembered) and appears in the review queue.',
  })
  @ApiCreatedResponse({ type: CreateAppealResultDto })
  async create(@Body() dto: CreateAppealDto) {
    const number = reportableNumber(dto.number);
    if (!number) throw Errors.invalidNumber();
    const appeal = await this.numbers.submitAppeal(number, dto.contact.trim(), dto.message.trim());
    return { appeal_id: appeal.appeal_id };
  }
}

const DEFAULT_SCORE: Record<string, number> = { LOW: 20, MEDIUM: 60, HIGH: 110 };

@ApiTags('Demo (ADMIN)')
@ApiBearerAuth('jwt')
@ApiUnauthorizedResponse({ type: ErrorDto })
@ApiForbiddenResponse({ type: ErrorDto })
@Controller('v1/demo')
@UseGuards(JwtAuthGuard)
@Roles('ADMIN')
export class DemoController {
  constructor(
    private readonly seed: SeedService,
    private readonly devices: DeviceService,
    private readonly numbers: NumbersService,
    private readonly learning: LearningService,
    private readonly audit: AuditService,
    @InjectRepository(ReportRow) private readonly reports: Repository<ReportRow>,
    @InjectRepository(OutcomeRow) private readonly outcomes: Repository<OutcomeRow>,
  ) {}

  @Post('reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset to seed data', description: 'Truncates every table and re-runs the seed (Part C4). Phones should Sync now afterwards.' })
  @ApiOkResponse({ type: OkDto })
  async reset(@CurrentUser() user: JwtUser) {
    await this.seed.reset();
    await this.audit.record(user.email, 'DEMO_RESET', null, {});
    return { ok: true };
  }

  @Post('simulate-reports')
  @HttpCode(200)
  @ApiOperation({ summary: 'Add reports from new fake devices', description: 'Same code path as real reports, so the status rules fire normally.' })
  @ApiOkResponse({ type: SimulateReportsResultDto })
  async simulateReports(@Body() dto: SimulateReportsDto, @CurrentUser() user: JwtUser) {
    const number = reportableNumber(dto.number);
    if (!number) throw Errors.invalidNumber();
    let last = { number_status: 'REPORTED', distinct_reporters: 0 } as { number_status: string; distinct_reporters: number };
    for (let i = 0; i < dto.count; i++) {
      const { device_id } = await this.devices.register('demo', 'en', 'MTN', true);
      const row = await this.reports.save(
        this.reports.create({
          client_report_id: randomUUID(),
          device_id,
          number,
          source: 'USER_CONFIRMED',
          reason: 'AUTO_DETECTED',
          incident_id: randomUUID(),
          signature: 'CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL',
          score: 110,
          level: 'HIGH',
          occurred_at: new Date(),
          received_at: new Date(),
          result: null,
        }),
      );
      last = await this.numbers.applyReport(number);
      await this.reports.update(row.report_id, { result: last } as any);
    }
    await this.audit.record(user.email, 'DEMO_SIMULATE_REPORTS', `number:${number}`, { count: dto.count });
    return { created: dto.count, ...last };
  }

  @Post('simulate-outcomes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Add outcomes from new fake devices', description: 'Same code path as real outcomes: votes, corrections and missed-scam candidates fire normally.' })
  @ApiOkResponse({ type: SimulateOutcomesResultDto })
  async simulateOutcomes(@Body() dto: SimulateOutcomesDto, @CurrentUser() user: JwtUser) {
    let correction_created = false;
    for (let i = 0; i < dto.count; i++) {
      const { device_id } = await this.devices.register('demo', 'en', 'MTN', true);
      const row = await this.outcomes.save(
        this.outcomes.create({
          client_outcome_id: randomUUID(),
          device_id,
          incident_id: randomUUID(),
          signature: dto.signature,
          items: dto.items,
          modifiers: dto.modifiers,
          score: dto.score ?? DEFAULT_SCORE[dto.level],
          level: dto.level,
          outcome: dto.outcome,
          label_source: dto.label_source,
          number: null,
          occurred_at: new Date(),
          received_at: new Date(),
          result: null,
        }),
      );
      const created = await this.learning.afterOutcome(row);
      correction_created ||= created;
      await this.outcomes.update(row.outcome_id, { result: { accepted: true, correction_created: created } } as any);
    }
    await this.audit.record(user.email, 'DEMO_SIMULATE_OUTCOMES', `signature:${dto.signature}`, { count: dto.count, outcome: dto.outcome, level: dto.level });
    return { created: dto.count, correction_created };
  }
}
