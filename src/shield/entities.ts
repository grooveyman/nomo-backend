import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

/* ------------------------------------------------------------------ */
/* Live context: what is happening around a customer right now.        */
/* Customer numbers are stored only as HMAC pseudonyms (see phone.ts). */
/* ------------------------------------------------------------------ */

@Entity('call_sessions')
@Index(['calleeHash', 'startedAt'])
@Index(['callerHash', 'calleeHash'])
export class CallSession {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() callerHash: string;
  @Column() calleeHash: string;
  @Column({ type: 'varchar', nullable: true }) network: string | null;
  @Column({ type: 'varchar', nullable: true }) callRef: string | null;
  @Column({ type: 'timestamptz' }) startedAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) endedAt: Date | null;
}

@Entity('sms_events')
@Index(['recipientHash', 'createdAt'])
export class SmsEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() recipientHash: string;
  @Column({ type: 'varchar', nullable: true }) senderHash: string | null;
  @Column({ default: false }) senderOfficial: boolean;
  @Column({ default: false }) isCreditClaim: boolean;
  @Column({ type: 'double precision', nullable: true }) claimedAmount: number | null;
  @Column({ type: 'double precision', nullable: true }) claimedBalance: number | null;
  @Column({ default: false }) matchedRealCredit: boolean;
  @Column({ type: 'jsonb', default: [] }) scamAsks: string[];
  @Column({ default: false }) suspicious: boolean;
  @Column({ default: 0 }) score: number;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/** Money that really arrived (payment.receive / payment.completed). */
@Entity('observed_credits')
@Index(['payeeHash', 'createdAt'])
export class ObservedCredit {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() payeeHash: string;
  @Column({ type: 'varchar', nullable: true }) payerHash: string | null;
  @Column({ type: 'double precision', nullable: true }) amount: number | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/** Relationship history between two customers (calls, payments, trust). */
@Entity('pair_history')
@Unique(['aHash', 'bHash'])
export class PairHistory {
  @PrimaryGeneratedColumn('uuid') id: string;
  /** customer whose perspective this is (payer / callee) */
  @Column() aHash: string;
  /** counterparty (payee / caller) */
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

/* ------------------------------------------------------------------ */
/* Decisions: every answer we give a network, with reasons + outcome.  */
/* ------------------------------------------------------------------ */

export type ShieldAction = 'allow' | 'warn' | 'delay' | 'reject';
export type DecisionOutcome =
  | 'cancelled_after_warning'
  | 'continued_after_warning'
  | 'complaint'
  | 'false_alarm'
  | 'confirmed_scam';

@Entity('decisions')
@Index(['subjectHash', 'createdAt'])
@Index(['refId'])
export class Decision {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() hook: string;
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

/* ------------------------------------------------------------------ */
/* Intelligence: consented reports -> patterns -> watchlist -> feed.   */
/* ------------------------------------------------------------------ */

@Entity('reports')
export class Report {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() scamType: string;
  @Column({ type: 'varchar', nullable: true }) channel: string | null;
  /** the scammer's number/wallet, not the reporter's */
  @Column({ type: 'varchar', nullable: true }) scammerNumber: string | null;
  @Column({ type: 'varchar', nullable: true }) scammerWallet: string | null;
  /** message text with phone numbers and names scrubbed */
  @Column({ type: 'text', nullable: true }) message: string | null;
  @Column({ type: 'varchar', nullable: true }) reporterHash: string | null;
  @Column({ default: 'user' }) source: string;
  @Column() signature: string;
  @Column({ type: 'varchar', nullable: true }) decisionId: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

export type PatternStatus = 'candidate' | 'approved' | 'rejected';

@Entity('scam_patterns')
export class ScamPattern {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ unique: true }) signature: string;
  @Column() scamType: string;
  @Column({ type: 'varchar', nullable: true }) channel: string | null;
  /** known scam-ask features (send_back, share_code, ...) */
  @Column({ type: 'jsonb', default: [] }) features: string[];
  /** distinctive words seen across reports, with counts */
  @Column({ type: 'jsonb', default: {} }) terms: Record<string, number>;
  @Column({ type: 'jsonb', default: [] }) examples: string[];
  @Column({ default: 'candidate' }) status: PatternStatus;
  @Column({ default: 0 }) reportCount: number;
  @Column({ type: 'timestamptz', nullable: true }) reviewedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export type WatchLevel = 'flagged' | 'blocked' | 'cleared';

@Entity('watchlist')
@Unique(['kind', 'value'])
export class WatchEntry {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() kind: 'number' | 'wallet';
  @Column() value: string;
  @Column({ default: 'flagged' }) level: WatchLevel;
  @Column({ type: 'jsonb', default: [] }) reporterHashes: string[];
  @Column({ default: 0 }) reportCount: number;
  @Column({ default: 'reports' }) source: string;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export const SHIELD_ENTITIES = [
  CallSession,
  SmsEvent,
  ObservedCredit,
  PairHistory,
  Subscriber,
  Decision,
  Report,
  ScamPattern,
  WatchEntry,
];
