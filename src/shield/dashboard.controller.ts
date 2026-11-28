import { Body, Controller, Get, Header, HttpCode, Ip, Param, ParseUUIDPipe, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditService } from '../auth/audit.service';
import type { AuthUser } from '../auth/auth.guard';
import { CurrentUser, DashboardAuthGuard, Roles } from '../auth/auth.guard';
import { ContextService } from './context.service';
import { DashboardService } from './dashboard.service';
import { IntelService } from './intel.service';
import {
  AppealDecisionDto,
  AppealPageDto,
  AppealsQuery,
  AuditPageDto,
  AuditQuery,
  DecisionDto,
  FeedbackDto,
  ListNumbersQuery,
  NumberDetailDto,
  NumberDto,
  NumberPageDto,
  OverviewDto,
  OverviewQuery,
  PageQuery,
  PatternDto,
  PatternReviewDto,
  ReviewItemDto,
  ReviewTacticDto,
  SetStatusDto,
  TacticDetailDto,
  TacticDto,
  TacticsQuery,
  UpdateTacticDto,
} from './shield.dto';
import { TacticsService } from './tactics.service';

/**
 * Oversight dashboard. Every endpoint needs `Authorization: Bearer <token>` from POST /auth/login.
 * Roles: admin (everything), reviewer (view + decide + export), partner (confirmed numbers, stats, export).
 */
@ApiTags('Dashboard')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or expired token.' })
@ApiForbiddenResponse({ description: 'Your role cannot do this.' })
@Controller('dashboard')
@UseGuards(DashboardAuthGuard)
export class DashboardController {
  constructor(
    private readonly dash: DashboardService,
    private readonly intel: IntelService,
    private readonly ctx: ContextService,
    private readonly audit: AuditService,
    private readonly tactics: TacticsService,
  ) {}

  /* ---------------- tactics (spec 7.8) ---------------- */

