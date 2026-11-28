import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { numberHash } from '../common/phone';
import { DeviceService, UserAuthService } from './auth';
import {
  Appeal,
  NumberHistory,
  NumberRow,
  ReportRow,
  ResponseRow,
  Setting,
  TacticCandidate,
  TacticReportRow,
  User,
  V1_ENTITIES,
  VerifiedNumber,
  t,
} from './entities';
import { NumbersService } from './numbers.service';
import { DEFAULT_SCORING_CONFIG } from './scoring-config';
import { SettingsService } from './settings.service';

/** Deterministic RNG (mulberry32) so the chart history is the same after every reset. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const HISTORY_SIGNATURES = [
  { signature: 'BAIT_FAKE_ALERT>CALLER_UNFAMILIAR>CALLER_LINKED_BAIT', items: ['BAIT_FAKE_ALERT', 'CALLER_UNFAMILIAR', 'CALLER_LINKED_BAIT'], score: 60, level: 'MEDIUM', action: 'VOICE_WARNING' },
  { signature: 'CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL', items: ['CALLER_UNFAMILIAR', 'ACTION_AUTH_DURING_CALL'], score: 110, level: 'HIGH', action: 'CALL_ENDED' },
  {
    signature: 'BAIT_FAKE_ALERT>CALLER_UNFAMILIAR>CALLER_LINKED_BAIT>ACTION_AUTH_DURING_CALL',
    items: ['BAIT_FAKE_ALERT', 'CALLER_UNFAMILIAR', 'CALLER_LINKED_BAIT', 'ACTION_AUTH_DURING_CALL'],
    score: 160,
    level: 'HIGH',
    action: 'CALL_ENDED',
  },
  { signature: 'BAIT_SMISHING>CALLER_UNFAMILIAR>CALLER_LINKED_BAIT', items: ['BAIT_SMISHING', 'CALLER_UNFAMILIAR', 'CALLER_LINKED_BAIT'], score: 50, level: 'MEDIUM', action: 'VOICE_WARNING' },
];

/**
 * Seed data from Part C4. Runs on first start (empty settings) and on POST /v1/demo/reset.
 */
