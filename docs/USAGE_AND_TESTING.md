# Using and testing MoMo Fraud Shield

This guide shows how each part of the system talks to the backend and how to test the whole thing end to end:
automated checks first, then real scenarios in the hackathon sandbox.

- **Base URL (production):** `https://nomo-backend-9bcg.onrender.com`
- **Interactive docs:** `https://nomo-backend-9bcg.onrender.com/docs`. Every endpoint, with request and response shapes and a **Try it out** button.
- **Local:** `http://localhost:3000` after `npm run start:dev`

> The free Render instance sleeps after 15 idle minutes. The first request after that can take about a minute. Open the base
> URL once before a demo or a fraud-simulator run.

Contents:
1. [Before you start](#1-before-you-start)
2. [Using the system](#2-using-the-system)
   - [Oversight dashboard](#21-oversight-dashboard-web)
   - [Android app](#22-android-app)
   - [Public appeal page](#23-public-appeal-page)
   - [Networks (sandbox plug-in)](#24-networks-sandbox-plug-in)
3. [Testing](#3-testing)
   - [Unit tests](#31-unit-tests)
   - [Automated end-to-end test](#32-automated-end-to-end-test-40-checks)
   - [Real scenarios by hand](#33-real-scenarios-by-hand)
   - [Live in the hackathon sandbox](#34-live-in-the-hackathon-sandbox)
4. [Troubleshooting](#4-troubleshooting)

---

## 1. Before you start

| You need | Why |
| --- | --- |
| `curl` and `node` (Node 22) | The examples and the e2e script use them |
| A dashboard admin | Created automatically from `ADMIN_EMAIL` / `ADMIN_PASSWORD` the first time the server starts with no users. On Render, set both in **Environment** and redeploy. |
| The team's sandbox link and team key | Only for live sandbox testing (section 3.4). **Never commit the team key.** The repo is public. |

Numbers can be sent in any common format (`0241234567`, `+233 24 123 4567`). The backend normalises them to
`233241234567`.

---

## 2. Using the system

### 2.1 Oversight dashboard (web)

Sign in once, then send the token on every request:

```bash
B=https://nomo-backend-9bcg.onrender.com
TOKEN=$(curl -s -X POST $B/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"your-password"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -s $B/auth/me -H "Authorization: Bearer $TOKEN"
```

Tokens last 12 hours. A `401` means sign in again, and a `403` means the role can't do this. In Swagger, click
**Authorize** and paste the token.

| Screen (spec section) | Endpoint | Roles |
| --- | --- | --- |
| Overview: headline figures, daily trends, top reasons (7.2) | `GET /dashboard/overview?days=30` | admin, reviewer, partner |
| Numbers: search, filter by status, sort (7.3) | `GET /dashboard/numbers?status=&search=&sort=reports\|lastReported\|created&page=&limit=` | admin, reviewer, partner (confirmed only) |
| Number detail: reports, signals, unblocks, appeals, history (7.3) | `GET /dashboard/numbers/{id}` | admin, reviewer, partner (confirmed only) |
| Change a number's status, with a reason (7.4) | `POST /dashboard/numbers/{id}/status` `{status, reason}` | admin, reviewer |
| Review queue (7.4) | `GET /dashboard/review-queue` | admin, reviewer |
| Appeals (7.5) | `GET /dashboard/appeals?status=open`, `POST /dashboard/appeals/{id}/decision` `{decision: upheld\|rejected, reason}` | admin, reviewer |
| Export for telcos/CSA (7.6) | `GET /dashboard/export/confirmed.csv` | admin, reviewer, partner |
| Audit log (7.7) | `GET /dashboard/audit-log?action=&page=` | admin, reviewer |
| Tactics (7.8) | `GET /dashboard/tactics?status=candidate`, `GET /dashboard/tactics/{id}`, `PATCH /dashboard/tactics/{id}`, `POST /dashboard/tactics/{id}/review` | admin, reviewer |
| Users | `GET/POST /dashboard/users`, `PATCH/DELETE /dashboard/users/{id}` | admin |
| Network decisions (plug-in answers with reasons) | `GET /dashboard/network/decisions`, `POST /dashboard/network/decisions/{id}/feedback` | admin, reviewer |

Review queue items carry `queueReasons`:

| Reason | Meaning |
| --- | --- |
| `under_review` | The number's status is under review |
| `open_appeal` | Someone has an open appeal on it |
| `unblocked_by_users` | 2 or more phones said "I know this person" |
| `report_spike` | 5 or more reports in 24 hours |
| `stale_confirmed` | Confirmed, but no reports for 90 days |

### 2.2 Android app

No account or sign-in. On first launch, generate a random `deviceId` (a UUID) and keep it. Never send the phone
number or IMEI.

**1. Get settings, then sync the fraud list (at start-up and every few hours):**

```bash
curl -s $B/app/config
curl -s $B/app/fraud-list                                        # full list
curl -s "$B/app/fraud-list?since=2026-11-28T06:00:00.000Z"       # changes only: use the previous "version"
```

To check an incoming caller, normalise the number and hash it the same way the server does:

```kotlin
fun normalise(raw: String): String {
    val d = raw.filter { it.isDigit() }
    return if (d.length == 10 && d.startsWith("0")) "233" + d.substring(1) else d
}
fun listHash(raw: String, salt: String): String =
    MessageDigest.getInstance("SHA-256").digest("$salt:${normalise(raw)}".toByteArray())
        .joinToString("") { "%02x".format(it) }
// confirmed -> reject before it rings; reported / under_review -> +20 risk points
```

Apply `entries` (add or update) and delete every hash in `removed`.

**2. Report a number** ("Yes, this was a scam", 24-hour block, or "Report a number"):

```bash
curl -s -X POST $B/app/reports -H 'Content-Type: application/json' -d '{
  "deviceId":"4f0c2a8e-9a51-4d0e-8b0b-6a1c3c0f7e21",
  "number":"0241234567", "reason":"fake_alert", "source":"detection",
  "signals":["sms","call","code"], "reportedAt":"2026-11-28T09:12:00Z" }'
# -> { "reportId": "...", "numberId": "...", "status": "reported" | "confirmed" | ... }
```

Reports saved while offline go in one call: `POST /app/reports/batch` with `{deviceId, reports:[...]}`, up to 50 at a time.

**3. "I know this person":** `POST /app/unblocks` `{deviceId, number}`.

**4. Activity counts for the dashboard:** `POST /app/events` `{deviceId, events:[{type, occurredAt, tacticId?}]}`.
The types are `warning_shown`, `call_ended`, `call_rejected`, `number_blocked`, `number_unblocked`, `tactic_fired` and `tactic_false_alarm`.

**5. Tactics.** Send captures and reports with `POST /app/tactics`, and download approved ones from `GET /app/tactics?since=`:

```bash
curl -s -X POST $B/app/tactics -H 'Content-Type: application/json' -d '{
  "deviceId":"4f0c2a8e-9a51-4d0e-8b0b-6a1c3c0f7e21", "kind":"successful", "outcome":"lost_money",
  "steps":[
    {"type":"sms_received","labels":{"senderType":"ordinary_number","category":"job","hasPhoneNumber":true}},
    {"type":"call","labels":{"callerType":"linked_sms","direction":"in"},"gapSeconds":900},
    {"type":"app_action","labels":{"action":"transfer_opened"},"gapSeconds":600},
    {"type":"money_moved","labels":{"direction":"sent","amountBand":"100-1000"},"gapSeconds":120}
  ] }'
```

Each library tactic has `steps` with `points` and `maxGapSeconds`. When the next step happens in order and within
the time limit, add its points to the number's risk score:
- 60 or more: show the tactic's `messages[lang]` as a warning.
- 100 or more during a call: end the call.

### 2.3 Public appeal page

```bash
curl -s -X POST $B/appeals -H 'Content-Type: application/json' \
  -d '{"number":"0241234567","contact":"owner@example.com","explanation":"This is my shop line; I call customers about deliveries."}'
# -> { "id": "...", "status": "open" }   keep the id
curl -s $B/appeals/<id>                  # open | upheld | rejected, with the reviewer's reason
```

The number goes to `under_review` at once, so it is no longer auto-blocked, and appears in the review queue.

### 2.4 Networks (sandbox plug-in)

Each network's back office sends `POST https://nomo-backend-9bcg.onrender.com/plugin` with
`{ point, institution, world, at, data }`, and applies our answer: `{ "decision": "allow" }`, `{ "decision": "warn", "message": "..." }`,
`{ "decision": "delay", "minutes": 15, "message": "..." }` or `{ "decision": "reject", "message": "..." }`.

Plug it into **every network (MTN, Telecel, AT)** at these points:

| Point | Why |
| --- | --- |
| `call.connect` | Learns who is calling whom, flags new-SIM mass callers, rejects confirmed numbers |
| `sms.deliver` | Learns who texted whom, flags new-SIM mass texters (person texts have no words) |
| `menu.open` | Warns when MoMo is opened during a call with a suspicious number |
| `payment.authorize` | The main decision: warn, pause or stop the payment |
| `payment.receive` | Holds money arriving in a scam wallet before cash-out |
| `payment.request` | Blocks "approve to receive" request-to-pay scams |
| `events` | Learns from cancellations and complaints |

From the network's back office: **Plug-ins → Plug in an API**. Enter the name `MoMo Shield`, the point and the URL
above, and set **If the API does not answer** to *carry on as normal*. Then press **Send a test**. Or plug it in from a script
(replace `<TEAM_KEY>`, and repeat for each point and for `telecel` and `at`):

```bash
SANDBOX=https://hackathon.innofemme.org/api/w/team-07
for P in call.connect sms.deliver menu.open payment.authorize payment.receive payment.request events; do
  for NET in mtn telecel at; do
    curl -s -X POST $SANDBOX/s/telco/$NET -H "x-team-key: <TEAM_KEY>" -H 'content-type: application/json' \
      -d "{\"action\":\"plugin_add\",\"name\":\"MoMo Shield\",\"point\":\"$P\",\"url\":\"https://nomo-backend-9bcg.onrender.com/plugin\",\"ifDown\":\"carry_on\"}"
    echo
  done
done
```

Every answer, with its score and reasons, is visible in the dashboard at `GET /dashboard/network/decisions`, and
in the sandbox on each network's Plug-ins tab.

---

## 3. Testing

### 3.1 Unit tests

```bash
npm test
```

These cover text analysis (fake credit alerts and scam asks), personal-data scrubbing, tactic grouping (same steps, order
and timing) and suggested points (warning before the harmful step, 100 just before money moves).

### 3.2 Automated end-to-end test (40 checks)

[`scripts/e2e.sh`](../scripts/e2e.sh) plays the specification's real scenarios against a running server. It uses
fresh random numbers each run, so it is safe to repeat, even against production.

```bash
# against production
BASE_URL=https://nomo-backend-9bcg.onrender.com ADMIN_EMAIL=... ADMIN_PASSWORD=... bash scripts/e2e.sh

# against your laptop
npm run start:dev
BASE_URL=http://localhost:3000 ADMIN_EMAIL=... ADMIN_PASSWORD=... bash scripts/e2e.sh
```

What it checks:

| # | Scenario | Expected |
| --- | --- | --- |
| 0 | Health, Swagger published | 200, OpenAPI title |
| 1 | Dashboard sign-in; wrong password; no token | token; 401; 401 |
| 2 | **Story A/D.** 3 phones report a number, with a duplicate from one phone | reported → reported → reported → **confirmed** |
| | The phone list has it hashed; the network gets its call and a payment to it | confirmed; `call.connect` **reject**; `payment.authorize` **reject** |
| 3 | **Wrong-transfer scam in the network.** A new-SIM mass texter sends a text, calls, the victim opens MoMo, sends the money back, the money reaches the payee, an "approve to receive" request follows, and the victim cancels | `sms.deliver` **warn**, `call.connect` **warn**, `menu.open` **warn**, `payment.authorize` **delay**, `payment.receive` **reject** (held), `payment.request` **reject**, and the payee becomes **reported** |
| 4 | **Honest activity (stories E/F).** A regular payment, a family call, a known shop's request, a genuine credit | all **allow** |
| 5 | **Fairness.** 2 "I know this person" unblocks, a public appeal, the review queue, appeal upheld, phone list sync, a reason-less status change | under_review, open, in queue, **cleared**, visible to the appellant, hash in `removed`, 400 |
| 6 | **Story G.** "I was scammed" tactic, scrubbed wording, approval rules, library | candidate, `[NUMBER]` instead of digits, 400 without a name, approved, downloadable |
| 7 | **Roles.** Partner sees confirmed numbers only, is refused the review queue, can export; export audited; overview | true, 403, CSV, audited, figures |

The script ends with `Result: 40 passed, 0 failed`, and exits non-zero if any check fails, so it can run in CI.

### 3.3 Real scenarios by hand

The same flows, step by step, as you would demonstrate them. Set `B` and `TOKEN` first (section 2.1).

**Story A: "wrong transfer" scam, as the network sees it.**

```bash
P(){ curl -s -X POST $B/plugin -H 'Content-Type: application/json' -d "{\"point\":\"$1\",\"institution\":\"mtn\",\"data\":$2}"; echo; }
NEW=$(node -e 'console.log(new Date(Date.now()-86400000).toISOString())')
P sms.deliver "{\"from\":\"0551230001\",\"fromType\":\"person\",\"to\":\"0247770001\",\"senderSimRegisteredAt\":\"$NEW\",\"numbersTheSenderTextedToday\":40,\"textsBetweenThemBefore\":0}"
# {"decision":"warn","message":"Unverified sender (new number, texting many people). Money alerts only come from your network."}
P call.connect "{\"from\":\"0551230001\",\"to\":\"0247770001\",\"callerSimRegisteredAt\":\"$NEW\",\"callsBetweenThemBefore\":0,\"numbersTheCallerHasRungToday\":35}"
# {"decision":"warn", ...}
P payment.authorize '{"type":"p2p","channel":"ussd","amount":500,"payer":{"msisdn":"0247770001","balance":520,"onCallWith":"0551230001"},"payee":{"msisdn":"0551230001","walletType":"person"},"paymentsToThisPayeeBefore":0}'
# {"decision":"delay","minutes":15,"message":"Paused for your safety. ..."}
curl -s "$B/dashboard/network/decisions?limit=1" -H "Authorization: Bearer $TOKEN"   # the score and every reason
```

**Story D: a confirmed number calls a new user.** Report the number from three different `deviceId`s with
`POST /app/reports` (section 2.2). The third answer says `"status":"confirmed"`. Then:

```bash
P call.connect '{"from":"<that number>","to":"0201234567","callsBetweenThemBefore":0}'
# {"decision":"reject","message":"Warning: reported for mobile money scams. ..."}
```

Phones see it too: `GET /app/fraud-list` contains its hash with `"status":"confirmed"`.

**Story E/F: honest activity stays quiet.**

```bash
P payment.authorize '{"amount":80,"payer":{"msisdn":"0208880001","balance":900,"onCallWith":null},"payee":{"msisdn":"0209990001"},"paymentsToThisPayeeBefore":6}'
# {"decision":"allow"}
```

**A wrong block is undone.** Two phones send `POST /app/unblocks`, so the number becomes `under_review`. A reviewer
then clears or confirms it with `POST /dashboard/numbers/{id}/status` `{"status":"cleared","reason":"..."}`. The audit
log records who did it.

**Story G: a new tactic is learned.** Send the job-fee sequence from section 2.2. Then, as a reviewer:

```bash
curl -s "$B/dashboard/tactics?status=candidate" -H "Authorization: Bearer $TOKEN"
curl -s -X PATCH $B/dashboard/tactics/<id> -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Job fee after call","messages":{"en":"Scammers using this pattern ask you to send a fee after the call. Do not send money."}}'
curl -s -X POST $B/dashboard/tactics/<id>/review -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"status":"approved","note":"Successful scam report, matches manual reports"}'
curl -s $B/app/tactics          # every phone now downloads it
```

### 3.4 Live in the hackathon sandbox

This is the real-world test. The networks call the deployed backend while simulated customers make calls, send texts
and pay.

1. **Wake the server.** Open `https://nomo-backend-9bcg.onrender.com/` and wait for the welcome text.
2. **Load the simulated country** from the team home page (section 12 of the sandbox docs). This gives about 100,000 labelled
   transactions and real victims for the simulator. Take a save point first.
3. **Plug in** on all three networks and all points listed in section 2.4, with **If the API does not answer** set to *carry on*.
   Press **Send a test** on each. The Plug-ins tab should show `allow`.
4. **Try it on a phone by hand.** Open two test customers' phones in the sandbox (on screen or on a real phone through the QR code).
   - From phone A, call phone B. Then from A, send B a text.
   - On B, dial the wallet code (`*170#` on MTN) and send money to A during the call. Because A is new to B, expect the question
     *"Is someone on the phone telling you to do this?"* with Continue / Cancel.
   - Choose **Cancel**. The `payment.cancelled_after_warning` event reports A to the fraud list. Check it in the dashboard
     (`GET /dashboard/numbers?search=...`).
   - Send money to someone B has paid before: no question.
5. **Run the fraud simulator** (sandbox section 13). The kinds that match this system are listed below. Run them with honest
   activity alongside, to measure false alarms:

   ```bash
   SANDBOX=https://hackathon.innofemme.org/api/w/team-07
   curl -s -X POST $SANDBOX/fraud-simulator -H "x-team-key: <TEAM_KEY>" -H 'content-type: application/json' \
     -d '{"kinds":["reversal_scam","rtp_abuse","fake_promo","relative_impersonation","sim_swap","pin_phishing"],"incidents":40,"ordinary":40}'
   curl -s $SANDBOX/fraud-simulator -H "x-team-key: <TEAM_KEY>"     # is a run going?
   ```

   | Kind | Where we act |
   | --- | --- |
   | `reversal_scam` | `sms.deliver`/`call.connect` warn, then `payment.authorize` delay, then `payment.receive` hold |
   | `rtp_abuse` | `payment.request` reject |
   | `fake_promo`, `relative_impersonation` | New-SIM mass texter as payee, then `payment.authorize` warn/delay |
   | `sim_swap` | Recent SIM swap + new payee + draining the wallet, then `payment.authorize` delay |
   | `pin_phishing` | Stranger on a call + new payee + draining the wallet, then delay |

6. **Read the results** on the sandbox **Fraud console → Fraud API results**. It shows incidents *stopped*, *held before cash-out*
   and *got through*, and honest activity stopped by mistake. Compare with our side:
   `GET /dashboard/overview` (`networkDecisions`) and `GET /dashboard/network/decisions`.
7. **Tune if needed.** Weights and thresholds are all in [`src/shield/risk.config.ts`](../src/shield/risk.config.ts).
   - Too many honest payments paused: raise `payment.delayAt`, or lower `firstPaymentToPayee`.
   - Scams getting through: lower `payment.delayAt`, or raise `counterpartyNewSim` / `counterpartyMassContact`.

   Push, redeploy, and run the simulator again. A warning alone does not always stop a simulated victim. A `delay`,
   or a `reject` at `payment.receive`, stops more.

---

## 4. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| First request takes ~1 minute | The free Render instance was asleep. Open `/` first, or use a paid instance for the demo. |
| Sandbox plug-in log: "no answer within 2000 ms" | Usually the server was asleep. Wake it and retry. The network carried on as normal meanwhile, if that was chosen. |
| Sandbox: "answered warn, but this step accepts: allow, reject" | Shouldn't happen: the backend only answers what each point accepts. Check the point name in the log and report it. |
| `401 Sign in required` | Missing `Authorization: Bearer <token>`, or the token expired (12 h). Sign in again. |
| `403 This needs one of: ...` | Your role can't do this. Partners can only read confirmed numbers, the overview and export. |
| No admin can sign in | `ADMIN_EMAIL` / `ADMIN_PASSWORD` weren't set when the database had no users. Set them and redeploy. They only apply while there are no users. |
| `429 Daily report limit reached` | That `deviceId` sent 20 reports in 24 hours (`MAX_REPORTS_PER_DEVICE_PER_DAY`). |
| A number never becomes confirmed | It needs 3 **different** `deviceId`s within 30 days, and no 2+ unblocks or open appeal. A reviewer-locked status also holds. |
| `400` with a list of messages | Validation failed. The messages name each field. Compare with the schema in `/docs`. |
