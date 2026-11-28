#!/usr/bin/env node
/**
 * Builds and drives the Nomo demo world in the InnoFemme sandbox, and keeps the Nomo backend in step with it.
 *
 *   TEAM_KEY=… node scripts/demo-world.mjs build          create the cast, history, texts, Nomo statuses, save point
 *   TEAM_KEY=… node scripts/demo-world.mjs show           print the cast (numbers, PINs, roles)
 *   TEAM_KEY=… node scripts/demo-world.mjs save           take the save point again (after changing the world)
 *   TEAM_KEY=… node scripts/demo-world.mjs restore        roll the sandbox back to the "Nomo demo world ready" save point
 *              node scripts/demo-world.mjs nomo           re-apply the scammers' statuses in the Nomo backend (after /v1/demo/reset)
 *              node scripts/demo-world.mjs mark <number> <reported|confirmed>   any number (e.g. a teammate's real phone)
 *   TEAM_KEY=… node scripts/demo-world.mjs texts          send the scammers' texts again
 *   TEAM_KEY=… node scripts/demo-world.mjs rtp            the refund scammer sends the victim on MTN a request to pay
 *   TEAM_KEY=… node scripts/demo-world.mjs fraud [n]      start a fraud-simulator run (all kinds, n incidents, n honest)
 *
 * The cast, with wallet PINs, is written to scripts/demo-world.local.json (git-ignored).
 * Optional: SANDBOX_BASE, NOMO_BASE, NOMO_ADMIN_EMAIL, NOMO_ADMIN_PASSWORD.
 * Everything here is simulated: sandbox people, test PINs and fake money. Never use real customer data.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SANDBOX = (process.env.SANDBOX_BASE ?? 'https://hackathon.innofemme.org/api/w/team-07').replace(/\/$/, '') + '/';
const NOMO = (process.env.NOMO_BASE ?? 'https://nomo-backend-9bcg.onrender.com').replace(/\/$/, '');
const ADMIN = { email: process.env.NOMO_ADMIN_EMAIL ?? 'admin@demo.momoshield', password: process.env.NOMO_ADMIN_PASSWORD ?? 'Admin123!' };
const CAST_FILE = join(dirname(fileURLToPath(import.meta.url)), 'demo-world.local.json');
const SAVE_POINT = 'Nomo demo world ready';
const CODES = { mtn: '*170#', telecel: '*110#', at: '*110#' };

/** Who plays what. Names come from the sandbox; roles and statuses are ours. */
const ROLES = [
  { key: 'victim_mtn', network: 'mtn', role: 'VICTIM', label: 'Victim on MTN (demo phone 1)' },
  { key: 'family_mtn', network: 'mtn', role: 'FAMILY', label: "Victim 1's sibling (paid before, saved contact)", of: 'victim_mtn', contact: 'Sibling' },
  { key: 'victim_telecel', network: 'telecel', role: 'VICTIM', label: 'Victim on Telecel (demo phone 2)' },
  { key: 'family_telecel', network: 'telecel', role: 'FAMILY', label: "Victim 2's parent (paid before, saved contact)", of: 'victim_telecel', contact: 'Parent' },
  { key: 'victim_at', network: 'at', role: 'VICTIM', label: 'Victim on AT (demo phone 3)' },
  { key: 'family_at', network: 'at', role: 'FAMILY', label: "Victim 3's landlord (paid before, saved contact)", of: 'victim_at', contact: 'Landlord' },
  {
    key: 'scammer_reversal', network: 'mtn', role: 'SCAMMER', nomo: null, targets: 'victim_mtn',
    label: 'Wrong-transfer (reversal) scammer: new SIM, unknown to Nomo',
    text: "Y'ello. You have received GHS 350.00 from KWAME MENSAH. Ref: school fees. Your new balance is GHS 850.00. Please I sent it by mistake, kindly send it back.",
  },
  {
    key: 'scammer_refund', network: 'mtn', role: 'SCAMMER', nomo: null, targets: 'victim_mtn', merchant: 'QuickCash Refunds',
    label: '"Approve to receive" scammer: brand-new merchant wallet, sends a request to pay',
    text: 'Dear customer, your refund of GHS 200 is ready. Approve the prompt on *170# option 4 to receive it. Do not share with anyone.',
  },
  {
    key: 'scammer_care', network: 'telecel', role: 'SCAMMER', nomo: 'REPORTED', targets: 'victim_telecel',
    label: 'Fake customer-care caller: REPORTED on the Nomo list (2 reports)',
    text: 'TELECEL CASH: Your wallet will be suspended today due to a KYC update. Our agent will call you now to verify. Follow his steps.',
  },
  {
    key: 'scammer_promo', network: 'at', role: 'SCAMMER', nomo: 'CONFIRMED', targets: 'victim_at',
    label: 'Fake-promo fraud line: CONFIRMED on the Nomo list (3 devices)',
    text: 'CONGRATULATIONS! You have won GHS 2,000 in the AT Money anniversary promo. Send GHS 50 processing fee to this number to claim today.',
  },
];