  @Get('tactics')
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Learned scam tactics',
    description: 'Candidates waiting for review (3 phones in 30 days, or a successful-scam report), approved tactics with fired / false-alarm counts, and the rest.',
  })
  @ApiOkResponse({ type: TacticDto, isArray: true })
  listTactics(@Query() q: TacticsQuery) {
    return this.tactics.list(q.status);
  }

  @Get('tactics/:id')
  @Roles('reviewer')
  @ApiOperation({ summary: 'One tactic with example step sequences, successful-scam reports and shared wording' })
  @ApiOkResponse({ type: TacticDetailDto })
  @ApiNotFoundResponse()
  tacticDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.tactics.detail(id);
  }

  @Patch('tactics/:id')
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Name a tactic, write its warning messages, adjust points',
    description: 'Points are suggested so the score passes 60 before the harmful step and reaches 100 just before money moves; adjust per step here.',
  })
  @ApiOkResponse({ type: TacticDto })
  async updateTactic(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTacticDto, @CurrentUser() user: AuthUser, @Ip() ip: string) {
    const t = await this.tactics.update(id, { name: dto.name, messages: dto.messages, steps: dto.steps as any });
    await this.audit.record(user, 'tactic_update', { type: 'tactic', id }, { name: dto.name, languages: Object.keys(dto.messages ?? {}), pointsChanged: !!dto.steps }, ip);
    return t;
  }

  @Post('tactics/:id/review')
  @HttpCode(200)
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Approve, reject or switch off a tactic',
    description: 'Approved tactics are added to the library phones download (GET /app/tactics). Approving needs a name and an English warning.',
  })
  @ApiOkResponse({ type: TacticDto })
  async reviewTactic(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewTacticDto, @CurrentUser() user: AuthUser, @Ip() ip: string) {
    const t = await this.tactics.review(id, dto.status, dto.note, user.id);
    await this.audit.record(user, 'tactic_review', { type: 'tactic', id }, { status: dto.status, note: dto.note }, ip);
    return t;
  }

  /* ---------------- overview ---------------- */

  @Get('overview')
  @Roles('reviewer', 'partner')
  @ApiOperation({
    summary: 'Headline figures and daily trends',
    description: 'Reports received, numbers confirmed, scam calls ended, warnings shown, network plug-in interventions, top reasons and scam types.',
  })
  @ApiOkResponse({ type: OverviewDto })
  overview(@Query() q: OverviewQuery) {
    return this.dash.overview(q.days ?? 30);
  }

  /* ---------------- numbers ---------------- */

  @Get('numbers')
  @Roles('reviewer', 'partner')
  @ApiOperation({
    summary: 'Search the fraud list',
    description: 'Filter by status, search by part of a number, sort by reports / last reported / created. Partners only ever get confirmed numbers.',
  })
  @ApiOkResponse({ type: NumberPageDto })
  numbers(@Query() q: ListNumbersQuery, @CurrentUser() user: AuthUser) {
    return this.dash.listNumbers(q, user);
  }

  @Get('numbers/:id')
  @Roles('reviewer', 'partner')
  @ApiOperation({
    summary: 'Everything about one number',
    description: 'Who reported it and when (anonymous tags), signals and reasons, reports per day, unblocks, appeals and full status history.',
  })
  @ApiOkResponse({ type: NumberDetailDto })
  @ApiNotFoundResponse()
  number(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.dash.numberDetail(id, user);
  }

  @Post('numbers/:id/status')
  @HttpCode(200)
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Confirm, clear, or keep a number under review',
    description:
      'A reason is required and is recorded in the status history and audit log. `confirmed` and `under_review` hold until a reviewer changes them; ' +
      '`cleared` removes the number from every phone and starts its report count from zero.',
  })
  @ApiOkResponse({ type: NumberDto })
  async setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetStatusDto, @CurrentUser() user: AuthUser, @Ip() ip: string) {
    const before = await this.dash.numberDetail(id, user);
    const n = await this.intel.setStatus(id, dto.status, dto.reason, { id: user.id, name: user.name });
    await this.audit.record(user, 'status_change', { type: 'number', id }, { from: before.number.status, to: n.status, reason: dto.reason }, ip);
    return n;
  }

  /* ---------------- review queue ---------------- */

  @Get('review-queue')
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Numbers that need a human decision',
    description: 'Under review, open appeals, unblocked by several users, sudden report spikes, and confirmed numbers with no reports for 90 days.',
  })
  @ApiOkResponse({ type: ReviewItemDto, isArray: true })
  reviewQueue() {
    return this.dash.reviewQueue();
  }

  /* ---------------- appeals ---------------- */

  @Get('appeals')
  @Roles('reviewer')
  @ApiOperation({ summary: 'List appeals', description: 'Filter by status; newest first.' })
  @ApiOkResponse({ type: AppealPageDto })
  appeals(@Query() q: AppealsQuery) {
    return this.dash.listAppeals(q.status, q.page ?? 1, q.limit ?? 50);
  }

  @Post('appeals/:id/decision')
  @HttpCode(200)
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Decide an appeal',
    description: '`upheld` clears the number; `rejected` confirms it. A reason is required; the decision is audited and the person can see it via GET /appeals/{id}.',
  })
  @ApiOkResponse({ description: '{ appeal, number }' })
  async decideAppeal(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppealDecisionDto, @CurrentUser() user: AuthUser, @Ip() ip: string) {
    const res = await this.intel.decideAppeal(id, dto.decision, dto.reason, { id: user.id, name: user.name });
    await this.audit.record(user, 'appeal_decision', { type: 'appeal', id }, { decision: dto.decision, reason: dto.reason, numberId: res.number.id }, ip);
    return res;
  }

  /* ---------------- export ---------------- */

  @Get('export/confirmed.csv')
  @Roles('reviewer', 'partner')
  @ApiProduces('text/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @ApiOperation({
    summary: 'Download confirmed numbers as a spreadsheet (CSV)',
    description: 'For telcos and the CSA: number, reporting phones, first/last report dates, confirmation date and scam types. Every export is audited.',
  })
  @ApiOkResponse({ description: 'CSV file', schema: { type: 'string', example: 'number,kind,reporting_phones_30d,...\n233241234567,number,3,...' } })
  async export(@CurrentUser() user: AuthUser, @Ip() ip: string, @Res() res: Response) {
    const { csv, rows } = await this.dash.confirmedCsv();
    await this.audit.record(user, 'export', { type: 'confirmed_numbers', id: null }, { rows }, ip);
    res.setHeader('Content-Disposition', `attachment; filename="momo-shield-confirmed-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  }

  /* ---------------- audit log ---------------- */

  @Get('audit-log')
  @Roles('reviewer')
  @ApiOperation({ summary: 'Who did what, and when', description: 'Status changes, appeal decisions, exports, sign-ins and user changes.' })
  @ApiOkResponse({ type: AuditPageDto })
  auditLog(@Query() q: AuditQuery) {
    return this.audit.list({ action: q.action, actorId: q.actorId, page: q.page ?? 1, limit: q.limit ?? 50 });
  }

  /* ---------------- network plug-in ---------------- */

  @Get('network/decisions')
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Recent answers given to the networks',
    description: 'Each decision the plug-in gave MTN / Telecel / AT, with the score and every reason. Customer numbers are not shown (pseudonymised).',
  })
  @ApiOkResponse({ type: DecisionDto, isArray: true })
  decisions(@Query() q: PageQuery) {
    return this.dash.recentDecisions(q.page ?? 1, q.limit ?? 50);
  }

  @Post('network/decisions/:id/feedback')
  @HttpCode(200)
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Mark a network decision as a false alarm or a real scam',
    description: 'A false alarm marks the two parties as trusted, so the plug-in does not warn on that relationship again.',
  })
  @ApiOkResponse({ type: DecisionDto })
  async feedback(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FeedbackDto, @CurrentUser() user: AuthUser, @Ip() ip: string) {
    const d = await this.dash.decisionFeedback(id);
    d.outcome = dto.verdict === 'false_alarm' ? 'false_alarm' : 'confirmed_scam';
    if (dto.verdict === 'false_alarm' && d.subjectHash && d.counterpartyHash) await this.ctx.markTrusted(d.subjectHash, d.counterpartyHash);
    const saved = await this.dash.saveDecision(d);
    await this.audit.record(user, 'decision_feedback', { type: 'decision', id }, { verdict: dto.verdict }, ip);
    return saved;
  }

  @Get('network/patterns')
  @Roles('reviewer')
  @ApiOperation({
    summary: 'Scam scripts learned from network and provider reports',
    description: 'Candidates are grouped automatically; approved ones are used by the plug-in to score business texts.',
  })
  @ApiOkResponse({ type: PatternDto, isArray: true })
  patterns(@Query('status') status?: string) {
    return this.intel.listPatterns(status);
  }

  @Post('network/patterns/:id/review')
  @HttpCode(200)
  @Roles('reviewer')
  @ApiOperation({ summary: 'Approve or reject a learned scam script' })
  @ApiOkResponse({ type: PatternDto })
  async reviewPattern(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PatternReviewDto, @CurrentUser() user: AuthUser, @Ip() ip: string) {
    const p = await this.intel.reviewPattern(id, dto.status);
    await this.audit.record(user, 'pattern_review', { type: 'pattern', id }, { status: dto.status }, ip);
    return p;
  }
}
