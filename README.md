# MoMo Fraud Shield: Backend

**Spot the scam, warn the user, signal the provider, learn the trick.**

Backend for MoMo Fraud Shield, a system that stops mobile money social-engineering scams (fake "money
received" texts, "send it back", "read me the code", "approve this prompt") in the seconds before money moves,
and shares confirmed scam numbers so the next person is protected too.

- **Live API:** <https://nomo-backend-9bcg.onrender.com>
- **Interactive API docs (Swagger):** <https://nomo-backend-9bcg.onrender.com/docs>
- **OpenAPI JSON** (for client generation): <https://nomo-backend-9bcg.onrender.com/docs/openapi.json>
- **How to use and test it end to end:** [docs/USAGE_AND_TESTING.md](docs/USAGE_AND_TESTING.md)
- **Challenge scope, sandbox, and testing with your phone:** [docs/CHALLENGE_SANDBOX_AND_PHONE_TESTING.md](docs/CHALLENGE_SANDBOX_AND_PHONE_TESTING.md)
- **Database schema diagram:** [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md)

Built with NestJS 11, TypeORM, PostgreSQL (Neon) and Swagger/OpenAPI, for the InnoFemme Mobile Money Fraud Hackathon (Nov 2026).

---

## 1. What the backend does

The backend serves four clients:

```mermaid
flowchart LR
    subgraph Phone["Android app (on the victim's phone)"]
        A1[Detects scams offline:<br/>SMS + call + code/prompt]
    end
    subgraph Networks["MTN / Telecel / AT (sandbox)"]
        N1[Plug-in points:<br/>call.connect, sms.deliver,<br/>payment.authorize, ...]
    end
    subgraph Web["Web"]
        D1[Oversight dashboard<br/>admin / reviewer / partner]
        P1[Public appeal page]
    end

    A1 -- "reports, unblocks,<br/>tactics, counts" --> API
    API -- "hashed fraud list,<br/>tactic library" --> A1
    N1 -- "POST /plugin<br/>(2 s deadline)" --> API
    API -- "allow / warn /<br/>delay / reject" --> N1
    D1 -- "JWT" --> API
    P1 --> API

    subgraph API["NestJS API"]
        R[Risk engine<br/>in-memory context]
        L[Shared fraud list<br/>statuses + rules]
        T[Tactic learning]
        AU[Auth, roles, audit]
    end
    API --- DB[(PostgreSQL / Neon)]
```

| Client | What it does with the backend | Auth |
| --- | --- | --- |
| **Android app** | Sends scam reports, "I know this person" unblocks, scam tactics and activity counts. Downloads the hashed fraud list and the tactic library. | None. Each phone uses an anonymous `deviceId`, stored only as a hash. |
| **Networks (sandbox plug-in)** | MTN, Telecel and AT call `POST /plugin` at each plug-in point. The backend answers `allow`, `warn`, `delay` or `reject` within 2 seconds. | Optional `x-plugin-secret` header. |
| **Oversight dashboard** | Reviewers manage the fraud list, review queue, appeals, tactics, export and audit log. Partners (telcos, CSA) see confirmed numbers and statistics. | JWT bearer token, with admin, reviewer and partner roles. |
| **Public appeal page** | Anyone can ask for a wrongly listed number to be reviewed, then check the outcome. | None. |

The phone never waits for the backend to protect its user. The backend decides which numbers and tactics go on
the shared lists, and acts inside the networks through the plug-in.

---

## 2. Core logic

### 2.1 The shared fraud list

Reports come from phones (`detection`, `manual`, `auto_24h`) and from the networks: a customer who cancels after
a warning, or a complaint to customer care. Each reporter is counted once per number.

```mermaid
stateDiagram-v2
    [*] --> reported: first report
    reported --> confirmed: 3+ different phones within 30 days
    reported --> under_review: 2+ "I know this person" or an appeal
    confirmed --> under_review: 2+ unblocks or an appeal
    under_review --> confirmed: reviewer (reason required)
    under_review --> cleared: reviewer / appeal upheld
    confirmed --> cleared: reviewer / appeal upheld
    reported --> cleared: all reports older than 90 days
    cleared --> reported: new reports after clearing
```

| Status | Effect on phones | Effect in the networks |
| --- | --- | --- |
| `reported` | +20 risk points when it calls | +40 risk points on calls, texts and payments to it |
| `confirmed` | Call rejected before it rings | Calls and texts rejected (unless the customer opted out); payments to it rejected; money into it held |
| `under_review` | Treated like `reported`, never auto-blocked | Treated like `reported` |
| `cleared` | Removed from the list | No effect |

Fairness rules:

- Reports expire after 90 days.
- Each phone can send at most 20 reports a day.
- A reviewer's `confirmed` or `under_review` decision holds until a reviewer changes it.
- `cleared` resets the count, so only reports made after the clearing count.
- Every status change is written to `status_changes`, and reviewer actions also go to `audit_log`.

Phones receive the list as `sha256(LIST_HASH_SALT + ":" + normalisedNumber)`. They can check an incoming number
without being able to read the list. Syncs are incremental (`?since=`) and include the `removed` hashes.

### 2.2 The network plug-in (risk engine)

Each network posts the sandbox envelope `{ point, institution, world, at, data }` to `POST /plugin`. The
risk engine ([`src/shield/risk.service.ts`](src/shield/risk.service.ts)) adds weighted, explainable signals.
Every point is logged with a reason. No single signal reaches a threshold on its own, except a confirmed number.

| Point | Main signals | Answers |
| --- | --- | --- |
| `call.connect` | Caller on a SIM registered under 7 days ago; number of people the caller rang today; first call between the two; caller on the list | `warn` at 50 (label on the incoming call screen); `reject` if confirmed |
| `sms.deliver` | The same for the sender. Person-to-person texts arrive **without their words**, so only metadata counts. Business bulk texts are also read for fake credit alerts and scam asks. | `warn` at 50 (label on the text); `reject` at 90 or if confirmed |
| `menu.open` | Opening MoMo during a call with a suspicious new number | `warn` at 45 |
| `payment.authorize` | On a call with a stranger; paying the person on the call; payee's new SIM or mass contact; payee contacted the payer for the first time in the last hour; first payment to this payee; SIM swapped in the last 72 h; payment drains 80%+ of the balance; trusted pair (−60) | `warn` at 45; `delay` (15 min) at 70; `reject` if confirmed. After a delay (`afterDelay`) it steps down to `warn`, unless the score is 95+. |
| `payment.receive` | Payee on the list; the payer's side scored the payment 70+; new wallet paid by many different people | `reject` at 80, which holds the money before cash-out |
| `payment.request` | Requester is a personal wallet, new, never paid before, on a call with the customer, or on a risky line; "approve to receive" wording | `reject` at 60 (this point accepts only allow/reject) |
| `events` | `payment.completed`, `payment.cancelled_after_warning` (counts as a report against the payee), `complaint.opened` (counts as a provider report) | Ignored by the network |

Example answer, with the reasons the engine logged:

```text
payment.authorize -> delay (100)
  +15 first payment to this payee
  +20 on a call with someone they have no history with
  +15 paying the person on the call
  +25 payee is on a SIM registered 1.0 days ago
  +20 payee contacted 40 people today
  +20 payee called or texted the payer for the first time in the last hour
```

**Performance.** Networks wait at most 2 seconds. Call/text context, number profiles, relationship history and
the fraud-list status cache are held in memory ([`context.service.ts`](src/shield/context.service.ts) and
[`intel.service.ts`](src/shield/intel.service.ts)), so the hot path makes no database round-trips. Decisions are
written asynchronously after the answer is sent. Only durable facts (trusted pairs, opt-ins) are persisted.

### 2.3 Learning scam tactics

1. Phones send step sequences:
   - after a stopped scam (`stopped`);
   - from "I was scammed" (`successful`);
   - or from "Report a scam tactic" (`manual`).

   A step is a type plus a few labels and the gap in seconds, such as `sms_received{category: job} → call{callerType: linked_sms} → app_action{transfer_opened}`. It never contains text or codes.
2. Sequences with the same steps, in the same order, with similar timing are grouped by a signature ([`tactic-rules.ts`](src/shield/tactic-rules.ts)).
3. A group becomes a **candidate** when 3 different phones report it within 30 days, or straight away for one successful scam.
4. The backend **suggests points**: the score passes 60 before the harmful step and reaches 100 just before money moves.
5. A reviewer names the tactic, writes the warning in each language, adjusts the points and approves it. No tactic reaches phones without approval.
6. Phones download approved tactics from `GET /app/tactics`. They report `tactic_fired` and `tactic_false_alarm`, and tactics with many false alarms can be weakened or switched off.

### 2.4 Privacy

- Phones never send message text, codes, PINs or the user's own number.
- Device IDs and customer numbers are stored as HMAC pseudonyms (`HASH_SECRET`).
- Free text that users or providers choose to share is scrubbed of numbers, codes, amounts and names before it is stored.
- Dashboard passwords are hashed with scrypt. Tokens are JWTs signed with `JWT_SECRET`, valid for 12 hours.
- Partners see only confirmed numbers.

---

## 3. Project structure

```text
src/
  main.ts                    bootstrap, validation, CORS, Swagger (/docs)
  app.module.ts              config + TypeORM (Neon) + modules
  common/
    phone.ts                 number normalisation (0241234567 -> 233241234567), HMAC pseudonyms
    extract.ts               tolerant field reading
    guards.ts                optional plug-in secret
  auth/                      dashboard sign-in, users, roles, audit log
    auth.service.ts          scrypt passwords, JWT, first-admin bootstrap
    auth.guard.ts            DashboardAuthGuard + @Roles() + @CurrentUser()
    audit.service.ts
  shield/
    entities.ts              all tables (see docs/DATABASE_SCHEMA.md)
    plugin.controller.ts     POST /plugin (networks)
    plugin.service.ts        envelope handling, async decision log, events -> reports
    risk.service.ts          scoring per plug-in point
    risk.config.ts           every weight, threshold and customer message
    context.service.ts       in-memory live context (calls, texts, profiles, pairs)
    intel.service.ts         fraud list: reports, statuses, appeals, hashed list, status cache
    tactic-rules.ts          tactic signature + suggested points (pure)
    tactics.service.ts       tactic collection, candidates, review, library
    app-api.controller.ts    /app/* (Android app)
    appeals.controller.ts    /appeals (public)
    dashboard.controller.ts  /dashboard/* (oversight dashboard)
    dashboard.service.ts     overview, search, review queue, CSV export
    shield.dto.ts            request/response DTOs (Swagger + validation)
    sms-analyzer.ts          text analysis for business texts and payment references
scripts/e2e.sh               end-to-end scenario test (40 checks)
docs/                        usage + testing guide, schema diagram
```

---

## 4. Configuration

Copy `.env.example` to `.env`. The main variables:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (Neon) |
| `DB_SYNCHRONIZE` | `true` creates and updates tables from the entities (used for the hackathon) |
| `HASH_SECRET` | HMAC key for pseudonyms. Keep it stable: changing it breaks links to existing data. |
| `JWT_SECRET` | Signs dashboard tokens |
| `LIST_HASH_SALT` | Salt phones use to hash fraud-list numbers (served by `GET /app/config`) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | First dashboard admin, created once when there are no users |
| `PLUGIN_SECRET` | Optional: required `x-plugin-secret` on `/plugin` |
| `DEFAULT_BLOCK_OPT_IN` | Reject confirmed scam numbers at `call.connect` by default |
| `DELAY_MINUTES` | Length of the `delay` pause (default 15) |
| `CONFIRM_REPORTERS`, `DISPUTE_UNBLOCKS`, `MAX_REPORTS_PER_DEVICE_PER_DAY`, `TACTIC_CANDIDATE_PHONES` | List and tactic rules (spec defaults 3, 2, 20, 3) |

Risk weights, thresholds and the messages customers see are in [`src/shield/risk.config.ts`](src/shield/risk.config.ts).

---

## 5. Run, test, deploy

```bash
npm install
cp .env.example .env          # fill DATABASE_URL, secrets, ADMIN_EMAIL/ADMIN_PASSWORD
npm run start:dev             # http://localhost:3000, docs at /docs

npm test                      # unit tests (text analysis, tactic grouping and points)
BASE_URL=http://localhost:3000 ADMIN_EMAIL=... ADMIN_PASSWORD=... bash scripts/e2e.sh   # 40 end-to-end checks
```

**Render.** The service is defined in [`render.yaml`](render.yaml): Node 22, build `npm ci --include=dev && npm run build`,
start `npm run start:prod`, region Ohio (next to the Neon database). In the Render dashboard set `DATABASE_URL`,
`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `JWT_SECRET` and `HASH_SECRET`. The repo is deployed as a public Git repository,
so trigger **Manual Deploy → Deploy latest commit** after pushing.

Full walkthroughs, including connecting the sandbox networks and running the fraud simulator, are in
[docs/USAGE_AND_TESTING.md](docs/USAGE_AND_TESTING.md).