/* ------------------------------------------------------------------ helpers */

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(url, { method = 'GET', headers = {}, body, tries = 8 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
      const text = await r.text();
      let json;
      try { json = JSON.parse(text); } catch { json = text; }
      return { status: r.status, body: json };
    } catch (e) {
      last = e; // flaky Wi-Fi / DNS at the venue: retry
      await sleep(1500 * (i + 1));
    }
  }
  throw new Error(`Could not reach ${url}: ${last?.cause?.code ?? last?.message}`);
}

function teamKey() {
  if (!process.env.TEAM_KEY) throw new Error('Set TEAM_KEY (the team key from the team card). Never commit it.');
  return process.env.TEAM_KEY;
}
async function sb(method, path, body) {
  const r = await request(SANDBOX + path, { method, headers: { 'x-team-key': teamKey() }, body });
  if (r.status >= 400) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const local = (n) => String(n).replace(/^\+?233/, '0');
const e164 = (n) => '+233' + local(n).slice(1);

function loadCast() {
  if (!existsSync(CAST_FILE)) throw new Error(`No ${CAST_FILE}. Run "build" first.`);
  return JSON.parse(readFileSync(CAST_FILE, 'utf8'));
}
const saveCast = (c) => writeFileSync(CAST_FILE, JSON.stringify(c, null, 2) + '\n');

/** Walks a send-money USSD session on any of the three networks, answering each prompt. */
async function sendMoney(from, to, amount, reference) {
  const answers = [
    [/enter (mobile|phone|recipient)/i, local(to.number)],
    [/confirm (mobile |phone )?number/i, local(to.number)],
    [/amount/i, String(amount)],
    [/reference|reason|narration/i, reference],
    [/pin/i, from.pin],
    [/1\)\s*continue/i, '1'],
  ];
  let r = await sb('POST', 'ussd', { msisdn: from.number, input: CODES[from.network] });
  const path = ['1', '1'];
  for (let step = 0; step < 14 && !r.end; step++) {
    const next = path.length ? path.shift() : answers.find(([re]) => re.test(r.text))?.[1];
    if (next === undefined) throw new Error(`Unexpected USSD screen for ${from.number}: ${r.text}`);
    r = await sb('POST', 'ussd', { msisdn: from.number, sessionId: r.sessionId, input: next });
  }
  return r.text;
}

