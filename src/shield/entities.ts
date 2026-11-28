import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';

/*
 * Tables used only by the network plug-in (hackathon sandbox: MTN, Telecel, AT).
 * Customer numbers are stored as HMAC pseudonyms.
 */

export type ShieldAction = 'allow' | 'warn' | 'delay' | 'reject';
export type DecisionOutcome = 'cancelled_after_warning' | 'continued_after_warning' | 'complaint' | 'false_alarm' | 'confirmed_scam';

@Entity('plugin_decisions')
@Index(['subjectHash', 'createdAt'])
@Index(['createdAt'])
export class Decision {
  @PrimaryGeneratedColumn('uuid') id: string;
  /** plug-in point, e.g. payment.authorize */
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

/** Durable relationship facts between two customers. */
@Entity('plugin_pair_history')
@Unique(['aHash', 'bHash'])
export class PairHistory {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() aHash: string;
  @Column() bHash: string;
  @Column({ default: 0 }) payments: number;
  @Column({ default: 0 }) calls: number;
  @Column({ default: false }) trusted: boolean;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('plugin_subscribers')
export class Subscriber {
  @PrimaryColumn() msisdnHash: string;
  @Column({ type: 'double precision', nullable: true }) lastKnownBalance: number | null;
  @Column({ type: 'timestamptz', nullable: true }) balanceAt: Date | null;
  @Column({ type: 'boolean', nullable: true }) blockOptIn: boolean | null;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export const SHIELD_ENTITIES = [Decision, PairHistory, Subscriber];