@Injectable()
export class SeedService implements OnApplicationBootstrap {
  private readonly log = new Logger('Seed');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly devices: DeviceService,
    private readonly settings: SettingsService,
    private readonly numbers: NumbersService,
  ) {}

  async onApplicationBootstrap() {
    try {
      const has = await this.ds.getRepository(Setting).findOne({ where: { key: 'sync_version' } });
      if (!has) {
        await this.seed();
        this.log.log('Seed data loaded (first start)');
      }
      await this.ensurePartners();
      await this.ensureEnvAdmin();
    } catch (e) {
      this.log.error(`Seeding failed: ${(e as Error).stack}`);
    }
  }

  /** POST /v1/demo/reset: truncate every v1 table and run the seed again. */
  async reset() {
    const tables = V1_ENTITIES.map((e) => this.ds.getMetadata(e).tableName);
    await this.ds.query(`TRUNCATE ${tables.map((x) => t(x)).join(', ')} RESTART IDENTITY CASCADE`);
    this.devices.clearCache();
    this.settings.invalidate();
    await this.seed();
    await this.ensureEnvAdmin();
    await this.numbers.refreshCache();
  }

  /** One demo login per telco: each sees only its own network's numbers, alerts and reports. */
  private async ensurePartners() {
    const users = this.ds.getRepository(User);
    const partners = [
      { name: 'MTN Partner', email: 'mtn@demo.momoshield', provider: 'MTN' },
      { name: 'Telecel Partner', email: 'telecel@demo.momoshield', provider: 'TELECEL' },
      { name: 'AT Partner', email: 'at@demo.momoshield', provider: 'AIRTELTIGO' },
    ];
    for (const u of partners) {
      if (await users.findOne({ where: { email: u.email } })) continue;
      await users.insert({ ...u, password_hash: UserAuthService.hash('Partner123!'), role: 'PARTNER' });
    }
  }

  /** Optional private admin from ADMIN_EMAIL / ADMIN_PASSWORD, in addition to the seed users. */
  private async ensureEnvAdmin() {
    const email = process.env.ADMIN_EMAIL?.toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password) return;
    const users = this.ds.getRepository(User);
    if (await users.findOne({ where: { email } })) return;
    await users.insert({ name: 'Administrator', email, password_hash: UserAuthService.hash(password), role: 'ADMIN', provider: null });
  }

  private async fakeDevice(provider = 'MTN') {
    const { device_id } = await this.devices.register('seed', 'en', provider, true);
    return device_id;
  }

  private async seed() {
    const now = Date.now();
    const users = this.ds.getRepository(User);
    await users.insert([
      { name: 'Demo Admin', email: 'admin@demo.momoshield', password_hash: UserAuthService.hash('Admin123!'), role: 'ADMIN', provider: null },
      { name: 'Ama Reviewer', email: 'reviewer@demo.momoshield', password_hash: UserAuthService.hash('Review123!'), role: 'REVIEWER', provider: null },
    ]);
    await this.ensurePartners();

    const settings = this.ds.getRepository(Setting);
    await settings.save([
      { key: 'sync_version', value: 1 },
      { key: 'scoring_config', value: DEFAULT_SCORING_CONFIG },
    ]);

    await this.ds.getRepository(VerifiedNumber).insert({ number: '+233300000100', number_hash: numberHash('+233300000100'), label: 'Demo customer care' });

    // Numbers with their reports, written directly so the seed does not bump sync_version.
    const numbers = this.ds.getRepository(NumberRow);
    const history = this.ds.getRepository(NumberHistory);
    const reports = this.ds.getRepository(ReportRow);
    const addNumber = async (number: string, status: string, previous: string | null, reporters: string[], reason: string) => {
      const at = new Date(now - 2 * 86_400_000);
      await numbers.insert({ number, number_hash: numberHash(number), status, previous_status: previous, created_at: at, updated_at: at });
      await history.insert({ number, from_status: null, to_status: status, by: 'SYSTEM', reason, at });
      for (const device_id of reporters) {
        await reports.insert({
          client_report_id: randomUUID(),
          device_id,
          number,
          source: 'USER_CONFIRMED',
          reason: 'AUTO_DETECTED',
          incident_id: randomUUID(),
          signature: HISTORY_SIGNATURES[1].signature,
          score: 110,
          level: 'HIGH',
          occurred_at: at,
          received_at: at,
          result: null as any,
        });
      }
    };
    const confirmedReporters = [await this.fakeDevice(), await this.fakeDevice(), await this.fakeDevice()];
    await addNumber('+233209998887', 'CONFIRMED', null, confirmedReporters, 'Seed: 3 distinct devices reported it in 30 days');
    await addNumber('+233208887776', 'REPORTED', null, [await this.fakeDevice()], 'Seed: 1 distinct device reported it');
    await addNumber('+233207776665', 'UNDER_REVIEW', 'REPORTED', [await this.fakeDevice()], 'Seed: appeal submitted');
    await this.ds.getRepository(Appeal).insert({
      number: '+233207776665',
      contact: 'pharmacy.owner@example.com',
      message: 'This is my pharmacy line. I call customers when their medicine is ready.',
      status: 'OPEN',
      created_at: new Date(now - 86_400_000),
    });

    // Open tactic candidate "SMS · EMPLOYER · JOB · SEND_MONEY" from 3 fake devices.
    const groupKey = 'SMS|EMPLOYER|JOB|SEND_MONEY';
    const tr = this.ds.getRepository(TacticReportRow);
    for (let i = 0; i < 3; i++) {
      const at = new Date(now - (i + 1) * 3_600_000);
      await tr.insert({
        client_tactic_report_id: randomUUID(),
        device_id: await this.fakeDevice(),
        start_channel: 'SMS',
        posed_as: 'EMPLOYER',
        claim: 'JOB',
        asked_to: ['SEND_MONEY'],
        happened_to: i === 2 ? 'SOMEONE_I_KNOW' : 'ME',
        result: i === 0 ? 'LOST_MONEY' : 'NEARLY_LOST',
        description: 'They said I got the job and must pay a registration fee after the call',
        message_wording: 'Congratulations [NAME], you have been selected for the job. Call [NUMBER] to pay the [AMOUNT] registration fee',
        group_key: groupKey,
        occurred_at: at,
        received_at: at,
      });
    }
    await this.ds.getRepository(TacticCandidate).insert({
      source: 'TACTIC_REPORTS',
      group_key: groupKey,
      summary: 'SMS · EMPLOYER · JOB · SEND_MONEY',
      distinct_devices: 3,
      suggested_required_items: ['BAIT_SMISHING', 'CALLER_UNFAMILIAR', 'ACTION_MENU_DURING_CALL'],
      status: 'OPEN',
      created_at: new Date(now - 3_600_000),
    });

    // 14 days of chart history: 2-8 responses and 1-5 reports per day, deterministic.
    const random = rng(20261128);
    const historyDevices = [await this.fakeDevice(), await this.fakeDevice(), await this.fakeDevice(), await this.fakeDevice()];
    const responses = this.ds.getRepository(ResponseRow);
    const respRows: Partial<ResponseRow>[] = [];
    const repRows: Partial<ReportRow>[] = [];
    for (let d = 13; d >= 0; d--) {
      const dayStart = new Date(now - d * 86_400_000);
      dayStart.setUTCHours(8, 0, 0, 0);
      const nResp = 2 + Math.floor(random() * 7);
      for (let i = 0; i < nResp; i++) {
        const sig = HISTORY_SIGNATURES[Math.floor(random() * HISTORY_SIGNATURES.length)];
        const at = new Date(Math.min(now - 60_000, dayStart.getTime() + Math.floor(random() * 10 * 3_600_000)));
        respRows.push({
          client_response_id: randomUUID(),
          device_id: historyDevices[Math.floor(random() * historyDevices.length)],
          incident_id: randomUUID(),
          signature: sig.signature,
          items: sig.items,
          modifiers: [],
          score: sig.score,
          level: sig.level,
          action: sig.action,
          tactic_id: null,
          occurred_at: at,
          received_at: at,
        });
      }
      const nRep = 1 + Math.floor(random() * 5);
      for (let i = 0; i < nRep; i++) {
        const at = new Date(Math.min(now - 60_000, dayStart.getTime() + Math.floor(random() * 10 * 3_600_000)));
        // History reports come from the confirmed number's own 3 reporters, so seeded counts stay as specified.
        repRows.push({
          client_report_id: randomUUID(),
          device_id: confirmedReporters[i % 3],
          number: '+233209998887',
          source: 'USER_CONFIRMED',
          reason: random() < 0.6 ? 'AUTO_DETECTED' : 'FAKE_ALERT',
          incident_id: randomUUID(),
          signature: HISTORY_SIGNATURES[1].signature,
          score: 110,
          level: 'HIGH',
          occurred_at: at,
          received_at: at,
          result: null,
        });
      }
    }
    await responses.insert(respRows as any);
    await reports.insert(repRows as any);
    this.settings.invalidate();
  }
}
