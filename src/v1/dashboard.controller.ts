import { networkOf, networkPatterns } from '../common/phone';
import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { Repository } from 'typeorm';
import { Errors } from '../common/errors';
import { reportableNumber } from '../common/phone';
import { AuditService } from './audit.service';
import type { JwtUser } from './auth';
import { CurrentUser, JwtAuthGuard, Roles } from './auth';
import {
  AlertPageDto,
  AlertsQuery,
  AppealDto,
  AppealPageDto,
  AppealsQuery,
  AuditPageDto,
  CandidatePageDto,
  CandidatesQuery,
  CorrectionDto,
  CorrectionPageDto,
  CorrectionsQuery,
  ErrorDto,
  NoteDto,
  NumberDetailDto,
  NumberItemDto,
  NumberPageDto,
  NumbersQuery,
  ExportQuery,
  PageQuery,
  PatchAppealDto,
  PatchNumberDto,
  SequencePageDto,
  StatsDto,
  TacticBodyDto,
  TacticDto,
  TacticPageDto,
  TacticPatchDto,
} from './dto';
import { AlertRow, Appeal } from './entities';
import type { NumberStatus } from './enums';
import { LearningService } from './learning.service';
import { NumbersService } from './numbers.service';
import { StatsService } from './stats.service';

const page = (q: { page?: number; page_size?: number }) => ({ p: q.page ?? 1, size: q.page_size ?? 50 });
const toE164 = (raw: string) => {
  const n = reportableNumber(decodeURIComponent(raw));
  if (!n) throw Errors.invalidNumber();
  return n;
};

/**
 * Oversight dashboard (Part A5). All endpoints need `Authorization: Bearer <jwt>`.
 * Reads: any role. Writes: ADMIN and REVIEWER. PARTNER gets 403 on every write.
 */
@ApiTags('Dashboard')
@ApiBearerAuth('jwt')
@ApiUnauthorizedResponse({ type: ErrorDto, description: 'Missing or expired JWT' })
@ApiForbiddenResponse({ type: ErrorDto, description: 'Role not allowed (PARTNER on writes, non-ADMIN on audit)' })
@Controller('v1')
@UseGuards(JwtAuthGuard)
export class DashboardController {
  constructor(
    private readonly stats: StatsService,
    private readonly numbers: NumbersService,
    private readonly learning: LearningService,
    private readonly audit: AuditService,
    @InjectRepository(AlertRow) private readonly alerts: Repository<AlertRow>,
    @InjectRepository(Appeal) private readonly appeals: Repository<Appeal>,
  ) {}

  /* ---------------- overview ---------------- */

  @Get('stats')
  @ApiOperation({ summary: 'Overview figures', description: 'Today counts (UTC = Ghana time), 14-day daily series (oldest first) and top signatures.' })
  @ApiOkResponse({ type: StatsDto })
  getStats() {
    return this.stats.stats();
  }

  /* ---------------- numbers ---------------- */

  @Get('numbers')
  @ApiOperation({ summary: 'List numbers', description: 'Filter by `status`, search with `q` (part of a number in any format).' })
  @ApiOkResponse({ type: NumberPageDto })
  listNumbers(@Query() q: NumbersQuery, @CurrentUser() user: JwtUser) {
    const { p, size } = page(q);
    // A telco partner sees only numbers on its own network
    const network = user.role === 'PARTNER' ? (user.provider ?? '__none__') : q.network;
    return this.numbers.list(q.status, q.q, p, size, network);
  }

  @Get('numbers/:number')
  @ApiParam({ name: 'number', example: '%2B233241234567', description: 'E.164 number, URL-encoded' })
  @ApiOperation({ summary: 'Number detail', description: 'Counts plus reports, unblocks, appeals and status history.' })
  @ApiOkResponse({ type: NumberDetailDto })
  @ApiNotFoundResponse({ type: ErrorDto })
  numberDetail(@Param('number') number: string, @CurrentUser() user: JwtUser) {
    const e164 = toE164(number);
    if (user.role === 'PARTNER' && networkOf(e164) !== user.provider) throw Errors.notFound('Number');
    return this.numbers.detail(e164);
  }

  @Patch('numbers/:number')
  @Roles('ADMIN', 'REVIEWER')
  @ApiParam({ name: 'number', example: '%2B233241234567' })
  @ApiOperation({ summary: 'Change a number’s status', description: 'Any status; `reason` is required. Written to history and the audit log.' })
  @ApiOkResponse({ type: NumberItemDto })
  async patchNumber(@Param('number') raw: string, @Body() dto: PatchNumberDto, @CurrentUser() user: JwtUser) {
    const number = toE164(raw);
    const before = await this.numbers.detail(number);
    const updated = await this.numbers.reviewerSetStatus(number, dto.status as NumberStatus, dto.reason, user.email);
    await this.audit.record(user.email, 'NUMBER_STATUS_CHANGED', `number:${number}`, { from: before.status, to: dto.status, reason: dto.reason });
    return updated;
  }

