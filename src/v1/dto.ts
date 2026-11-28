import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  APPEAL_STATUSES,
  ASKED_TO,
  CANDIDATE_STATUSES,
  CHAIN_ITEMS,
  CLAIMS,
  CORRECTION_STATUSES,
  HAPPENED_TO,
  LABEL_SOURCES,
  LANGUAGES,
  LEVELS,
  MODIFIERS,
  NUMBER_STATUSES,
  OUTCOMES,
  POSED_AS,
  PROVIDERS,
  REPORT_REASONS,
  REPORT_SOURCES,
  RESPONSE_ACTIONS,
  ROLES,
  SCAM_RESULTS,
  START_CHANNELS,
  TACTIC_STATUSES,
} from './enums';

const UUID_DOC = 'Client-generated UUID v4. Re-sending the same id returns the original result (HTTP 200) and changes nothing.';
const TIME = { format: 'date-time', example: '2026-11-28T10:06:00Z' };
const NUMBER_DOC = { example: '+233241234567', description: 'Any Ghana format; normalised to E.164. Invalid -> 422 INVALID_NUMBER.' };
const SIG = { example: 'BAIT_FAKE_ALERT>CALLER_UNFAMILIAR>CALLER_LINKED_BAIT', description: 'Part A4 sequence signature' };

/* ================================================================== */
/* Common                                                             */
/* ================================================================== */

export class PageQuery {
  @ApiPropertyOptional({ default: 1, minimum: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) page_size?: number;
}

export class ErrorBody {
  @ApiProperty({ example: 'INVALID_NUMBER' }) code: string;
  @ApiProperty({ example: 'Phone number could not be normalised' }) message: string;
}
export class ErrorDto {
  @ApiProperty({ type: ErrorBody }) error: ErrorBody;
}

export class AcceptedDto {
  @ApiProperty({ example: true }) accepted: boolean;
}

export class OkDto {
  @ApiProperty({ example: true }) ok: boolean;
}

export class NoteDto {
  @ApiPropertyOptional({ example: 'Checked against 3 incident timelines' }) @IsOptional() @IsString() @MaxLength(500) note?: string;
}

/* ================================================================== */
/* Device endpoints                                                   */
/* ================================================================== */

export class HealthDto {
  @ApiProperty({ example: 'ok' }) status: string;
  @ApiProperty({ example: 42 }) sync_version: number;
}

export class RegisterDeviceDto {
  @ApiProperty({ example: '0.1.0' }) @IsString() @MaxLength(32) app_version: string;
  @ApiProperty({ enum: LANGUAGES, example: 'en' }) @IsIn(LANGUAGES) language: string;
  @ApiPropertyOptional({ enum: PROVIDERS, example: 'MTN' }) @IsOptional() @IsIn(PROVIDERS) provider?: string;
}

export class RegisterDeviceResultDto {
  @ApiProperty({ format: 'uuid' }) device_id: string;
  @ApiProperty({ description: 'Send as `Authorization: Bearer <device_token>` on every device call. Shown once; store it securely.' })
  device_token: string;
}

export class ResponseEventDto {
  @ApiProperty({ format: 'uuid', description: UUID_DOC }) @IsUUID() client_response_id: string;
  @ApiProperty({ example: '9b2f…', description: 'The phone’s incident id' }) @IsString() @MaxLength(64) incident_id: string;
  @ApiProperty(SIG) @IsString() @MaxLength(400) signature: string;
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true }) @IsArray() @ArrayMaxSize(20) @IsIn(CHAIN_ITEMS, { each: true }) items: string[];
  @ApiProperty({ enum: MODIFIERS, isArray: true }) @IsArray() @ArrayMaxSize(2) @IsIn(MODIFIERS, { each: true }) modifiers: string[];
  @ApiProperty({ example: 60 }) @Type(() => Number) @IsInt() score: number;
  @ApiProperty({ enum: LEVELS }) @IsIn(LEVELS) level: string;
  @ApiProperty({ enum: RESPONSE_ACTIONS }) @IsIn(RESPONSE_ACTIONS) action: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String }) @IsOptional() @IsUUID() tactic_id?: string | null;
  @ApiProperty(TIME) @IsISO8601() occurred_at: string;
}

