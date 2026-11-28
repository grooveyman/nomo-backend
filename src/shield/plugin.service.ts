import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FIELDS, num, Payload, pick } from '../common/extract';
import { hashId } from '../common/phone';
import { ContextService } from './context.service';
import { Decision, DecisionOutcome } from './entities';
import { IntelService } from './intel.service';
import { RiskService, Verdict } from './risk.service';

export interface PluginResponse {
  decision: Verdict['action'];
  action: Verdict['action'];
  message?: string;
  delayMinutes?: number;
  delay_minutes?: number;
  score: number;
  reasons: string[];
  decisionId?: string;
}

const CALL_END_HOOKS = ['call.end', 'call.ended', 'call.disconnect', 'call.disconnected', 'call.completed'];

/**
 * Entry point for the networks' plug-in calls. Normalises the payload,
 * asks the risk engine, logs the decision and answers in the network's terms.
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

  async handle(hookParam: string | undefined, body: Payload, networkParam?: string): Promise<PluginResponse> {
    const hook = String(hookParam ?? pick(body, [...FIELDS.hook]) ?? 'unknown').toLowerCase();
    const network = (networkParam ?? pick<string>(body, [...FIELDS.network]) ?? null)?.toString().toUpperCase() ?? null;
    const ref = pick<string>(body, [...FIELDS.ref]);
    const refId = ref !== undefined ? String(ref) : null;

    switch (hook) {
      case 'call.connect': {
        const caller = pick(body, [...FIELDS.caller]);
        const callee = pick(body, [...FIELDS.callee]);
        const v = await this.risk.onCallConnect({ caller, callee, network, callRef: refId });
        return this.decide(hook, network, refId, callee, caller, v);
      }

      case 'sms.deliver': {
        const sender = pick(body, [...FIELDS.smsSender]);
        const recipient = pick(body, [...FIELDS.smsRecipient]);
        const text = pick<string>(body, [...FIELDS.smsText]);
        const v = await this.risk.onSmsDeliver({ sender, recipient, text });
        return this.decide(hook, network, refId, recipient, sender, v);
      }

      case 'payment.authorize': {
        const payer = pick(body, [...FIELDS.payer]);
        const payee = pick(body, [...FIELDS.payee]);
        const amount = num(pick(body, [...FIELDS.amount]));
        const v = await this.risk.onPaymentAuthorize({
          payer,
          payee,
          amount,
          balance: num(pick(body, [...FIELDS.balance])),
          onCallWith: pick(body, [...FIELDS.onCallWith]),
          paymentsBefore: num(pick(body, [...FIELDS.paymentsBefore])),
        });
        return this.decide(hook, network, refId, payer, payee, v, amount);
      }

      case 'payment.request': {
        const payer = pick(body, ['payer', 'to', 'target', 'subscriber', 'msisdn', 'customer']);
        const requester = pick(body, [...FIELDS.requester]);
        const amount = num(pick(body, [...FIELDS.amount]));
        const v = await this.risk.onPaymentRequest({
          payer,
          requester,
          amount,
          reference: pick<string>(body, [...FIELDS.reference, ...FIELDS.smsText]),
        });
        return this.decide(hook, network, refId, payer, requester, v, amount);
      }

      case 'menu.open': {
        const user = pick(body, [...FIELDS.user]);
        const v = await this.risk.onMenuOpen({ user, onCallWith: pick(body, [...FIELDS.onCallWith]) });
        return this.decide(hook, network, refId, user, undefined, v);
      }

      case 'payment.receive':
      case 'payment.completed': {
        const payee = pick(body, [...FIELDS.payee]);
        const payer = pick(body, [...FIELDS.payer]);
        const payeeHash = hashId(payee);
        if (payeeHash) {
          await this.ctx.recordCredit(payeeHash, hashId(payer) ?? null, num(pick(body, [...FIELDS.amount])) ?? null);
        }
        return this.ack(['credit recorded']);
      }

      case 'payment.warning_shown':
        return this.ack(['noted']);

      case 'payment.cancelled_after_warning':
        await this.setOutcome(refId, body, 'cancelled_after_warning');
        return this.ack(['outcome recorded']);

      case 'payment.continued_after_warning':
      case 'payment.proceeded_after_warning':
        await this.setOutcome(refId, body, 'continued_after_warning');
        return this.ack(['outcome recorded']);

      case 'complaint.opened': {
        const decision = await this.setOutcome(refId, body, 'complaint');
        // A complaint lodged with the provider counts as a report against the counterparty.
        const against = pick(body, ['payee', 'against', 'counterparty', 'scammer', 'to', 'reportedNumber']);
        if (against) {
          await this.intel.submitReport({
            scamType: pick<string>(body, ['scamType', 'category', 'reason']) ?? 'provider_complaint',
            channel: 'provider',
            scammerNumber: String(normalizeRaw(against)),
            reporterHash: hashId(pick(body, [...FIELDS.payer, 'complainant'])) ?? null,
            message: pick<string>(body, ['description', 'details', 'text']) ?? null,
            decisionId: decision?.id ?? null,
            source: 'provider_complaint',
          });
        }
        return this.ack(['complaint recorded']);
      }

      default:
        if (CALL_END_HOOKS.includes(hook)) {
          await this.ctx.callEnded(hashId(pick(body, [...FIELDS.caller])), hashId(pick(body, [...FIELDS.callee])), refId ?? undefined);
          return this.ack(['call ended']);
        }
        this.log.warn(`Unhandled hook "${hook}" – answering allow`);
        return this.ack([`unhandled hook ${hook}`]);
    }
  }

  private async decide(
    hook: string,
    network: string | null,
    refId: string | null,
    subject: unknown,
    counterparty: unknown,
    v: Verdict,
    amount?: number,
  ): Promise<PluginResponse> {
    const saved = await this.decisions.save(
      this.decisions.create({
        hook,
        network,
        refId,
        subjectHash: hashId(subject) ?? null,
        counterpartyHash: hashId(counterparty) ?? null,
        action: v.action,
        score: v.score,
        reasons: v.reasons,
        amount: amount ?? null,
      }),
    );
    if (v.action !== 'allow') this.log.log(`${hook} -> ${v.action} (${v.score}) ${v.reasons.join('; ')}`);
    return {
      decision: v.action,
      action: v.action,
      ...(v.message ? { message: v.message } : {}),
      ...(v.delayMinutes ? { delayMinutes: v.delayMinutes, delay_minutes: v.delayMinutes } : {}),
      score: v.score,
      reasons: v.reasons,
      decisionId: saved.id,
    };
  }

  private ack(reasons: string[]): PluginResponse {
    return { decision: 'allow', action: 'allow', score: 0, reasons };
  }

  /** Links an outcome event back to the decision that caused it. */
  private async setOutcome(refId: string | null, body: Payload, outcome: DecisionOutcome) {
    let decision: Decision | null = null;
    const decisionId = pick<string>(body, ['decisionId', 'decision_id']);
    if (decisionId) decision = await this.decisions.findOne({ where: { id: decisionId } });
    if (!decision && refId) {
      decision = await this.decisions.findOne({ where: { refId }, order: { createdAt: 'DESC' } });
    }
    if (!decision) {
      const subjectHash = hashId(pick(body, [...FIELDS.payer, ...FIELDS.user]));
      if (subjectHash) {
        decision = await this.decisions.findOne({
          where: { subjectHash, hook: 'payment.authorize' },
          order: { createdAt: 'DESC' },
        });
      }
    }
    if (!decision) return null;
    decision.outcome = outcome;
    return this.decisions.save(decision);
  }
}

function normalizeRaw(v: unknown): unknown {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return o.msisdn ?? o.number ?? o.phone ?? o.id;
  }
  return v;
}
