# Nomo (MoMo Fraud Shield): Backend

Backend API and database for **Nomo / MoMo Fraud Shield**, built to the *Demo Build Specification*
(Parts A3–A6 and C). An Android app stops mobile money scams on the victim's own phone. This backend shares confirmed
scam numbers, sequence corrections and learned tactics between all phones. A web dashboard lets trusted reviewers
oversee the system.

- **Live API:** <https://nomo-backend-9bcg.onrender.com>, with every spec endpoint under `/v1`
- **Swagger UI:** <https://nomo-backend-9bcg.onrender.com/docs>
- **Contract file:** `GET /v1/openapi.yaml` (also `/v1/openapi.json`)
- **Database schema diagram:** [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md)
- **How to use and test it:** [docs/USAGE_AND_TESTING.md](docs/USAGE_AND_TESTING.md)
- **Demo world (sandbox cast and scenes):** [docs/DEMO_WORLD.md](docs/DEMO_WORLD.md)
- **Hackathon scope, sandbox and phone testing:** [docs/CHALLENGE_SANDBOX_AND_PHONE_TESTING.md](docs/CHALLENGE_SANDBOX_AND_PHONE_TESTING.md)

**Stack:** Node 22, NestJS 11 (Express), TypeORM, PostgreSQL (Neon), class-validator, Swagger/OpenAPI, JWT (HS256), bcrypt.

---

## 1. Architecture

```mermaid
flowchart TB
    Scammer["Scammer phone"] -- "calls, fake SMS" --> App
    Provider["Provider test sender"] -- "test OTP / prompt SMS" --> App
    App["Mobile app (Part B)<br/>detects, scores (Scam Chain Score), responds"]
    App -- "POST responses, reports, unblocks,<br/>outcomes, alerts, tactic-reports" --> API
    API -- "GET /v1/sync<br/>config, lists, tactics, adjustments" --> App
    Web["Web dashboard (Part D)<br/>alerts, review queue, appeals"] -- "approve / reject,<br/>status changes (JWT)" --> API
    API -- "stats, numbers, alerts, review data" --> Web
    Net["MTN / Telecel / AT sandbox<br/>(network plug-in)"] -- "POST /plugin" --> API
    API["Backend API (Part C)<br/>rules of Part A6, sync snapshot, seed"] --- DB[("PostgreSQL<br/>schema mfs")]
```

The phone protects its user on its own, even offline. The backend collects what phones report, applies the server
rules, and serves one versioned **sync snapshot**. The three parts share no code and meet only at the `/v1` API.

---

## 2. What the backend implements

| Area | Endpoints | Rules (Part A6) |
| --- | --- | --- |
| Devices | `POST /v1/devices`, `GET /v1/sync?version=` | Device tokens: 32 random bytes; only SHA-256 stored. The snapshot is cached per `sync_version`. |
| Reports and unblocks | `POST /v1/reports`, `POST /v1/unblocks` | 3+ distinct devices in 30 days → CONFIRMED (fewer than 2 unblockers), else UNDER_REVIEW. 1–2 → REPORTED. UNDER_REVIEW and CLEARED are kept for reviewers. 2+ unblockers → UNDER_REVIEW. |
| Responses and alerts | `POST /v1/responses`, `POST /v1/alerts`, `GET /v1/alerts` | Alerts are shown live. PARTNER users see only their provider's alerts. |
| Adaptability | `POST /v1/outcomes`, `GET /v1/sequences`, `GET /v1/corrections`, `POST /v1/corrections/{id}/approve\|reject` | Votes: MISSED_SCAM +10, FALSE_ALARM_HIGH −10, FALSE_ALARM_MEDIUM −5. 3 devices with unused votes → PENDING correction. Approve → shared adjustment clamped to −30…+50. |
| Learned tactics | `POST /v1/tactic-reports`, `GET /v1/tactic-candidates`, `POST …/approve\|reject`, `GET/POST /v1/tactics`, `PATCH /v1/tactics/{id}` | 3 distinct devices on the same group key, or one LOW missed scam → candidate. Approve → ACTIVE tactic (bonus 20 or 40). |
| Numbers | `GET /v1/numbers`, `GET/PATCH /v1/numbers/{number}` | Reviewer change needs a reason. Written to history and the audit log. |
| Appeals | `POST /v1/appeals` (public), `GET /v1/appeals`, `PATCH /v1/appeals/{id}` | Submit → UNDER_REVIEW (previous status remembered). UPHELD → CLEARED. REJECTED → previous status. |
| Dashboard | `POST /v1/auth/login`, `GET /v1/stats`, `GET /v1/exports/confirmed.csv`, `GET /v1/audit` | JWT, 12 h. Roles ADMIN, REVIEWER, PARTNER. Audit log for every decision, export and login. |
| Demo | `POST /v1/demo/reset`, `/v1/demo/simulate-reports`, `/v1/demo/simulate-outcomes` | Fake devices go through the same code path, so rules fire normally. |
| Network plug-in | `POST /plugin`, `GET /v1/network/decisions` | Answers the sandbox networks within 2 s (allow, warn, delay, reject). Uses the same number registry. |

