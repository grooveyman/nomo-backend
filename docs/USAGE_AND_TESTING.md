# Using and testing the Nomo backend

How to call the backend from each client, and how to test it end to end, from automated checks to the live demo.

- **Base URL:** `https://nomo-backend-9bcg.onrender.com` (local: `http://localhost:8080`)
- **Swagger UI:** `/docs`. Every endpoint, with request and response shapes and **Try it out**.
- **Contract:** `/v1/openapi.yaml`

> The free Render instance sleeps after 15 idle minutes, and the first request can take about a minute. Call
> `GET /v1/health` before a demo.

---

## 1. Conventions you must follow

| Rule | Detail |
| --- | --- |
| Paths | Everything under `/v1` |
| JSON | UTF-8, **snake_case** keys |
| Time | ISO 8601 UTC with `Z`, e.g. `2026-11-28T10:06:00Z` |
| Numbers | Any Ghana format in requests; stored and returned as E.164 `+233241234567`. Invalid → `422 INVALID_NUMBER`. |
| Client ids | Every phone-created record has a `client_*_id` (UUID v4). Re-sending it returns the original result with **HTTP 200** and changes nothing. |
| Lists | `?page=1&page_size=50` (max 200) → `{ "items": [...], "total": 123 }` |
| Errors | `{ "error": { "code": "INVALID_NUMBER", "message": "…" } }` with 400 / 401 / 403 / 404 / 409 / 422 |
| `{number}` in paths | URL-encoded E.164, e.g. `/v1/numbers/%2B233241234567` |

## 2. Authentication

**Phone.** Call `POST /v1/devices` once and keep the token. Send it as `Authorization: Bearer <device_token>`.

```bash
B=https://nomo-backend-9bcg.onrender.com
curl -s -X POST $B/v1/devices -H 'Content-Type: application/json' -d '{"app_version":"0.1.0","language":"en","provider":"MTN"}'
# {"device_id":"…","device_token":"…"}
```

**Dashboard.** Sign in and send `Authorization: Bearer <jwt>`. The token lasts 12 hours.

```bash
curl -s -X POST $B/v1/auth/login -H 'Content-Type: application/json' -d '{"email":"reviewer@demo.momoshield","password":"Review123!"}'
# {"token":"…","user":{"user_id":"…","name":"Ama Reviewer","role":"REVIEWER","provider":null,…}}
```

| Role | Can |
| --- | --- |
| ADMIN | Everything, including `GET /v1/audit` and `/v1/demo/*` |
| REVIEWER | All reads, and every decision (numbers, corrections, candidates, tactics, appeals) |
| PARTNER | Reads only (alerts limited to their provider). Any write → `403 FORBIDDEN`. |

## 3. The mobile app's calls

| When | Call |
| --- | --- |
| Start, every 15 min, "Sync now" | `GET /v1/sync?version=<stored>`. Unchanged → `{ "version": n, "changed": false }`; otherwise the full snapshot (`scoring_config`, `lists.confirmed/reported/verified`, `tactics`, `sequence_adjustments`). |
| Each MEDIUM or HIGH response | `POST /v1/responses` |
| HIGH | `POST /v1/alerts` |
| "Yes, this was a scam", 24 h block kept, "Report a number" | `POST /v1/reports` → `{ number_status, distinct_reporters }` |
| "I know this person" or Unblock | `POST /v1/unblocks` → `{ number_status }` (`null` if the number was never reported) |
| Any outcome (real scam, false alarm, missed scam, likely honest) | `POST /v1/outcomes` → `{ accepted, correction_created }` |
| "Report a scam tactic" | `POST /v1/tactic-reports` |

Phones compare `number_hash = sha256("MFS-DEMO-2026:" + e164)` with the synced lists. The test vectors:

- `+233241234567` → `e62025cd03c067948e37e06df7ead6576892ce0f7ac592f48b81ba3eaab28fea`
- `+233551112222` → `762db6cec1170cd3febb968869ead7a9c4926a4649e924d7cfe2bcc77dae7291`

## 4. The web dashboard's calls

| Page | Calls |
| --- | --- |
| Overview | `GET /v1/stats` (every 10 s) |
| Live alerts | `GET /v1/alerts?since=<last received_at>` (every 3 s) |
| Numbers | `GET /v1/numbers?status=&q=`, `GET /v1/numbers/{number}`, `PATCH /v1/numbers/{number}` `{status, reason}` |
| Review queue | `GET /v1/numbers?status=UNDER_REVIEW`, `GET /v1/corrections?status=PENDING` + approve/reject, `GET /v1/tactic-candidates?status=OPEN` + approve/reject, `GET /v1/appeals?status=OPEN` + `PATCH /v1/appeals/{id}` |
| Sequences | `GET /v1/sequences` |
| Tactics | `GET /v1/tactics`, `POST /v1/tactics`, `PATCH /v1/tactics/{id}` |
| Exports | `GET /v1/exports/confirmed.csv` |
| Audit | `GET /v1/audit` (ADMIN) |
| Demo | `POST /v1/demo/reset`, `/v1/demo/simulate-reports`, `/v1/demo/simulate-outcomes` (ADMIN) |
| Public appeal page | `POST /v1/appeals` (no sign-in) |