export class ReportDto {
  @ApiProperty({ format: 'uuid', description: UUID_DOC }) @IsUUID() client_report_id: string;
  @ApiProperty(NUMBER_DOC) @IsString() @MaxLength(32) number: string;
  @ApiProperty({ enum: REPORT_SOURCES }) @IsIn(REPORT_SOURCES) source: string;
  @ApiProperty({ enum: REPORT_REASONS }) @IsIn(REPORT_REASONS) reason: string;
  @ApiPropertyOptional({ nullable: true, type: String, description: 'null for MANUAL reports' }) @IsOptional() @IsString() @MaxLength(64) incident_id?: string | null;
  @ApiPropertyOptional({ ...SIG, nullable: true, type: String }) @IsOptional() @IsString() @MaxLength(400) signature?: string | null;
  @ApiPropertyOptional({ nullable: true, type: Number, example: 160 }) @IsOptional() @Type(() => Number) @IsInt() score?: number | null;
  @ApiPropertyOptional({ enum: LEVELS, nullable: true }) @IsOptional() @IsIn(LEVELS) level?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 200, example: 'Said he was from the lottery board', description: '(added) What happened, typed by the user when reason is OTHER' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
  @ApiProperty(TIME) @IsISO8601() occurred_at: string;
}

export class ReportResultDto {
  @ApiProperty({ enum: NUMBER_STATUSES }) number_status: string;
  @ApiProperty({ example: 1, description: 'Distinct devices that reported it in the last 30 days' }) distinct_reporters: number;
}

export class UnblockDto {
  @ApiProperty({ format: 'uuid', description: UUID_DOC }) @IsUUID() client_unblock_id: string;
  @ApiProperty(NUMBER_DOC) @IsString() @MaxLength(32) number: string;
  @ApiPropertyOptional({ nullable: true, type: String }) @IsOptional() @IsString() @MaxLength(64) incident_id?: string | null;
  @ApiPropertyOptional({ ...SIG, nullable: true, type: String }) @IsOptional() @IsString() @MaxLength(400) signature?: string | null;
  @ApiProperty(TIME) @IsISO8601() occurred_at: string;
}

export class UnblockResultDto {
  @ApiProperty({ enum: NUMBER_STATUSES, nullable: true, description: 'null if the number was never reported' }) number_status: string | null;
}

export class OutcomeDto {
  @ApiProperty({ format: 'uuid', description: UUID_DOC }) @IsUUID() client_outcome_id: string;
  @ApiPropertyOptional({ nullable: true, type: String }) @IsOptional() @IsString() @MaxLength(64) incident_id?: string | null;
  @ApiProperty({ ...SIG, example: 'CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL' }) @IsString() @MaxLength(400) signature: string;
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true }) @IsArray() @ArrayMaxSize(20) @IsIn(CHAIN_ITEMS, { each: true }) items: string[];
  @ApiProperty({ enum: MODIFIERS, isArray: true }) @IsArray() @ArrayMaxSize(2) @IsIn(MODIFIERS, { each: true }) modifiers: string[];
  @ApiProperty({ example: 20 }) @Type(() => Number) @IsInt() score: number;
  @ApiProperty({ enum: LEVELS }) @IsIn(LEVELS) level: string;
  @ApiProperty({ enum: OUTCOMES }) @IsIn(OUTCOMES) outcome: string;
  @ApiProperty({ enum: LABEL_SOURCES }) @IsIn(LABEL_SOURCES) label_source: string;
  @ApiPropertyOptional({ ...NUMBER_DOC, nullable: true, type: String }) @IsOptional() @IsString() @MaxLength(32) number?: string | null;
  @ApiProperty(TIME) @IsISO8601() occurred_at: string;
}

export class OutcomeResultDto {
  @ApiProperty({ example: true }) accepted: boolean;
  @ApiProperty({ example: false, description: 'true when this outcome completed 3 votes and created a PENDING correction' }) correction_created: boolean;
}

