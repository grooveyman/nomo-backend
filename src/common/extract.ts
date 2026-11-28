/**
 * Tolerant field extraction for sandbox hook payloads.
 *
 * The exact request shapes of the sandbox hooks are not fixed in our docs yet,
 * so every field is looked up under several likely names, both at the top
 * level and inside common wrapper objects (data, payload, ...).
 * When the real format is confirmed, tighten the key lists in FIELDS below.
 */
export type Payload = Record<string, any>;

const WRAPPERS = ['data', 'payload', 'context', 'event', 'request'];

function containers(body: Payload): Payload[] {
  const out: Payload[] = [];
  if (body && typeof body === 'object') out.push(body);
  for (const w of WRAPPERS) {
    const v = body?.[w];
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
  }
  return out;
}

function getPath(o: Payload, path: string): any {
  return path.split('.').reduce<any>((acc, k) => (acc == null ? undefined : acc[k]), o);
}

export function pick<T = any>(body: Payload, keys: string[]): T | undefined {
  for (const c of containers(body)) {
    for (const k of keys) {
      const v = getPath(c, k);
      if (v !== undefined && v !== null && v !== '') return v as T;
    }
  }
  return undefined;
}

export function num(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

export const FIELDS = {
  hook: ['hook', 'event', 'type', 'name', 'eventType', 'event_type'],
  network: ['network', 'operator', 'provider', 'mno'],
  ref: ['paymentId', 'payment_id', 'transactionId', 'transaction_id', 'txnId', 'txId', 'id', 'reference', 'callId', 'call_id', 'messageId'],
  caller: ['caller', 'from', 'callerMsisdn', 'caller_msisdn', 'a_number', 'aNumber', 'source'],
  callee: ['callee', 'to', 'calleeMsisdn', 'callee_msisdn', 'b_number', 'bNumber', 'destination', 'recipient'],
  smsSender: ['sender', 'from', 'senderId', 'sender_id', 'originator', 'source'],
  smsRecipient: ['recipient', 'to', 'msisdn', 'destination', 'subscriber'],
  smsText: ['text', 'body', 'message', 'content', 'sms'],
  payer: ['payer', 'from', 'sender', 'payerMsisdn', 'payer_msisdn', 'debitParty', 'source', 'subscriber', 'msisdn'],
  payee: ['payee', 'to', 'recipient', 'receiver', 'payeeMsisdn', 'payee_msisdn', 'creditParty', 'destination', 'merchant'],
  requester: ['requester', 'from', 'payee', 'initiator', 'merchant', 'requestedBy'],
  amount: ['amount', 'value', 'amt', 'transaction.amount'],
  balance: ['balance', 'payerBalance', 'payer_balance', 'availableBalance', 'walletBalance'],
  onCallWith: ['onCallWith', 'on_call_with', 'activeCallWith', 'callWith'],
  paymentsBefore: ['paymentsToThisPayeeBefore', 'payments_to_this_payee_before', 'previousPayments', 'priorPayments'],
  reference: ['reference', 'narration', 'note', 'description', 'reason', 'memo'],
  user: ['user', 'msisdn', 'subscriber', 'customer', 'from'],
} as const;