Conventions (Part A3), applied everywhere:

- snake_case JSON; ISO 8601 UTC timestamps; UUID v4 ids.
- Ghana E.164 numbers (`+233…`). Hidden caller IDs normalise to `PRIVATE`; anything else is rejected with `INVALID_NUMBER`.
- Number hash: `sha256("MFS-DEMO-2026:" + e164)`. The spec's test vectors are unit-tested.
- Idempotency: a repeated `client_*_id` returns the original result with HTTP 200 and changes nothing.
- Errors are always `{ "error": { "code": "…", "message": "…" } }`.

**Additions beyond the spec (non-breaking):**

- `result` columns, so idempotent replays return the exact original body;
- indexes on every lookup;
- pagination on `GET /v1/alerts` and `GET /v1/sequences`;
- `GET /v1/network/decisions`;
- an optional extra admin from `ADMIN_EMAIL`/`ADMIN_PASSWORD`;
- the Postgres schema is configurable (`DB_SCHEMA`).

---

## 3. Project structure

```text
src/
  main.ts                    bootstrap: error shape, 422 validation, CORS, Swagger (/docs, /v1/openapi.yaml)
  app.module.ts              config, TypeORM (PostgreSQL, schema mfs), modules
  common/
    phone.ts                 E.164 normalisation, number_hash, plug-in pseudonyms
    errors.ts                AppError, error-shape filter, validation -> 422
    extract.ts, guards.ts    plug-in helpers
  v1/                        Demo Build Specification API
    entities.ts              tables of Part C2
    enums.ts                 every enum string of Part A3/A5
    rules.ts (+ rules.spec)  pure Part A6 rules, unit-tested
    scoring-config.ts        default scoring_config (Part A5)
    settings.service.ts      sync_version, scoring_config, sync snapshot
    numbers.service.ts       statuses, history, appeals, CSV, status cache
    learning.service.ts      votes, corrections, candidates, tactics, sequences
    auth.ts                  device tokens, JWT login, guards, roles
    stats.service.ts         GET /v1/stats
    seed.service.ts          Part C4 seed (first start and demo reset)
    device.controller.ts     health, devices, sync and every device POST
    dashboard.controller.ts  stats, numbers, alerts, sequences, corrections, candidates, tactics, export, appeals, audit
    public.controller.ts     login, public appeals, demo endpoints
    dto.ts                   validated request DTOs and documented response shapes
  shield/                    network plug-in for the hackathon sandbox (MTN, Telecel, AT)
scripts/e2e.sh               end-to-end test of the whole contract (61 checks)
scripts/demo-world.mjs       builds and drives the sandbox demo world (docs/DEMO_WORLD.md)
docs/                        schema diagram, usage and testing, build guides
```

---

## 4. Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | none | PostgreSQL connection string (Neon) |
| `DB_SCHEMA` | `mfs` | Postgres schema for all tables (created automatically) |
| `DB_SYNCHRONIZE` | none | `true` creates and updates tables from the entities on start |
| `PORT` | `8080` | HTTP port (Render sets its own) |
| `JWT_SECRET` | dev value | Signs dashboard JWTs (HS256, 12 h) |
| `NUMBER_HASH_PEPPER` | `MFS-DEMO-2026` | Pepper for `number_hash`. Must match the mobile app. |
| `CORS_ORIGIN` | any | Comma-separated web dashboard origins |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | none | Optional extra admin, besides the seeded demo users |
| `HASH_SECRET`, `PLUGIN_SECRET`, `DELAY_MINUTES`, `DEFAULT_BLOCK_OPT_IN`, `OFFICIAL_SMS_SENDERS` | | Network plug-in |

**Seeded users** (Part C4; restored by `POST /v1/demo/reset`):

| E-mail | Password | Role |
| --- | --- | --- |
| `admin@demo.momoshield` | `Admin123!` | ADMIN |
| `reviewer@demo.momoshield` | `Review123!` | REVIEWER |
| `mtn@demo.momoshield` | `Partner123!` | PARTNER (MTN) |

These passwords are public in the spec. Use them for the demo only.

---

## 5. Run, test, deploy

```bash
npm install
cp .env.example .env        # set DATABASE_URL (and JWT_SECRET)
npm run start:dev           # http://localhost:8080, seeds on first start; Swagger at /docs

npm test                    # 23 unit tests: normalisation, hash vectors, status rules, corrections, tactic mapping
BASE_URL=http://localhost:8080 bash scripts/e2e.sh   # 61 end-to-end checks (resets the demo data!)
```

**Render.** [`render.yaml`](render.yaml) defines the service:

- Node 22, region Ohio, next to Neon;
- build `npm ci --include=dev && npm run build`, start `npm run start:prod`;
- health check `/v1/health`.

Set `DATABASE_URL` (and optionally `CORS_ORIGIN`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`) in the dashboard. The repo is deployed
from a public Git URL, so press **Manual Deploy → Deploy latest commit** after pushing.