export class AlertDto {
  @ApiProperty({ format: 'uuid', description: UUID_DOC }) @IsUUID() client_alert_id: string;
  @ApiPropertyOptional({ nullable: true, type: String }) @IsOptional() @IsString() @MaxLength(64) incident_id?: string | null;
  @ApiProperty({ enum: PROVIDERS }) @IsIn(PROVIDERS) provider: string;
  @ApiPropertyOptional({ example: '+233551112222', nullable: true, type: String, description: 'The user’s own wallet number (entered in onboarding)' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  user_wallet_number?: string | null;
  @ApiPropertyOptional({ ...NUMBER_DOC, nullable: true, type: String }) @IsOptional() @IsString() @MaxLength(32) scam_number?: string | null;
  @ApiProperty(SIG) @IsString() @MaxLength(400) signature: string;
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true }) @IsArray() @ArrayMaxSize(20) @IsIn(CHAIN_ITEMS, { each: true }) items: string[];
  @ApiProperty({ example: 110 }) @Type(() => Number) @IsInt() score: number;
  @ApiProperty({ enum: LEVELS, example: 'HIGH' }) @IsIn(LEVELS) level: string;
  @ApiProperty() @IsBoolean() involved_auth: boolean;
  @ApiProperty() @IsBoolean() call_in_progress: boolean;
  @ApiProperty(TIME) @IsISO8601() occurred_at: string;
}

export class AlertResultDto {
  @ApiProperty({ format: 'uuid' }) alert_id: string;
}