Full page-by-page instructions are in the web dashboard build guide (`docs/Nomo_Web_Dashboard_Build_Guide.*`).

---

## 5. Testing

### 5.1 Unit tests

```bash
npm test
```

22 tests:

- Part A3: normalisation and the hash test vectors;
- Part A6: number status rules, sync lists, correction votes and clamping, tactic group keys, summaries and suggested items;
- text analysis for the network plug-in.

### 5.2 End-to-end (61 checks)

```bash
BASE_URL=https://nomo-backend-9bcg.onrender.com bash scripts/e2e.sh
```

> It starts and ends with `POST /v1/demo/reset`, so it **replaces the demo data** on that server.

It checks:

- the seed;
- registration and sync;
- three reports confirming `+233241234567`, with its hash in the next sync at a higher version (C5);
- idempotency and the error shapes;
- unblocks moving a number to UNDER_REVIEW;
- responses, alerts and partner scoping;
- 3 simulated missed scams → a PENDING +10 correction → approved → the adjustment in sync (C5);
- approving the seeded tactic candidate, so the tactic appears in sync, and switching it off;
- the appeal flow, reviewer changes, history and the audit log;
- the network plug-in.

The run ends with `Result: 61 passed, 0 failed`.

### 5.3 The demo checks by hand (Part E2)

```bash
TOKEN=$(curl -s -X POST $B/v1/auth/login -H 'Content-Type: application/json' -d '{"email":"admin@demo.momoshield","password":"Admin123!"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
H="Authorization: Bearer $TOKEN"

curl -s -X POST $B/v1/demo/reset -H "$H"                                     # seed state, sync_version 1
curl -s -X POST $B/v1/demo/simulate-reports -H "$H" -H 'Content-Type: application/json' \
  -d '{"number":"+233241234567","count":3}'                                  # -> CONFIRMED
curl -s -X POST $B/v1/demo/simulate-outcomes -H "$H" -H 'Content-Type: application/json' \
  -d '{"signature":"CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL","items":["CALLER_UNFAMILIAR","ACTION_AUTH_AFTER_CALL"],"modifiers":[],"level":"LOW","outcome":"MISSED_SCAM","label_source":"I_WAS_SCAMMED","count":3}'
curl -s "$B/v1/corrections?status=PENDING" -H "$H"                           # approve it:
curl -s -X POST $B/v1/corrections/<correction_id>/approve -H "$H" -H 'Content-Type: application/json' -d '{}'
curl -s "$B/v1/tactic-candidates?status=OPEN" -H "$H"                        # approve the seeded one:
curl -s -X POST $B/v1/tactic-candidates/<candidate_id>/approve -H "$H" -H 'Content-Type: application/json' \
  -d '{"name":"Job fee after call","required_items":["BAIT_SMISHING","CALLER_LINKED_BAIT"],"bonus":40,"messages":{"en":"Scammers using this pattern ask you to send a fee after the call. Do not send money."}}'
```

After each step, a phone that runs **Sync now** gets the new version: the confirmed hash, the `+10` adjustment and the
tactic.

### 5.4 Network plug-in (sandbox)

The sandbox networks call `POST /plugin` (see [CHALLENGE_SANDBOX_AND_PHONE_TESTING.md](CHALLENGE_SANDBOX_AND_PHONE_TESTING.md)).
Their answers, with scores and reasons, are at `GET /v1/network/decisions` (ADMIN or REVIEWER). Confirmed numbers on the
shared list are rejected by the networks too.

---

## 6. Troubleshooting

| Symptom | Fix |
| --- | --- |
| First request is slow | Render was asleep. Call `/v1/health` first. |
| `401 UNAUTHORIZED` on a device call | Missing or unknown device token. Register again with `POST /v1/devices` (tokens are cleared by `/v1/demo/reset`). |
| `401` on the dashboard | JWT missing or expired (12 h). Sign in again. |
| `403 FORBIDDEN` | PARTNER on a write, or a non-ADMIN on `/v1/audit` or `/v1/demo/*` |
| `422 VALIDATION_ERROR` | The message lists every invalid field. Check the enum strings in Part A3/A5. |
| `422 INVALID_NUMBER` | The number isn't a Ghana number (`0XXXXXXXXX`, `233XXXXXXXXX` or `+233XXXXXXXXX`) |
| `409` | That appeal, correction or candidate has already been decided |
| Phone never sees a change | Send the stored `version`. A changed snapshot comes back only when `sync_version` increased. |