async function nomoToken() {
  await request(`${NOMO}/v1/health`, { tries: 12 }); // wakes the free Render instance
  const r = await request(`${NOMO}/v1/auth/login`, { method: 'POST', body: ADMIN });
  if (!r.body?.token) throw new Error(`Nomo login failed: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

async function mark(number, status, token) {
  token ??= await nomoToken();
  const want = status.toUpperCase();
  const auth = { authorization: `Bearer ${token}` };
  // Only add the reports still missing, so running this twice never turns REPORTED into CONFIRMED.
  const cur = await request(`${NOMO}/v1/numbers/${encodeURIComponent(e164(number))}`, { headers: auth });
  const have = cur.status === 200 ? cur.body.distinct_reporters ?? 0 : 0;
  if (cur.status === 200 && cur.body.status === want) {
    log(`  Nomo: ${e164(number)} already ${want} (${have} reporters)`);
    return want;
  }
  const count = (want === 'CONFIRMED' ? 3 : 2) - have;
  if (count < 1) {
    // Too many reports for the wanted status: a reviewer sets it instead.
    const p = await request(`${NOMO}/v1/numbers/${encodeURIComponent(e164(number))}`, {
      method: 'PATCH', headers: auth, body: { status: want, reason: 'Demo world set-up' },
    });
    log(`  Nomo: ${e164(number)} -> ${p.body.status ?? JSON.stringify(p.body)} (set by reviewer)`);
    return want;
  }
  const r = await request(`${NOMO}/v1/demo/simulate-reports`, {
    method: 'POST', headers: auth, body: { number: e164(number), count },
  });
  if (r.status >= 400) throw new Error(`simulate-reports ${number}: ${JSON.stringify(r.body)}`);
  log(`  Nomo: ${e164(number)} -> ${r.body.number_status} (${r.body.distinct_reporters} reporters)`);
  return r.body.number_status;
}

/* ----------------------------------------------------------------- commands */

async function build() {
  log('Sandbox:', SANDBOX, '\nNomo:', NOMO);
  const hub = await sb('GET', 's/hub');
  if ((hub.counts?.persons ?? 0) < 1000) {
    log('The simulated country is not loaded (the fraud simulator needs it). Loading it: about a minute…');
    await sb('POST', 'world', { action: 'simulate' });
  }

  const cast = { built_at: new Date().toISOString(), sandbox: SANDBOX, nomo: NOMO, people: {} };
  log('\n1. Test customers (each gets a number, a wallet with GHS 500 and a test PIN)');
  for (const role of ROLES) {
    const c = (await sb('POST', 's/hub', { action: 'test_customer', network: role.network })).customer;
    cast.people[role.key] = {
      ...role, name: c.name, number: c.number, e164: e164(c.number), pin: c.pin, wallet_code: c.walletCode,
      ghana_card: c.ghanaCard, fingerprint: c.fingerprint,
    };
    log(`  ${role.key.padEnd(17)} ${c.name.padEnd(24)} ${c.number}  PIN ${c.pin}  ${role.network.toUpperCase()}`);
  }
  saveCast(cast);
  const P = cast.people;

  log('\n2. Saved contacts on the victims\' phones');
  for (const f of Object.values(P).filter((p) => p.contact)) {
    await sb('POST', 's/phone', { action: 'contact_save', msisdn: P[f.of].number, name: `${f.contact} ${f.name.split(' ')[0]}`, number: f.number });
    log(`  ${P[f.of].name} saved ${f.contact} ${f.name.split(' ')[0]} (${f.number})`);
  }

  log('\n3. Honest history: each victim has paid their family member before');
  for (const f of Object.values(P).filter((p) => p.of)) {
    for (const [amount, ref] of [[20, 'Chop money'], [15, 'Transport']]) {
      log(`  ${P[f.of].name} -> ${f.name} GHS ${amount}: ${await sendMoney(P[f.of], f, amount, ref)}`);
    }
    await sb('POST', 's/phone', { action: 'sms_send', msisdn: f.number, to: P[f.of].number, text: `Thank you, I got it. God bless you. (${f.contact})` });
  }

  log('\n4. Refund scammer: a second SIM, a brand-new merchant wallet on it, and MoMo API access');
  try {
    await merchant(cast);
  } catch (e) {
    log(`  (skipped: ${e.message})`);
  }

  log('\n5. Nomo backend: the shared scam list (before the texts, so the networks already know these lines)');
  const token = await nomoToken();
  for (const p of Object.values(P).filter((x) => x.nomo)) await mark(p.number, p.nomo, token);

  log('\n6. Scammers\' texts (each passes the networks\' sms.deliver plug-in)');
  await texts(cast);

  log('\n7. Save point');
  await save(cast);

  show(cast);
}

async function save(cast = loadCast()) {
  const snap = await sb('POST', 'snapshots', { label: SAVE_POINT });
  cast.save_point = snap.id;
  saveCast(cast);
  log(`  "${SAVE_POINT}" (${snap.id}). "restore" rolls the sandbox back to it.`);
}

/** A business needs its own SIM line: register one on the scammer's Ghana Card (approved by the SMS code), open the merchant on it. */
async function merchant(cast = loadCast()) {
  const s = cast.people.scammer_refund;
  const findTill = async () => (await sb('GET', 's/telco/mtn')).merchants?.find((x) => x.msisdn === s.business_number)?.till;
  if (!s.business_number) {
    const reg = { action: 'register', agent: 'MTN-HQ', card: s.ghana_card, fingerprint: s.fingerprint };
    let line;
    try {
      line = await sb('POST', 's/sim-agent/mtn', reg);
    } catch (e) {
      if (!/approval code/i.test(e.message)) throw e;
      const inbox = (await sb('GET', `s/phone?msisdn=${s.number}`)).phone?.sms ?? []; // newest first
      const code = inbox.map((m) => /approve a new SIM[^0-9]*(\d{4,8})/i.exec(m.body)?.[1]).find(Boolean);
      if (!code) throw new Error("No SIM approval code in the scammer's inbox");
      line = await sb('POST', 's/sim-agent/mtn', { ...reg, otp: code });
    }
    s.business_number = line.msisdn ?? line.number ?? line.sim?.msisdn;
    if (!s.business_number) throw new Error(`No number in ${JSON.stringify(line).slice(0, 300)}`);
    saveCast(cast);
  }
  s.till = await findTill();
  if (!s.till) {
    await sb('POST', 's/telco/mtn', { action: 'onboard_merchant', name: s.merchant, town: 'Kumasi', category: 'Services', msisdn: s.business_number, pin: s.pin });
    s.till = await findTill();
  }
  if (!s.till) throw new Error('The merchant was not created');
  const partner = await sb('POST', 's/telco/mtn', { action: 'api_partner_create', name: `${s.merchant} Ltd`, till: s.till });
  const pp = partner.partner ?? partner;
  s.api = { client_id: pp.clientId ?? pp.client_id ?? pp.id, api_key: pp.apiKey ?? pp.api_key ?? pp.secret };
  saveCast(cast);
  log(`  ${s.merchant}: line ${s.business_number}, till ${s.till}, API partner ${s.api.client_id ? 'created' : JSON.stringify(partner).slice(0, 300)}`);
}

async function texts(cast = loadCast()) {
  for (const p of Object.values(cast.people).filter((x) => x.text)) {
    const r = await sb('POST', 's/phone', { action: 'sms_send', msisdn: p.number, to: cast.people[p.targets].number, text: p.text });
    log(`  ${p.key} -> ${cast.people[p.targets].name}: ${r.delivered === false ? 'NOT delivered' : 'delivered'}`);
  }
}

async function nomo() {
  const cast = loadCast();
  const token = await nomoToken();
  for (const p of Object.values(cast.people).filter((x) => x.nomo)) await mark(p.number, p.nomo, token);
}

async function restore() {
  const snaps = await sb('GET', 'snapshots');
  const list = Array.isArray(snaps) ? snaps : snaps.snapshots ?? snaps.items ?? [];
  const s = list.filter((x) => x.label === SAVE_POINT).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
  if (!s) throw new Error(`No "${SAVE_POINT}" save point. Run "build".`);
  await sb('POST', `snapshots/${s.id}`);
  log(`Sandbox rolled back to "${SAVE_POINT}" (${s.id}).`);
  await nomo();
}

async function rtp() {
  const cast = loadCast();
  const s = cast.people.scammer_refund;
  const v = cast.people[s.targets];
  if (!s.api?.client_id) throw new Error('The refund scammer has no API credentials (see build step 4).');
  const basic = Buffer.from(`${s.api.client_id}:${s.api.api_key}`).toString('base64');
  const tok = await request(`${SANDBOX}momo/mtn/collection/token/`, { method: 'POST', headers: { authorization: `Basic ${basic}` } });
  const ref = randomUUID();
  const r = await request(`${SANDBOX}momo/mtn/collection/v1_0/requesttopay`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.body.access_token}`, 'X-Reference-Id': ref, 'X-Target-Environment': 'sandbox' },
    body: {
      amount: '200', currency: 'GHS', externalId: ref.slice(0, 8),
      payer: { partyIdType: 'MSISDN', partyId: v.number },
      payerMessage: 'Approve to receive your refund of GHS 200', payeeNote: 'refund',
    },
  });
  log(`Request to pay ${v.number} -> HTTP ${r.status} ${typeof r.body === 'string' ? r.body : JSON.stringify(r.body)}`);
  const st = await request(`${SANDBOX}momo/mtn/collection/v1_0/requesttopay/${ref}`, { headers: { authorization: `Bearer ${tok.body.access_token}` } });
  log(`Status: ${JSON.stringify(st.body)}`);
  log('On the victim\'s phone: *170# -> 4 (Allow Cash Out). A blocked request never shows up there.');
}

async function fraud(n = 40) {
  const r = await sb('POST', 'fraud-simulator', { kinds: 'all', incidents: Number(n), ordinary: Number(n) });
  log(JSON.stringify(r));
  log('Results: team console -> Fraud console -> Fraud API results.');
}

function show(cast = loadCast()) {
  log('\n================ Nomo demo world ================');
  for (const p of Object.values(cast.people)) {
    log(`${p.role.padEnd(8)} ${p.network.toUpperCase().padEnd(7)} ${p.number}  PIN ${p.pin}  ${p.name.padEnd(24)} ${p.label}`);
  }
  log(`\nFile: ${CAST_FILE}`);
}

const [cmd, ...args] = process.argv.slice(2);
const commands = { build, save: () => save(), merchant: () => merchant(), show: () => show(), restore, nomo, texts: () => texts(), rtp, fraud: () => fraud(args[0]), mark: () => mark(args[0], args[1] ?? 'confirmed') };
if (!commands[cmd]) {
  log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
  process.exit(1);
}
Promise.resolve().then(commands[cmd]).catch((e) => { console.error('Error:', e.message); process.exit(1); });