export class TacticReportDto {
  @ApiProperty({ format: 'uuid', description: UUID_DOC }) @IsUUID() client_tactic_report_id: string;
  @ApiProperty({ enum: START_CHANNELS }) @IsIn(START_CHANNELS) start_channel: string;
  @ApiProperty({ enum: POSED_AS }) @IsIn(POSED_AS) posed_as: string;
  @ApiProperty({ enum: CLAIMS }) @IsIn(CLAIMS) claim: string;
  @ApiProperty({ enum: ASKED_TO, isArray: true, example: ['SEND_MONEY'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @IsIn(ASKED_TO, { each: true })
  asked_to: string[];
  @ApiProperty({ enum: HAPPENED_TO }) @IsIn(HAPPENED_TO) happened_to: string;
  @ApiProperty({ enum: SCAM_RESULTS }) @IsIn(SCAM_RESULTS) result: string;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @ApiPropertyOptional({ maxLength: 500, description: 'Already redacted on the phone ([NUMBER], [CODE], [AMOUNT])' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  message_wording?: string | null;
  @ApiProperty(TIME) @IsISO8601() occurred_at: string;
}

/* ================================================================== */
/* Sync                                                               */
/* ================================================================== */

export class SyncQuery {
  @ApiPropertyOptional({ example: 41, description: 'The version the phone already has. Same as current -> { version, changed: false }.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version?: number;
}

export class SyncListsDto {
  @ApiProperty({ type: String, isArray: true, description: 'Hashes of CONFIRMED numbers: reject before ringing' }) confirmed: string[];
  @ApiProperty({ type: String, isArray: true, description: 'Hashes of REPORTED and UNDER_REVIEW numbers: CALLER_REPORTED (+20)' }) reported: string[];
  @ApiProperty({ type: String, isArray: true, description: 'Hashes of verified numbers (customer care, merchants): familiar' }) verified: string[];
}

export class SyncTacticDto {
  @ApiProperty({ format: 'uuid' }) tactic_id: string;
  @ApiProperty({ example: 'Job fee after call' }) name: string;
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true }) required_items: string[];
  @ApiProperty({ example: 40, enum: [20, 40] }) bonus: number;
  @ApiProperty({ example: { en: 'Scammers using this pattern ask you to send a fee after the call. Do not send money.' } }) messages: Record<string, string>;
}

export class SyncAdjustmentDto {
  @ApiProperty({ example: 'CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL' }) signature: string;
  @ApiProperty({ example: 10 }) adjustment: number;
}

export class SyncDto {
  @ApiProperty({ example: 42 }) version: number;
  @ApiProperty({ example: true }) changed: boolean;
  @ApiPropertyOptional({ format: 'date-time' }) generated_at?: string;
  @ApiPropertyOptional({ description: 'Exactly the Part A5 scoring_config object (points, caps, thresholds, windows, provider_sender_ids, classifier phrases)' })
  scoring_config?: Record<string, unknown>;
  @ApiPropertyOptional({ type: SyncListsDto }) lists?: SyncListsDto;
  @ApiPropertyOptional({ type: SyncTacticDto, isArray: true }) tactics?: SyncTacticDto[];
  @ApiPropertyOptional({ type: SyncAdjustmentDto, isArray: true }) sequence_adjustments?: SyncAdjustmentDto[];
}

/* ================================================================== */
/* Dashboard                                                          */
/* ================================================================== */

export class LoginDto {
  @ApiProperty({ example: 'reviewer@demo.momoshield' }) @IsEmail({ require_tld: false }) email: string;
  @ApiProperty({ example: 'Review123!' }) @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class UserDto {
  @ApiProperty({ format: 'uuid' }) user_id: string;
  @ApiProperty({ example: 'Ama Reviewer' }) name: string;
  @ApiProperty({ example: 'reviewer@demo.momoshield' }) email: string;
  @ApiProperty({ enum: ROLES }) role: string;
  @ApiPropertyOptional({ enum: PROVIDERS, nullable: true, description: 'Set only for PARTNER users' }) provider: string | null;
}

export class LoginResultDto {
  @ApiProperty({ description: 'JWT (12 hours). Send as `Authorization: Bearer <jwt>`.' }) token: string;
  @ApiProperty({ type: UserDto }) user: UserDto;
}

export class DailyStatDto {
  @ApiProperty({ example: '2026-11-28' }) date: string;
  @ApiProperty() reports: number;
  @ApiProperty() calls_ended: number;
  @ApiProperty() warnings: number;
}

export class TopSignatureDto {
  @ApiProperty(SIG) signature: string;
  @ApiProperty({ example: 9 }) responses: number;
}

export class StatsDto {
  @ApiProperty() reports_today: number;
  @ApiProperty() confirmed_numbers: number;
  @ApiProperty({ description: 'Responses CALL_ENDED + REJECTED_CONFIRMED today (UTC)' }) calls_ended_today: number;
  @ApiProperty({ description: 'Responses VOICE_WARNING + FULLSCREEN_WARNING today (UTC)' }) warnings_today: number;
  @ApiProperty() alerts_today: number;
  @ApiProperty() pending_corrections: number;
  @ApiProperty() open_candidates: number;
  @ApiProperty() open_appeals: number;
  @ApiProperty({ type: DailyStatDto, isArray: true, description: 'Last 14 days, oldest first' }) daily: DailyStatDto[];
  @ApiProperty({ type: TopSignatureDto, isArray: true }) top_signatures: TopSignatureDto[];
}

export class NumbersQuery extends PageQuery {
  @ApiPropertyOptional({ enum: NUMBER_STATUSES }) @IsOptional() @IsIn(NUMBER_STATUSES) status?: string;
  @ApiPropertyOptional({ example: '0241', description: 'Part of a number, any format' }) @IsOptional() @IsString() @MaxLength(32) q?: string;
  @ApiPropertyOptional({ enum: PROVIDERS, description: '(added) Only numbers on this network, from the number prefix' }) @IsOptional() @IsIn(PROVIDERS) network?: string;
}

export class ExportQuery {
  @ApiPropertyOptional({ enum: PROVIDERS, description: '(added) Only numbers on this network. PARTNER users always get their own network.' }) @IsOptional() @IsIn(PROVIDERS) network?: string;
}

export class NumberItemDto {
  @ApiProperty({ example: '+233241234567' }) number: string;
  @ApiProperty({ enum: NUMBER_STATUSES }) status: string;
  @ApiPropertyOptional({ enum: PROVIDERS, nullable: true, description: '(added) Network of the number, from its prefix' }) network: string | null;
  @ApiProperty({ example: 4 }) report_count: number;
  @ApiProperty({ example: 3 }) distinct_reporters: number;
  @ApiProperty({ example: 0 }) unblock_count: number;
  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String }) first_reported_at: string | null;
  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String }) last_reported_at: string | null;
}

export class NumberPageDto {
  @ApiProperty({ type: NumberItemDto, isArray: true }) items: NumberItemDto[];
  @ApiProperty() total: number;
}

export class NumberReportItemDto {
  @ApiProperty({ enum: REPORT_SOURCES }) source: string;
  @ApiProperty({ enum: REPORT_REASONS }) reason: string;
  @ApiPropertyOptional({ nullable: true, type: String }) signature: string | null;
  @ApiPropertyOptional({ enum: LEVELS, nullable: true }) level: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, description: '(added) free text for reason OTHER' }) note: string | null;
  @ApiProperty({ format: 'date-time' }) occurred_at: string;
  @ApiProperty({ example: '7b0c1d2e', description: 'First 8 characters of the device id' }) device_id: string;
}