  /* ---------------- alerts ---------------- */

  @Get('alerts')
  @ApiOperation({ summary: 'Live provider alerts', description: 'Newest first. Poll with `since`. PARTNER users see alerts for their own customers and for scam numbers on their own network.' })
  @ApiOkResponse({ type: AlertPageDto })
  async listAlerts(@Query() q: AlertsQuery, @CurrentUser() user: JwtUser) {
    const { p, size } = page(q);
    const qb = this.alerts.createQueryBuilder('a').orderBy('a.received_at', 'DESC').skip((p - 1) * size).take(size);
    if (q.since) qb.andWhere('a.received_at > :since', { since: new Date(q.since) });
    if (user.role === 'PARTNER') {
      // A telco partner sees attacks on its own customers, and any attack from a scam number on its network
      const prov = user.provider ?? '__none__';
      qb.andWhere('(a.provider = :prov OR a.scam_number LIKE ANY(:pats))', { prov, pats: networkPatterns(prov) });
    } else if (q.provider) qb.andWhere('a.provider = :prov', { prov: q.provider });
    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map(({ device_id: _d, ...a }) => ({ ...a, scam_network: networkOf(a.scam_number) })),
      total,
    };
  }

  /* ---------------- sequences and corrections ---------------- */

  @Get('sequences')
  @ApiOperation({ summary: 'Sequences and their adjustments', description: 'Every signature seen, its shared adjustment and response/outcome counts, sorted by responses.' })
  @ApiOkResponse({ type: SequencePageDto })
  sequences(@Query() q: PageQuery) {
    const { p, size } = page(q);
    return this.learning.sequences(p, size);
  }

  @Get('corrections')
  @ApiOperation({ summary: 'Sequence corrections', description: 'Filter by status (PENDING, APPROVED, REJECTED).' })
  @ApiOkResponse({ type: CorrectionPageDto })
  corrections(@Query() q: CorrectionsQuery) {
    const { p, size } = page(q);
    return this.learning.listCorrections(q.status, p, size);
  }

  @Post('corrections/:id/approve')
  @HttpCode(200)
  @Roles('ADMIN', 'REVIEWER')
  @ApiOperation({ summary: 'Approve a correction', description: 'Sets the signature’s shared adjustment to clamp(current + delta, −30, +50) and increases sync_version.' })
  @ApiOkResponse({ type: CorrectionDto })
  approveCorrection(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @CurrentUser() user: JwtUser) {
    return this.learning.decideCorrection(id, true, dto.note, user.email);
  }

  @Post('corrections/:id/reject')
  @HttpCode(200)
  @Roles('ADMIN', 'REVIEWER')
  @ApiOperation({ summary: 'Reject a correction', description: 'Nothing changes; the votes stay used.' })
  @ApiOkResponse({ type: CorrectionDto })
  rejectCorrection(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @CurrentUser() user: JwtUser) {
    return this.learning.decideCorrection(id, false, dto.note, user.email);
  }

  /* ---------------- tactic candidates and tactics ---------------- */

  @Get('tactic-candidates')
  @ApiOperation({ summary: 'Candidate tactics', description: 'From 3+ matching tactic reports, or a single LOW missed scam. Includes up to 5 examples.' })
  @ApiOkResponse({ type: CandidatePageDto })
  candidates(@Query() q: CandidatesQuery) {
    const { p, size } = page(q);
    return this.learning.listCandidates(q.status, p, size);
  }

  @Post('tactic-candidates/:id/approve')
  @HttpCode(200)
  @Roles('ADMIN', 'REVIEWER')
  @ApiOperation({ summary: 'Approve a candidate', description: 'Creates an ACTIVE tactic (bonus 20 or 40) and increases sync_version.' })
  @ApiOkResponse({ type: TacticDto })
  approveCandidate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TacticBodyDto, @CurrentUser() user: JwtUser) {
    return this.learning.approveCandidate(id, { ...dto, messages: { ...dto.messages } as Record<string, string> }, user.email);
  }

  @Post('tactic-candidates/:id/reject')
  @HttpCode(200)
  @Roles('ADMIN', 'REVIEWER')
  @ApiOperation({ summary: 'Reject a candidate' })
  rejectCandidate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @CurrentUser() user: JwtUser) {
    return this.learning.rejectCandidate(id, dto.note, user.email);
  }

  @Get('tactics')
  @ApiOperation({ summary: 'Tactic library', description: 'All tactics with times_fired and false_alarms.' })
  @ApiOkResponse({ type: TacticPageDto })
  tactics(@Query() q: PageQuery) {
    const { p, size } = page(q);
    return this.learning.listTactics(p, size);
  }

  @Post('tactics')
  @HttpCode(201)
  @Roles('ADMIN', 'REVIEWER')
  @ApiOperation({ summary: 'Create a tactic', description: 'Same body as candidate approval.' })
  @ApiCreatedResponse({ type: TacticDto })
  createTactic(@Body() dto: TacticBodyDto, @CurrentUser() user: JwtUser) {
    return this.learning.createTactic({ ...dto, messages: { ...dto.messages } as Record<string, string> }, user.email);
  }

  @Patch('tactics/:id')
  @Roles('ADMIN', 'REVIEWER')
  @ApiOperation({ summary: 'Change a tactic', description: '`{ "status": "INACTIVE" }` or `{ "bonus": 20 }` (bonus must be 20 or 40).' })
  @ApiOkResponse({ type: TacticDto })
  patchTactic(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TacticPatchDto, @CurrentUser() user: JwtUser) {
    if (dto.status === undefined && dto.bonus === undefined) throw Errors.validation('Send status or bonus');
    return this.learning.updateTactic(id, dto, user.email);
  }

  /* ---------------- exports ---------------- */

  @Get('exports/report.xlsx')
  @ApiProduces('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @ApiOperation({
    summary: '(added) Partner report as a formatted Excel workbook',
    description: 'Summary by network, confirmed scam numbers and the watch list (reported / under review), with risk scores and scam patterns in plain words. PARTNER users always get their own network. Audited.',
  })
  @ApiOkResponse({ description: 'Excel workbook (.xlsx)' })
  async exportReport(@Query() q: ExportQuery, @CurrentUser() user: JwtUser, @Res() res: Response) {
    const network = user.role === 'PARTNER' ? (user.provider ?? '__none__') : q.network;
    const { file, rows } = await this.numbers.partnerReport(network, user.email);
    await this.audit.record(user.email, 'EXPORT_PARTNER_REPORT', `report${network ? `:${network}` : ''}`, { rows, network: network ?? 'ALL' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="nomo-scam-report${network ? `-${network.toLowerCase()}` : ''}-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.send(file);
  }

  @Get('exports/confirmed.csv')
  @ApiProduces('text/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @ApiOperation({ summary: 'Partner export of confirmed numbers', description: 'CSV header: number,status,distinct_reporters,first_reported_at,last_reported_at,top_reason. Audited.' })
  @ApiOkResponse({ description: 'text/csv', schema: { type: 'string', example: 'number,status,distinct_reporters,first_reported_at,last_reported_at,top_reason\n+233209998887,CONFIRMED,3,…' } })
  async exportCsv(@Query() q: ExportQuery, @CurrentUser() user: JwtUser, @Res() res: Response) {
    // A telco partner gets the confirmed scam numbers on its own network
    const network = user.role === 'PARTNER' ? (user.provider ?? '__none__') : q.network;
    const { csv, rows } = await this.numbers.confirmedCsv(network);
    await this.audit.record(user.email, 'EXPORT_CONFIRMED_CSV', `numbers:CONFIRMED${network ? `:${network}` : ''}`, { rows, network: network ?? 'ALL' });
    res.setHeader('Content-Disposition', `attachment; filename="confirmed-numbers${network ? `-${network.toLowerCase()}` : ''}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  }

  /* ---------------- appeals (review) ---------------- */

  @Get('appeals')
  @ApiOperation({ summary: 'Review appeals', description: 'Filter by status (OPEN, UPHELD, REJECTED).' })
  @ApiOkResponse({ type: AppealPageDto })
  async listAppeals(@Query() q: AppealsQuery, @CurrentUser() user: JwtUser) {
    const { p, size } = page(q);
    const qb = this.appeals.createQueryBuilder('ap').orderBy('ap.created_at', 'DESC').skip((p - 1) * size).take(size);
    if (q.status) qb.andWhere('ap.status = :status', { status: q.status });
    if (user.role === 'PARTNER') qb.andWhere('ap.number LIKE ANY(:pats)', { pats: networkPatterns(user.provider ?? '__none__') });
    const [items, total] = await qb.getManyAndCount();
    return { items, total };
  }

  @Patch('appeals/:id')
  @Roles('ADMIN', 'REVIEWER')
  @ApiOperation({ summary: 'Decide an appeal', description: 'UPHELD -> number CLEARED. REJECTED -> number back to its status before the appeal.' })
  @ApiOkResponse({ type: AppealDto })
  async decideAppeal(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchAppealDto, @CurrentUser() user: JwtUser) {
    const appeal = await this.numbers.decideAppeal(id, dto.status, dto.note, user.email);
    await this.audit.record(user.email, 'APPEAL_DECIDED', `appeal:${id}`, { number: appeal.number, status: dto.status, note: dto.note ?? null });
    return appeal;
  }

  /* ---------------- audit ---------------- */

  @Get('audit')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Audit log', description: 'ADMIN only. Newest first.' })
  @ApiOkResponse({ type: AuditPageDto })
  auditLog(@Query() q: PageQuery) {
    const { p, size } = page(q);
    return this.audit.list(p, size);
  }
}
