import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { NumberRow, SequenceAdjustment, Setting, Tactic, VerifiedNumber, t } from './entities';
import { DEFAULT_SCORING_CONFIG } from './scoring-config';

/**
 * sync_version and scoring_config (settings table) and the sync snapshot (Part A5),
 * cached per version.
 */
@Injectable()
export class SettingsService {
  private versionCache: number | null = null;
  private snapshotCache: { version: number; body: Record<string, unknown> } | null = null;

  constructor(
    @InjectRepository(Setting) private readonly settings: Repository<Setting>,
    @InjectRepository(NumberRow) private readonly numbers: Repository<NumberRow>,
    @InjectRepository(VerifiedNumber) private readonly verified: Repository<VerifiedNumber>,
    @InjectRepository(Tactic) private readonly tactics: Repository<Tactic>,
    @InjectRepository(SequenceAdjustment) private readonly adjustments: Repository<SequenceAdjustment>,
  ) {}

  async version(): Promise<number> {
    if (this.versionCache !== null) return this.versionCache;
    const row = await this.settings.findOne({ where: { key: 'sync_version' } });
    this.versionCache = Number(row?.value ?? 1);
    return this.versionCache;
  }

  /** Increase sync_version by 1 (anything in the snapshot changed). */
  async bump(): Promise<number> {
    const res: any = await this.settings.query(
      `UPDATE ${t('settings')} SET "value" = to_jsonb(("value"#>>'{}')::int + 1) WHERE "key" = 'sync_version' RETURNING "value"`,
    );
    // Postgres UPDATE ... RETURNING comes back as [rows, affectedCount]
    const rows: { value: unknown }[] = Array.isArray(res?.[0]) ? res[0] : res;
    this.versionCache = null;
    this.versionCache = Number(rows?.[0]?.value ?? (await this.version()) + 1);
    this.snapshotCache = null;
    return this.versionCache;
  }

  async scoringConfig(): Promise<Record<string, unknown>> {
    const row = await this.settings.findOne({ where: { key: 'scoring_config' } });
    return (row?.value as Record<string, unknown>) ?? DEFAULT_SCORING_CONFIG;
  }

  invalidate() {
    this.versionCache = null;
    this.snapshotCache = null;
  }

  /** GET /v1/sync body for the current version. */
  async snapshot(): Promise<Record<string, unknown>> {
    const version = await this.version();
    if (this.snapshotCache?.version === version) return this.snapshotCache.body;

    const [config, listed, verified, tactics, adjustments] = await Promise.all([
      this.scoringConfig(),
      this.numbers.find({ where: { status: In(['CONFIRMED', 'REPORTED', 'UNDER_REVIEW']) }, select: { number_hash: true, status: true } }),
      this.verified.find({ select: { number_hash: true } }),
      this.tactics.find({ where: { status: 'ACTIVE' }, order: { created_at: 'ASC' } }),
      this.adjustments.find({ where: { adjustment: Not(0) }, order: { signature: 'ASC' } }),
    ]);

    const body = {
      version,
      changed: true,
      generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      scoring_config: config,
      lists: {
        confirmed: listed.filter((n) => n.status === 'CONFIRMED').map((n) => n.number_hash),
        reported: listed.filter((n) => n.status !== 'CONFIRMED').map((n) => n.number_hash),
        verified: verified.map((v) => v.number_hash),
      },
      tactics: tactics.map((t) => ({ tactic_id: t.tactic_id, name: t.name, required_items: t.required_items, bonus: t.bonus, messages: t.messages })),
      sequence_adjustments: adjustments.map((a) => ({ signature: a.signature, adjustment: a.adjustment })),
    };
    this.snapshotCache = { version, body };
    return body;
  }
}