export class NumberUnblockItemDto {
  @ApiPropertyOptional({ nullable: true, type: String }) signature: string | null;
  @ApiProperty({ format: 'date-time' }) occurred_at: string;
  @ApiProperty({ example: '7b0c1d2e' }) device_id: string;
}

export class NumberHistoryItemDto {
  @ApiPropertyOptional({ enum: NUMBER_STATUSES, nullable: true }) from_status: string | null;
  @ApiProperty({ enum: NUMBER_STATUSES }) to_status: string;
  @ApiProperty({ example: 'SYSTEM', description: 'Reviewer e-mail or SYSTEM' }) by: string;
  @ApiProperty() reason: string;
  @ApiProperty({ format: 'date-time' }) at: string;
}

export class AppealDto {
  @ApiProperty({ format: 'uuid' }) appeal_id: string;
  @ApiPropertyOptional({ example: '+233207776665' }) number?: string;
  @ApiProperty() contact: string;
  @ApiProperty() message: string;
  @ApiProperty({ enum: APPEAL_STATUSES }) status: string;
  @ApiPropertyOptional({ nullable: true, type: String }) note: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) decided_by: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' }) decided_at: string | null;
  @ApiProperty({ format: 'date-time' }) created_at: string;
}

export class NumberDetailDto extends NumberItemDto {
  @ApiProperty({ type: NumberReportItemDto, isArray: true }) reports: NumberReportItemDto[];
  @ApiProperty({ type: NumberUnblockItemDto, isArray: true }) unblocks: NumberUnblockItemDto[];
  @ApiProperty({ type: AppealDto, isArray: true }) appeals: AppealDto[];
  @ApiProperty({ type: NumberHistoryItemDto, isArray: true, description: 'Newest first' }) history: NumberHistoryItemDto[];
}

export class PatchNumberDto {
  @ApiProperty({ enum: NUMBER_STATUSES, example: 'CLEARED' }) @IsIn(NUMBER_STATUSES) status: string;
  @ApiProperty({ example: 'Verified as a pharmacy line' }) @IsString() @MinLength(1) @MaxLength(500) reason: string;
}

export class AlertsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PROVIDERS, description: '(added) ADMIN/REVIEWER: only alerts from customers of this network. PARTNER users always get their own.' }) @IsOptional() @IsIn(PROVIDERS) provider?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Only alerts received after this time (for polling)' }) @IsOptional() @IsISO8601() since?: string;
}

export class AlertItemDto extends AlertDto {
  @ApiProperty({ format: 'uuid' }) alert_id: string;
  @ApiProperty({ format: 'date-time' }) received_at: string;
}

export class AlertPageDto {
  @ApiProperty({ type: AlertItemDto, isArray: true }) items: AlertItemDto[];
  @ApiProperty() total: number;
}

export class SequenceDto {
  @ApiProperty(SIG) signature: string;
  @ApiProperty({ example: 10 }) shared_adjustment: number;
  @ApiProperty() responses: number;
  @ApiProperty() real_scams: number;
  @ApiProperty() false_alarms: number;
  @ApiProperty() missed_scams: number;
  @ApiPropertyOptional({ format: 'date-time', nullable: true, type: String }) last_seen_at: string | null;
}

export class SequencePageDto {
  @ApiProperty({ type: SequenceDto, isArray: true }) items: SequenceDto[];
  @ApiProperty() total: number;
}

