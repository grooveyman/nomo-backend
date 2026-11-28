import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

/* ================================================================== */
/* Shared fraud list: numbers, the reports behind them, and disputes.  */
/* ================================================================== */

/**
 * reported      1-2 reports from different phones (adds risk, never auto-blocks)
 * confirmed     3+ phones within 30 days, not disputed (blocked on every phone)
 * under_review  disputed by unblocks, an appeal or a reviewer (treated like reported)
 * cleared       a reviewer decided it is not a scam number, or all reports expired
 */
export type NumberStatus = 'reported' | 'confirmed' | 'under_review' | 'cleared';
export const NUMBER_STATUSES: NumberStatus[] = ['reported', 'confirmed', 'under_review', 'cleared'];

export type NumberKind = 'number' | 'wallet';

@Entity('fraud_numbers')
@Unique(['kind', 'value'])
@Index(['status', 'lastReportedAt'])
export class FraudNumber {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ default: 'number' }) kind: NumberKind;
  /** normalised MSISDN (233XXXXXXXXX) or wallet id; visible only to signed-in dashboard users */
  @Column() value: string;
  /** sha256(LIST_HASH_SALT + ":" + value): what phones receive */
  @Index() @Column() listHash: string;
  @Column({ default: 'reported' }) status: NumberStatus;
  /** distinct phones that reported it within the confirmation window (30 days) */
  @Column({ default: 0 }) reporters30d: number;
  /** distinct phones that reported it within the expiry window (90 days) */
  @Column({ default: 0 }) reporters90d: number;
  /** all reports ever received (including duplicates and expired) */
  @Column({ default: 0 }) totalReports: number;
  /** distinct phones that tapped "I know this person" */
  @Column({ default: 0 }) unblockCount: number;
  /** reason -> count, e.g. { fake_alert: 3, asked_code: 1 } */
  @Column({ type: 'jsonb', default: {} }) reasons: Record<string, number>;
  /** signal -> count, e.g. { sms: 3, call: 3, code: 1, prompt: 0 } */
  @Column({ type: 'jsonb', default: {} }) signals: Record<string, number>;
  /** a reviewer's confirmed/under_review decision is kept until a reviewer changes it */
  @Column({ default: false }) reviewLocked: boolean;
  /** reports and unblocks before this moment are ignored (set when cleared) */
  @Column({ type: 'timestamptz', nullable: true }) countSince: Date | null;
  @Column({ type: 'text', nullable: true }) statusReason: string | null;
  @Column({ type: 'timestamptz', nullable: true }) firstReportedAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) lastReportedAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) confirmedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export type ReportSource = 'detection' | 'manual' | 'auto_24h' | 'provider' | 'sandbox';
export const REPORT_REASONS = ['fake_alert', 'asked_code', 'fake_prize_loan', 'posed_staff', 'other'] as const;
export const REPORT_SIGNALS = ['sms', 'call', 'code', 'prompt'] as const;

@Entity('reports')
@Index(['numberId', 'createdAt'])
@Index(['deviceHash', 'createdAt'])
export class Report {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() numberId: string;
  @ManyToOne(() => FraudNumber, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'numberId' })
  number?: FraudNumber;
  /** one-way hash of the phone's anonymous app ID (or of the complainant for provider reports) */
  @Column() deviceHash: string;
  @Column() reason: string;
  @Column({ default: 'manual' }) source: ReportSource;
  @Column({ type: 'jsonb', default: [] }) signals: string[];
  /** sandbox scam type, e.g. reversal_scam (provider/sandbox reports only) */
  @Column({ type: 'varchar', nullable: true }) scamType: string | null;
  /** scrubbed free text, only ever from providers/analysts, never from phones */
  @Column({ type: 'text', nullable: true }) note: string | null;
  /** when it happened on the phone (may be earlier than createdAt for offline reports) */
  @Column({ type: 'timestamptz' }) reportedAt: Date;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('unblocks')
@Unique(['numberId', 'deviceHash'])
export class Unblock {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() numberId: string;
  @ManyToOne(() => FraudNumber, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'numberId' })
  number?: FraudNumber;
  @Column() deviceHash: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

export type AppealStatus = 'open' | 'upheld' | 'rejected';

