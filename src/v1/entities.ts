import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

/** Postgres schema for all v1 tables. */
export const DB_SCHEMA = process.env.DB_SCHEMA ?? 'mfs';
/** Schema-qualified table name for raw SQL, e.g. t('reports') -> "mfs"."reports". */
export const t = (table: string) => `"${DB_SCHEMA}"."${table}"`;

/*
 * Tables from the Demo Build Specification, Part C2. Property names are the
 * column names (snake_case). Lives in the Postgres schema set by DB_SCHEMA
 * (default "mfs"). Additions beyond C2 are marked "(added)".
 */

const ts = { type: 'timestamptz' as const };
const tsNull = { type: 'timestamptz' as const, nullable: true };

@Entity('devices')
export class Device {
  @PrimaryColumn('uuid') device_id: string;
  /** SHA-256 hex of the device token; the token itself is never stored */
  @Index({ unique: true }) @Column() token_hash: string;
  @Column({ type: 'varchar', nullable: true }) app_version: string | null;
  @Column({ type: 'varchar', nullable: true }) language: string | null;
  @Column({ type: 'varchar', nullable: true }) provider: string | null;
  @Column({ default: false }) is_fake: boolean;
  @Column(ts) created_at: Date;
}

@Entity('numbers')
@Index(['status'])
export class NumberRow {
  /** E.164, e.g. +233241234567 */
  @PrimaryColumn() number: string;
  @Index({ unique: true }) @Column() number_hash: string;
  @Column() status: string;
  /** status before an appeal moved it to UNDER_REVIEW */
  @Column({ type: 'varchar', nullable: true }) previous_status: string | null;
  @Column(ts) created_at: Date;
  @Column(ts) updated_at: Date;
}

@Entity('number_history')
@Index(['number', 'at'])
export class NumberHistory {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() number: string;
  @Column({ type: 'varchar', nullable: true }) from_status: string | null;
  @Column() to_status: string;
  /** reviewer e-mail or SYSTEM */
  @Column() by: string;
  @Column({ type: 'text' }) reason: string;
  @Column(ts) at: Date;
}

@Entity('reports')
@Index(['number', 'occurred_at'])
@Index(['device_id'])
export class ReportRow {
  @PrimaryGeneratedColumn('uuid') report_id: string;
  @Index({ unique: true }) @Column() client_report_id: string;
  @Column('uuid') device_id: string;
  @Column() number: string;
  @Column() source: string;
  @Column() reason: string;
  @Column({ type: 'varchar', nullable: true }) incident_id: string | null;
  @Column({ type: 'varchar', nullable: true }) signature: string | null;
  @Column({ type: 'int', nullable: true }) score: number | null;
  @Column({ type: 'varchar', nullable: true }) level: string | null;
  /** (added) free text when reason is OTHER, typed by the user (no personal data) */
  @Column({ type: 'varchar', length: 200, nullable: true }) note: string | null;
  @Column(ts) occurred_at: Date;
  @Column(ts) received_at: Date;
  /** (added) the response first returned, replayed for duplicate client ids */
  @Column({ type: 'jsonb', nullable: true }) result: any;
}

@Entity('unblocks')
@Index(['number', 'occurred_at'])
export class UnblockRow {
  @PrimaryGeneratedColumn('uuid') unblock_id: string;
  @Index({ unique: true }) @Column() client_unblock_id: string;
  @Column('uuid') device_id: string;
  @Column() number: string;
  @Column({ type: 'varchar', nullable: true }) incident_id: string | null;
  @Column({ type: 'varchar', nullable: true }) signature: string | null;
  @Column(ts) occurred_at: Date;
  @Column(ts) received_at: Date;
  /** (added) */
  @Column({ type: 'jsonb', nullable: true }) result: any;
}

@Entity('responses')
@Index(['signature'])
@Index(['tactic_id'])
@Index(['received_at'])
export class ResponseRow {
  @PrimaryGeneratedColumn('uuid') response_id: string;
  @Index({ unique: true }) @Column() client_response_id: string;
  @Column('uuid') device_id: string;
  @Column() incident_id: string;
  @Column() signature: string;
  @Column({ type: 'jsonb', default: [] }) items: string[];
  @Column({ type: 'jsonb', default: [] }) modifiers: string[];
  @Column('int') score: number;
  @Column() level: string;
  @Column() action: string;
  @Column({ type: 'varchar', nullable: true }) tactic_id: string | null;
  @Column(ts) occurred_at: Date;
  @Column(ts) received_at: Date;
}

@Entity('outcomes')
@Index(['signature'])
@Index(['incident_id'])
export class OutcomeRow {
  @PrimaryGeneratedColumn('uuid') outcome_id: string;
  @Index({ unique: true }) @Column() client_outcome_id: string;
  @Column('uuid') device_id: string;
  @Column({ type: 'varchar', nullable: true }) incident_id: string | null;
  @Column() signature: string;
  @Column({ type: 'jsonb', default: [] }) items: string[];
  @Column({ type: 'jsonb', default: [] }) modifiers: string[];
  @Column('int') score: number;
  @Column() level: string;
  @Column() outcome: string;
  @Column() label_source: string;
  @Column({ type: 'varchar', nullable: true }) number: string | null;
  @Column(ts) occurred_at: Date;
  @Column(ts) received_at: Date;
  /** (added) */
  @Column({ type: 'jsonb', nullable: true }) result: any;
}