export class StatusQuery extends PageQuery {
  @ApiPropertyOptional({ example: 'PENDING' }) @IsOptional() @IsString() status?: string;
}

export class CorrectionsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: CORRECTION_STATUSES }) @IsOptional() @IsIn(CORRECTION_STATUSES) status?: string;
}

export class CorrectionDto {
  @ApiProperty({ format: 'uuid' }) correction_id: string;
  @ApiProperty({ example: 'CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL' }) signature: string;
  @ApiProperty({ enum: ['MISSED_SCAM', 'FALSE_ALARM_HIGH', 'FALSE_ALARM_MEDIUM'] }) reason: string;
  @ApiProperty({ example: 10 }) delta: number;
  @ApiProperty({ example: 3 }) distinct_devices: number;
  @ApiProperty({ example: 0 }) current_adjustment: number;
  @ApiProperty({ example: 10 }) proposed_adjustment: number;
  @ApiProperty({ enum: CORRECTION_STATUSES }) status: string;
  @ApiPropertyOptional({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ format: 'date-time' }) created_at: string;
  @ApiPropertyOptional({ nullable: true, type: String }) decided_by: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' }) decided_at: string | null;
}

export class CorrectionPageDto {
  @ApiProperty({ type: CorrectionDto, isArray: true }) items: CorrectionDto[];
  @ApiProperty() total: number;
}

export class CandidatesQuery extends PageQuery {
  @ApiPropertyOptional({ enum: CANDIDATE_STATUSES }) @IsOptional() @IsIn(CANDIDATE_STATUSES) status?: string;
}

export class CandidateDto {
  @ApiProperty({ format: 'uuid' }) candidate_id: string;
  @ApiProperty({ enum: ['TACTIC_REPORTS', 'MISSED_SCAM'] }) source: string;
  @ApiProperty({ example: 'SMS · EMPLOYER · JOB · SEND_MONEY' }) summary: string;
  @ApiProperty({ example: 3 }) distinct_devices: number;
  @ApiProperty({ description: 'Up to 5 tactic reports (type TACTIC_REPORT) or outcomes (type OUTCOME)', isArray: true, type: Object }) examples: object[];
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true }) suggested_required_items: string[];
  @ApiProperty({ enum: CANDIDATE_STATUSES }) status: string;
  @ApiProperty({ format: 'date-time' }) created_at: string;
}

export class CandidatePageDto {
  @ApiProperty({ type: CandidateDto, isArray: true }) items: CandidateDto[];
  @ApiProperty() total: number;
}

export class TacticMessagesDto {
  @ApiProperty({ example: 'Scammers using this pattern ask you to send a fee after the call. Do not send money.' })
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  en: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) tw?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) ee?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) gaa?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) ha?: string;
}

export class TacticBodyDto {
  @ApiProperty({ example: 'Job fee after call' }) @IsString() @MinLength(1) @MaxLength(100) name: string;
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true, example: ['BAIT_SMISHING', 'CALLER_LINKED_BAIT'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(9)
  @IsIn(CHAIN_ITEMS, { each: true })
  required_items: string[];
  @ApiProperty({ enum: [20, 40], example: 40 }) @Type(() => Number) @IsIn([20, 40]) bonus: number;
  @ApiProperty({ type: TacticMessagesDto }) @IsObject() @ValidateNested() @Type(() => TacticMessagesDto) messages: TacticMessagesDto;
}

export class TacticPatchDto {
  @ApiPropertyOptional({ enum: TACTIC_STATUSES }) @IsOptional() @IsIn(TACTIC_STATUSES) status?: string;
  @ApiPropertyOptional({ enum: [20, 40] }) @IsOptional() @Type(() => Number) @IsIn([20, 40]) bonus?: number;
}

export class TacticDto {
  @ApiProperty({ format: 'uuid' }) tactic_id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true }) required_items: string[];
  @ApiProperty({ enum: [20, 40] }) bonus: number;
  @ApiProperty({ example: { en: '…' } }) messages: Record<string, string>;
  @ApiProperty({ enum: TACTIC_STATUSES }) status: string;
  @ApiProperty() times_fired: number;
  @ApiProperty() false_alarms: number;
  @ApiProperty({ format: 'date-time' }) created_at: string;
}

