import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { hashId } from '../common/phone';
import { ContextService } from './context.service';
import { Decision, DecisionOutcome } from './entities';
import { IntelService } from './intel.service';
import { RiskService, Verdict } from './risk.service';

/**
 * What the sandbox sends:
 * { "point": "payment.authorize", "institution": "mtn", "world": "team-07", "at": "...", "data": { ... } }
 *
 * What we answer (status 200, JSON):
 * { "decision": "allow" }
 * { "decision": "warn",  "message": "..." }
 * { "decision": "delay", "minutes": 15, "message": "..." }
 * { "decision": "reject", "message": "..." }
 */

export interface SandboxEnvelope {
  point?: string;
  institution?: string;
  world?: string;
  at?: string;
  data?: Record<string, any>;
  /** Events have data.event instead of a point */
  event?: string;
}

export interface PluginResponse {
  decision: string;
  message?: string;
  minutes?: number;
}

const EVENT_HOOKS = [
  'payment.completed', 'payment.warning_shown', 'payment.cancelled_after_warning',
  'wallet.opened', 'wallet.locked', 'wallet.status_changed',
  'kyc.upgraded', 'pin.changed', 'pin.reset',
  'sim.registered', 'sim.swapped', 'sim.status_changed',
  'complaint.opened', 'transfer.completed', 'account.opened', 'payment.routed',
];

/**
 * Entry point for the networks' plug-in calls. Unwraps the sandbox envelope,
 * passes `data` to the risk engine, logs the decision asynchronously (so the
 * hot path stays within the 2-second window), and answers in the sandbox's terms.
 */
@Injectable()
export class PluginService {
  private readonly log = new Logger('MoMoShield');

  constructor(
    private readonly risk: RiskService,
    private readonly ctx: ContextService,
    private readonly intel: IntelService,
    @InjectRepository(Decision) private readonly decisions: Repository<Decision>,
  ) {}

  async handle(body: Record<string, any>): Promise<PluginResponse> {
    // The sandbox envelope: { point, institution, world, at, data }
    // Events come as a point with data.event inside
    const point = String(body.point ?? '').toLowerCase();
    const institution = body.institution ?? null;
    const data: Record<string, any> = body.data ?? body;
    const eventName = data.event;

    // --- Events (answer is ignored, but we process them for context) ---
    if (point === 'events' || EVENT_HOOKS.includes(eventName)) {
      return this.handleEvent(eventName, data, institution);
    }

    // --- Decision hooks ---
    switch (point) {
      case 'call.connect': {
        const v = this.risk.onCallConnect(data);
        this.logDecision(point, institution, data.to, data.from, v);
        return this.format(v);
      }

      case 'sms.deliver': {
        const v = await this.risk.onSmsDeliver(data);
        this.logDecision(point, institution, data.to, data.from, v);
        return this.format(v);
      }

      case 'payment.authorize': {
        const v = this.risk.onPaymentAuthorize(data);
        this.logDecision(point, institution, data.payer?.msisdn, data.payee?.msisdn, v, data.amount);
        return this.format(v);
      }

      case 'payment.receive': {
        const v = this.risk.onPaymentReceive(data);
        this.logDecision(point, institution, data.payee?.msisdn, data.payer?.msisdn, v, data.amount);
        return this.format(v);
      }

      case 'payment.request': {
        const v = this.risk.onPaymentRequest(data);
        this.logDecision(point, institution, data.customer?.msisdn, data.requester?.msisdn, v, data.amount);
        return this.format(v);
      }

      case 'menu.open': {
        const v = this.risk.onMenuOpen(data);
        this.logDecision(point, institution, data.msisdn, data.onCallWith, v);
        return this.format(v);
      }

      // --- Other decision hooks we don't have rules for yet: allow ---
      case 'pin.set':
      case 'wallet.open':
      case 'kyc.upgrade':
      case 'pin.reset':
      case 'business.onboard':
      case 'sim.register':
      case 'sim.swap':
      case 'transfer.authorize':
      case 'account.open':
      case 'switch.route':
        return { decision: 'allow' };

      default:
        this.log.warn(`Unhandled point "${point}" – answering allow`);
        return { decision: 'allow' };
    }
  }