@Entity('correction_votes')
@Index(['signature', 'reason', 'used'])
export class CorrectionVote {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() signature: string;
  @Column() reason: string;
  @Column('int') delta: number;
  @Column('uuid') device_id: string;
  @Column('uuid') outcome_id: string;
  @Column({ default: false }) used: boolean;
  @Column(ts) created_at: Date;
}

@Entity('corrections')
@Index(['status'])
export class Correction {
  @PrimaryGeneratedColumn('uuid') correction_id: string;
  @Column() signature: string;
  @Column() reason: string;
  @Column('int') delta: number;
  @Column('int') distinct_devices: number;
  @Column('int') current_adjustment: number;
  @Column('int') proposed_adjustment: number;
  @Column({ default: 'PENDING' }) status: string;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @Column({ type: 'varchar', nullable: true }) decided_by: string | null;
  @Column(tsNull) decided_at: Date | null;
  @Column(ts) created_at: Date;
}

@Entity('sequence_adjustments')
export class SequenceAdjustment {
  @PrimaryColumn() signature: string;
  @Column('int') adjustment: number;
  @Column(ts) updated_at: Date;
}

@Entity('alerts')
@Index(['received_at'])
@Index(['provider', 'received_at'])
export class AlertRow {
  @PrimaryGeneratedColumn('uuid') alert_id: string;
  @Index({ unique: true }) @Column() client_alert_id: string;
  @Column('uuid') device_id: string;
  @Column({ type: 'varchar', nullable: true }) incident_id: string | null;
  @Column() provider: string;
  @Column({ type: 'varchar', nullable: true }) user_wallet_number: string | null;
  @Column({ type: 'varchar', nullable: true }) scam_number: string | null;
  @Column() signature: string;
  @Column({ type: 'jsonb', default: [] }) items: string[];
  @Column('int') score: number;
  @Column() level: string;
  @Column() involved_auth: boolean;
  @Column() call_in_progress: boolean;
  @Column(ts) occurred_at: Date;
  @Column(ts) received_at: Date;
}

@Entity('tactic_reports')
@Index(['group_key', 'received_at'])
export class TacticReportRow {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() client_tactic_report_id: string;
  @Column('uuid') device_id: string;
  @Column() start_channel: string;
  @Column() posed_as: string;
  @Column() claim: string;
  @Column({ type: 'jsonb', default: [] }) asked_to: string[];
  @Column() happened_to: string;
  @Column() result: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) description: string | null;
  @Column({ type: 'varchar', length: 500, nullable: true }) message_wording: string | null;
  @Column() group_key: string;
  @Column(ts) occurred_at: Date;
  @Column(ts) received_at: Date;
}

@Entity('tactic_candidates')
@Index(['status'])
@Index(['group_key', 'status'])
export class TacticCandidate {
  @PrimaryGeneratedColumn('uuid') candidate_id: string;
  @Column() source: string;
  /** tactic-report group key, or the signature for MISSED_SCAM candidates */
  @Column() group_key: string;
  @Column() summary: string;
  @Column('int') distinct_devices: number;
  @Column({ type: 'jsonb', default: [] }) suggested_required_items: string[];
  @Column({ default: 'OPEN' }) status: string;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @Column({ type: 'varchar', nullable: true }) decided_by: string | null;
  @Column(tsNull) decided_at: Date | null;
  @Column(ts) created_at: Date;
}

@Entity('tactics')
@Index(['status'])
export class Tactic {
  @PrimaryGeneratedColumn('uuid') tactic_id: string;
  @Column() name: string;
  @Column({ type: 'jsonb' }) required_items: string[];
  @Column('int') bonus: number;
  @Column({ type: 'jsonb' }) messages: Record<string, string>;
  @Column({ default: 'ACTIVE' }) status: string;
  @Column({ type: 'varchar', nullable: true }) created_by: string | null;
  @Column(ts) created_at: Date;
  @Column(ts) updated_at: Date;
}

@Entity('verified_numbers')
export class VerifiedNumber {
  @PrimaryColumn() number: string;
  @Column() number_hash: string;
  @Column() label: string;
}

@Entity('appeals')
@Index(['status'])
@Index(['number'])
export class Appeal {
  @PrimaryGeneratedColumn('uuid') appeal_id: string;
  @Column() number: string;
  @Column() contact: string;
  @Column({ type: 'text' }) message: string;
  @Column({ default: 'OPEN' }) status: string;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @Column({ type: 'varchar', nullable: true }) decided_by: string | null;
  @Column(tsNull) decided_at: Date | null;
  @Column(ts) created_at: Date;
}

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid') user_id: string;
  @Column() name: string;
  @Index({ unique: true }) @Column() email: string;
  @Column() password_hash: string;
  @Column() role: string;
  @Column({ type: 'varchar', nullable: true }) provider: string | null;
}

@Entity('audit_log')
@Index(['at'])
export class AuditLog {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column(ts) at: Date;
  @Column({ type: 'varchar', nullable: true }) user_email: string | null;
  @Column() action: string;
  @Column({ type: 'varchar', nullable: true }) target: string | null;
  @Column({ type: 'jsonb', default: {} }) details: any;
}

@Entity('settings')
export class Setting {
  @PrimaryColumn() key: string;
  @Column({ type: 'jsonb' }) value: unknown;
}

export const V1_ENTITIES = [
  Device,
  NumberRow,
  NumberHistory,
  ReportRow,
  UnblockRow,
  ResponseRow,
  OutcomeRow,
  CorrectionVote,
  Correction,
  SequenceAdjustment,
  AlertRow,
  TacticReportRow,
  TacticCandidate,
  Tactic,
  VerifiedNumber,
  Appeal,
  User,
  AuditLog,
  Setting,
];