export class TacticPageDto {
  @ApiProperty({ type: TacticDto, isArray: true }) items: TacticDto[];
  @ApiProperty() total: number;
}

export class CreateAppealDto {
  @ApiProperty({ example: '+233207776665' }) @IsString() @MaxLength(32) number: string;
  @ApiProperty({ example: 'kwame@example.com', description: 'Phone or e-mail' }) @IsString() @MinLength(3) @MaxLength(120) contact: string;
  @ApiProperty({ example: 'This is my pharmacy line; I call customers about orders.' }) @IsString() @MinLength(1) @MaxLength(1000) message: string;
}

export class CreateAppealResultDto {
  @ApiProperty({ format: 'uuid' }) appeal_id: string;
}

export class AppealsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: APPEAL_STATUSES }) @IsOptional() @IsIn(APPEAL_STATUSES) status?: string;
}

export class AppealPageDto {
  @ApiProperty({ type: AppealDto, isArray: true }) items: AppealDto[];
  @ApiProperty() total: number;
}

export class PatchAppealDto {
  @ApiProperty({ enum: ['UPHELD', 'REJECTED'] }) @IsIn(['UPHELD', 'REJECTED']) status: 'UPHELD' | 'REJECTED';
  @ApiPropertyOptional({ example: 'Registered pharmacy line' }) @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class AuditItemDto {
  @ApiProperty({ format: 'date-time' }) at: string;
  @ApiPropertyOptional({ nullable: true, type: String }) user_email: string | null;
  @ApiProperty({ example: 'NUMBER_STATUS_CHANGED' }) action: string;
  @ApiPropertyOptional({ nullable: true, type: String, example: 'number:+233241234567' }) target: string | null;
  @ApiProperty({ example: { from: 'REPORTED', to: 'CONFIRMED', reason: '…' } }) details: Record<string, unknown>;
}

export class AuditPageDto {
  @ApiProperty({ type: AuditItemDto, isArray: true }) items: AuditItemDto[];
  @ApiProperty() total: number;
}

/* ================================================================== */
/* Demo                                                               */
/* ================================================================== */

export class SimulateReportsDto {
  @ApiProperty({ example: '+233241234567' }) @IsString() @MaxLength(32) number: string;
  @ApiProperty({ example: 3, minimum: 1, maximum: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(20) count: number;
}

export class SimulateReportsResultDto {
  @ApiProperty({ example: 3 }) created: number;
  @ApiProperty({ enum: NUMBER_STATUSES }) number_status: string;
  @ApiProperty({ example: 3 }) distinct_reporters: number;
}

export class SimulateOutcomesDto {
  @ApiProperty({ example: 'CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL' }) @IsString() @MaxLength(400) signature: string;
  @ApiProperty({ enum: CHAIN_ITEMS, isArray: true, example: ['CALLER_UNFAMILIAR', 'ACTION_AUTH_AFTER_CALL'] })
  @IsArray()
  @IsIn(CHAIN_ITEMS, { each: true })
  items: string[];
  @ApiProperty({ enum: MODIFIERS, isArray: true, example: [] }) @IsArray() @IsIn(MODIFIERS, { each: true }) modifiers: string[];
  @ApiProperty({ enum: LEVELS, example: 'LOW' }) @IsIn(LEVELS) level: string;
  @ApiProperty({ enum: OUTCOMES, example: 'MISSED_SCAM' }) @IsIn(OUTCOMES) outcome: string;
  @ApiProperty({ enum: LABEL_SOURCES, example: 'I_WAS_SCAMMED' }) @IsIn(LABEL_SOURCES) label_source: string;
  @ApiProperty({ example: 3, minimum: 1, maximum: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(20) count: number;
  @ApiPropertyOptional({ example: 20, description: 'Defaults by level: LOW 20, MEDIUM 60, HIGH 110' }) @IsOptional() @Type(() => Number) @IsInt() score?: number;
}

export class SimulateOutcomesResultDto {
  @ApiProperty({ example: 3 }) created: number;
  @ApiProperty({ example: true }) correction_created: boolean;
}
