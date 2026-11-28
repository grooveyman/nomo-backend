# MoMo Shield API

**Spot the scam, warn the user, signal the provider, learn the trick.**

MoMo Shield protects mobile money users from authorised push payment scams, where the real account holder
is tricked into sending money themselves (fake "money received" texts, "send it back", "approve this
prompt", "share the code"). It plugs into the networks at the moments that matter, combines signals into an
explainable risk score, and answers `allow`, `warn`, `delay` or `reject`. The network stays in control: it
applies the answer.

Built with NestJS, TypeORM and PostgreSQL (Neon).

## How it works

| Step | What happens | Where |
| --- | --- | --- |
| 1. Know who's calling | Call and payment history decide whether a caller or payee is a stranger | `call.connect`, `payment.authorize` (`onCallWith`, `paymentsToThisPayeeBefore`) |
| 2. Check the money arrived | "Money received" texts are checked against the official sender ID, real credits (`payment.receive` / `payment.completed`) and the last known balance | `sms.deliver` |
| 3–4. Watch the moment, spot the ask | Scam asks in texts and payment references: send back, share code, approve prompt, unblock fee, prize | `sms.deliver`, `payment.request`, `menu.open` |
| 5. Combine signals | Weighted, explainable score. No single signal reaches a threshold alone | `src/shield/risk.config.ts` |
| 6–8. Warn, signal, let the user decide | `warn` carries the question *"Is someone on the phone telling you to do this?"* (Continue / Cancel); `delay` is the pause; `reject` for confirmed scam numbers | plug-in answers |
| 9. Report with consent | Only the scam pattern and the scammer's number are stored; reporters are counted by one-way hash | `POST /reports` |
| 10. Learn new tricks | Reports are grouped into patterns by scam type, channel and ask; an analyst approves them | `/intel/patterns` |
| 11. Update everyone | Flagged/blocked numbers, wallets and approved patterns, for every network and app | `GET /intel/feed` |
| 12. Keep improving | Warning outcomes, complaints and "this warning was wrong" feedback; false alarms mark the pair as trusted | events + `POST /feedback` |

### Privacy

- Customer numbers are never stored in clear text, only as HMAC pseudonyms (`HASH_SECRET`).
- Report text is scrubbed of phone numbers and e-mail addresses before storage.
- Nothing is stored from a report without `consent: true`.
- Wrongly flagged numbers can be cleared by an analyst (`level: "cleared"`), which also resets their report count.

## API

### Network plug-in

```
POST /plugin/:hook          e.g. /plugin/payment.authorize
POST /plugin                hook name in the body (hook / event / type)
```

Decision hooks: `call.connect`, `sms.deliver`, `payment.authorize`, `payment.request`, `menu.open`.
Events: `payment.receive`, `payment.completed`, `payment.warning_shown`, `payment.cancelled_after_warning`,
`complaint.opened`, `call.ended`.

Answer:

```json
{
  "decision": "delay",
  "message": "Paused for your safety. Is someone on the phone telling you to do this? ...",
  "delayMinutes": 15,
  "score": 100,
  "reasons": ["+25 on a call with someone they have no history with", "+30 received an unverified \"money received\" text in the last 30 min", "..."],
  "decisionId": "..."
}
```

Field names are read tolerantly (see `src/common/extract.ts`); adjust the key lists there to match the
sandbox's exact payloads.

### Customers, analysts and metrics

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/reports` | Consented scam report |
| POST | `/feedback` | `{ decisionId, verdict: "false_alarm" \| "was_scam" }` |
| POST | `/preferences` | `{ msisdn, blockOptIn }` |
| GET | `/intel/feed?since=ISO` | Updates for networks and apps |
| GET | `/intel/patterns?status=candidate` | Analyst queue (admin) |
| POST | `/intel/patterns/:id/approve` / `reject` | Analyst review (admin) |
| GET / POST | `/intel/watchlist` | List, flag, block or clear numbers and wallets (admin) |
| GET | `/decisions?limit=50` | Recent decisions with reasons (admin) |
| GET | `/stats` | Interventions, outcomes and false-alarm rate |

Admin endpoints need the `x-api-key` header when `ADMIN_API_KEY` is set.

## Run locally

```bash
npm install
cp .env.example .env   # set DATABASE_URL, and DB_SYNCHRONIZE=true for first run
npm run start:dev
npm test
```

## Deploy on Render

`render.yaml` defines the web service. Set `DATABASE_URL` (and optionally `ADMIN_API_KEY`, `PLUGIN_SECRET`) in
the Render dashboard, then point each network's plug-in in the sandbox at `https://<your-service>.onrender.com/plugin`.