  /* --- Events: process for learning, answer is ignored --- */

  private async handleEvent(
    event: string | undefined,
    data: Record<string, any>,
    institution: string | null,
  ): Promise<PluginResponse> {
    switch (event) {
      case 'payment.completed': {
        const payerHash = hashId(data.payer?.msisdn);
        const payeeHash = hashId(data.payee?.msisdn);
        if (payerHash && payeeHash) this.ctx.recordPayment(payerHash, payeeHash);
        break;
      }

      case 'payment.cancelled_after_warning': {
        void this.setOutcome(data, 'cancelled_after_warning');
        // The customer heeded our warning: one report against the payee, so the next
        // customer this number targets starts with extra risk. Three such customers confirm it.
        const payee = data.payee?.msisdn;
        const payer = data.payer?.msisdn;
        if (payee && payer) {
          this.intel
            .submitReport({
              number: String(payee),
              reason: 'other',
              source: 'sandbox',
              signals: data.payer?.onCallWith ? ['call'] : [],
              deviceHash: this.intel.reporterHash(payer),
              scamType: 'cancelled_after_warning',
            })
            .catch((e) => this.log.error(`Report from cancellation failed: ${e.message}`));
        }
        break;
      }

      case 'complaint.opened': {
        void this.setOutcome(data, 'complaint');
        // A complaint lodged with customer care counts as a report against the counterparty.
        const against = data.payee?.msisdn ?? data.against?.msisdn ?? data.against ?? data.reportedNumber;
        if (against) {
          this.intel
            .submitReport({
              number: String(against),
              reason: 'other',
              source: 'provider',
              deviceHash: this.intel.reporterHash(data.payer?.msisdn ?? data.msisdn ?? data.complainant ?? institution),
              scamType: data.scamType ?? data.category ?? 'provider_complaint',
              note: data.description ?? data.details ?? null,
            })
            .catch((e) => this.log.error(`Report from complaint failed: ${e.message}`));
        }
        break;
      }
    }
    return { decision: 'allow' };
  }

  /* --- Formatting --- */

  private format(v: Verdict): PluginResponse {
    const r: PluginResponse = { decision: v.action };
    if (v.message) r.message = v.message;
    if (v.minutes) r.minutes = v.minutes;
    if (v.action !== 'allow') {
      this.log.log(`→ ${v.action} (${v.score}) ${v.reasons.join('; ')}`);
    }
    return r;
  }

  /* --- Async decision logging (never blocks the response) --- */

  private logDecision(
    hook: string,
    network: string | null,
    subject: unknown,
    counterparty: unknown,
    v: Verdict,
    amount?: number,
  ) {
    // Fire and forget: the response is already on its way
    this.decisions
      .save(
        this.decisions.create({
          hook,
          network,
          subjectHash: hashId(subject) ?? null,
          counterpartyHash: hashId(counterparty) ?? null,
          action: v.action,
          score: v.score,
          reasons: v.reasons,
          amount: amount ?? null,
        }),
      )
      .catch((e) => this.log.error(`Decision log failed: ${e.message}`));
  }

  /** Links an outcome event back to the decision that caused it. */
  private async setOutcome(data: Record<string, any>, outcome: DecisionOutcome) {
    const subjectHash = hashId(data.payer?.msisdn ?? data.msisdn);
    if (!subjectHash) return;
    const decision = await this.decisions.findOne({
      where: { subjectHash },
      order: { createdAt: 'DESC' },
    });
    if (!decision) return;
    decision.outcome = outcome;
    await this.decisions.save(decision);
  }
}