@Entity('appeals')
@Index(['status', 'createdAt'])
export class Appeal {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() numberId: string;
  @ManyToOne(() => FraudNumber, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'numberId' })
  number?: FraudNumber;
  /** how to reach the person who appealed (phone or e-mail) */
  @Column() contact: string;
  @Column({ type: 'text' }) explanation: string;
  @Column({ default: 'open' }) status: AppealStatus;
  @Column({ type: 'text', nullable: true }) decisionReason: string | null;
  @Column({ type: 'varchar', nullable: true }) decidedById: string | null;
  @Column({ type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('status_changes')
@Index(['numberId', 'createdAt'])
export class StatusChange {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() numberId: string;
  @ManyToOne(() => FraudNumber, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'numberId' })
  number?: FraudNumber;
  @Column({ type: 'varchar', nullable: true }) fromStatus: NumberStatus | null;
  @Column() toStatus: NumberStatus;
  @Column({ type: 'text' }) reason: string;
  /** null when the system changed it automatically */
  @Column({ type: 'varchar', nullable: true }) actorId: string | null;
  @Column({ default: 'system' }) actorName: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/** Aggregate app telemetry: warnings shown, calls ended, calls rejected. No personal data. */
export type DeviceEventType =
  | 'warning_shown'
  | 'call_ended'
  | 'call_rejected'
  | 'number_blocked'
  | 'number_unblocked'
  | 'tactic_fired'
  | 'tactic_false_alarm';
export const DEVICE_EVENT_TYPES: DeviceEventType[] = [
  'warning_shown',
  'call_ended',
  'call_rejected',
  'number_blocked',
  'number_unblocked',
  'tactic_fired',
  'tactic_false_alarm',
];

@Entity('device_events')
@Index(['type', 'occurredAt'])
export class DeviceEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() deviceHash: string;
  @Column() type: DeviceEventType;
  /** for tactic_fired / tactic_false_alarm */
  @Column({ type: 'varchar', nullable: true }) tacticId: string | null;
  @Column({ type: 'timestamptz' }) occurredAt: Date;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ================================================================== */
/* Learned scam tactics (spec section 6).                              */
/* ================================================================== */

/** One step of a tactic as the phone records it: a type, a few labels, and the gap since the previous step. */
export interface TacticStep {
  type: string;
  labels?: Record<string, string | number | boolean>;
  gapSeconds?: number;
}

/** A step in an approved tactic, as phones receive it. */
export interface TacticRuleStep {
  type: string;
  labels: Record<string, string | number | boolean>;
  /** the step only counts if it happens within this many seconds of the previous one */
  maxGapSeconds: number | null;
  points: number;
}

export type TacticStatus = 'collecting' | 'candidate' | 'approved' | 'rejected' | 'disabled';
export const TACTIC_STATUSES: TacticStatus[] = ['collecting', 'candidate', 'approved', 'rejected', 'disabled'];

/** A group of similar reported sequences; once approved it is a scoring rule on every phone. */
@Entity('tactics')
@Index(['status', 'updatedAt'])
export class Tactic {
  @PrimaryGeneratedColumn('uuid') id: string;
  /** step types + key labels + timing buckets, in order */
  @Column({ unique: true }) signature: string;
  @Column({ default: 'collecting' }) status: TacticStatus;
  /** reviewer-given name, e.g. "Job fee after call" */
  @Column({ type: 'varchar', nullable: true }) name: string | null;
  /** warning shown on phones, per language: { en: "...", tw: "..." } */
  @Column({ type: 'jsonb', default: {} }) messages: Record<string, string>;
  /** the scoring rule phones run (suggested by the backend, adjusted by the reviewer) */
  @Column({ type: 'jsonb', default: [] }) steps: TacticRuleStep[];
  @Column({ default: 0 }) reportCount: number;
  /** distinct phones within 30 days */
  @Column({ default: 0 }) phones30d: number;
  @Column({ default: 0 }) successfulCount: number;
  @Column({ default: 0 }) firedCount: number;
  @Column({ default: 0 }) falseAlarmCount: number;
  @Column({ type: 'text', nullable: true }) reviewNote: string | null;
  @Column({ type: 'varchar', nullable: true }) reviewedById: string | null;
  @Column({ type: 'timestamptz', nullable: true }) reviewedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export type TacticReportKind = 'stopped' | 'successful' | 'manual';

/** One sequence sent by a phone: a stopped scam, an "I was scammed" report, or a hand-written "Report a scam tactic". */
@Entity('tactic_reports')
@Index(['tacticId', 'createdAt'])
export class TacticReport {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() tacticId: string;
  @ManyToOne(() => Tactic, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tacticId' })
  tactic?: Tactic;
  @Column() deviceHash: string;
  @Column() kind: TacticReportKind;
  @Column({ type: 'jsonb' }) steps: TacticStep[];
  /** hand-written reports: how it started, who they claimed to be, offer, ask, outcome, happenedTo */
  @Column({ type: 'jsonb', default: {} }) context: Record<string, string>;
  /** lost_money | nearly_lost | noticed_in_time */
  @Column({ type: 'varchar', nullable: true }) outcome: string | null;
  /** user's own words, scrubbed */
  @Column({ type: 'text', nullable: true }) description: string | null;
  /** scam message wording the user chose to share, scrubbed of numbers, codes, amounts and names */
  @Column({ type: 'text', nullable: true }) messageWording: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ================================================================== */
/* Oversight dashboard: users and audit log.                           */
/* ================================================================== */

export type UserRole = 'admin' | 'reviewer' | 'partner';
export const USER_ROLES: UserRole[] = ['admin', 'reviewer', 'partner'];

@Entity('dashboard_users')
export class DashboardUser {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ unique: true }) email: string;
  @Column() name: string;
  @Column() role: UserRole;
  /** for partners: e.g. "MTN", "CSA" */
  @Column({ type: 'varchar', nullable: true }) organisation: string | null;
  @Column({ select: false }) passwordHash: string;
  @Column({ default: true }) active: boolean;
  @Column({ type: 'timestamptz', nullable: true }) lastLoginAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('audit_log')
@Index(['createdAt'])
export class AuditLog {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'varchar', nullable: true }) actorId: string | null;
  @Column({ type: 'varchar', nullable: true }) actorEmail: string | null;
  /** login | status_change | appeal_decision | export | user_create | user_update | user_delete | pattern_review */
  @Column() action: string;
  @Column({ type: 'varchar', nullable: true }) targetType: string | null;
  @Column({ type: 'varchar', nullable: true }) targetId: string | null;
  @Column({ type: 'jsonb', default: {} }) details: Record<string, unknown>;
  @Column({ type: 'varchar', nullable: true }) ip: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ================================================================== */
/* Network plug-in (sandbox): decisions, relationships, patterns.      */
/* ================================================================== */

export type ShieldAction = 'allow' | 'warn' | 'delay' | 'reject';
export type DecisionOutcome =
  | 'cancelled_after_warning'
  | 'continued_after_warning'
  | 'complaint'
  | 'false_alarm'
  | 'confirmed_scam';

@Entity('decisions')
@Index(['subjectHash', 'createdAt'])
@Index(['createdAt'])
export class Decision {
  @PrimaryGeneratedColumn('uuid') id: string;
  /** plug-in point, e.g. payment.authorize */
  @Column() hook: string;
  /** mtn | telecel | at */
  @Column({ type: 'varchar', nullable: true }) network: string | null;
  @Column({ type: 'varchar', nullable: true }) subjectHash: string | null;
  @Column({ type: 'varchar', nullable: true }) counterpartyHash: string | null;
  @Column({ type: 'varchar', nullable: true }) refId: string | null;
  @Column() action: string;
  @Column({ default: 0 }) score: number;
  @Column({ type: 'jsonb', default: [] }) reasons: string[];
  @Column({ type: 'double precision', nullable: true }) amount: number | null;
  @Column({ type: 'varchar', nullable: true }) outcome: DecisionOutcome | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/** Durable relationship facts between two customers (pseudonymous). */
@Entity('pair_history')
@Unique(['aHash', 'bHash'])
export class PairHistory {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() aHash: string;
  @Column() bHash: string;
  @Column({ default: 0 }) payments: number;
  @Column({ default: 0 }) calls: number;
  /** set when the customer told us a warning about this person was wrong */
  @Column({ default: false }) trusted: boolean;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('subscribers')
export class Subscriber {
  @PrimaryColumn() msisdnHash: string;
  @Column({ type: 'double precision', nullable: true }) lastKnownBalance: number | null;
  @Column({ type: 'timestamptz', nullable: true }) balanceAt: Date | null;
  /** opt-in to have confirmed scam numbers rejected before they ring */
  @Column({ type: 'boolean', nullable: true }) blockOptIn: boolean | null;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export type PatternStatus = 'candidate' | 'approved' | 'rejected';

/** Scam scripts learned from provider/analyst reports that include text. */
@Entity('scam_patterns')
export class ScamPattern {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ unique: true }) signature: string;
  @Column() scamType: string;
  @Column({ type: 'varchar', nullable: true }) channel: string | null;
  @Column({ type: 'jsonb', default: [] }) features: string[];
  @Column({ type: 'jsonb', default: {} }) terms: Record<string, number>;
  @Column({ type: 'jsonb', default: [] }) examples: string[];
  @Column({ default: 'candidate' }) status: PatternStatus;
  @Column({ default: 0 }) reportCount: number;
  @Column({ type: 'timestamptz', nullable: true }) reviewedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export const SHIELD_ENTITIES = [
  FraudNumber,
  Report,
  Unblock,
  Appeal,
  StatusChange,
  DeviceEvent,
  Tactic,
  TacticReport,
  DashboardUser,
  AuditLog,
  Decision,
  PairHistory,
  Subscriber,
  ScamPattern,
];
