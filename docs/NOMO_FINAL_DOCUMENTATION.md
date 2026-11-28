# Nomo (MoMo Fraud Shield): final documentation

**InnoFemme Mobile Money Fraud Hackathon · Track 03: intervention at authorisation**

Nomo stops mobile money scams in the seconds before money moves: when a scammer on the phone gets the victim to read
out a code, approve a prompt or send money. It works in two places at once:

- **On the victim's phone**, as an Android app that works offline.
- **Inside the networks** (MTN, Telecel, AT), as a plug-in in the InnoFemme sandbox.

A shared backend and an oversight dashboard connect them, with humans in charge of every decision that affects all phones.

| Part | Where | Code |
| --- | --- | --- |
| Android app | Victim's phone | `nomo-app` (Kotlin, Jetpack Compose) |
| Backend API | <https://nomo-backend-9bcg.onrender.com> (Swagger at `/docs`) | `nomo-backend` (NestJS, PostgreSQL) |
| Web dashboard | <https://nomo-web-pink.vercel.app> | `nomo-web` (React, Vite) |
| Network plug-in | InnoFemme sandbox, team-07 world | `nomo-backend/src/shield` |

---

## 1. The problem and our answer

Most mobile money fraud is **social engineering**, not hacking. The two scams that cost victims the most both end the same way:

- **"Read me the code."** The scammer starts a transaction or account change on the victim's wallet, so the provider
  sends a one-time code (OTP) or an approval prompt. The scammer then calls with a story and gets the victim to read
  out the code or approve the prompt.
- **"Wrong transfer."** A fake "You have received GHS 500" SMS, then a call begging the victim to "send it back".
  The victim sends their own money, or approves a prompt the caller set up.

In both, **money moves when a code, prompt or transaction reaches the user while a scammer is on the phone.** Nomo
watches for exactly that chain of events, scores it, and steps in:
- it warns at a MEDIUM score;
- it ends the call at a HIGH score;
- it rejects confirmed scam numbers before they ring.

Honest activity, such as paying family or getting a code with no call going on, sees no friction.

**Who bears the friction (Track 03 asks this):** only risky combinations are interrupted. A code with no call nearby is
ignored. A familiar caller, together with a payment the user started themselves, scores LOW. Payments to people the
user has paid before pass without a question.

---

## 2. How detection works: the Scam Chain Score

A scam is a **chain**: **Bait → Caller → Action**. Every event on the phone becomes a chain item with points. The
points come from the backend's `scoring_config`, so they can be tuned without a new app build.

| Stage | Item | Points | Fires when |
| --- | --- | --- | --- |
| Bait | Fake credit alert | 30 | SMS from an ordinary number with an amount and a credit phrase ("you have received GHS…") |
| Bait | Scam SMS | 20 | SMS with a link or a scam phrase (prize, job, loan, urgent, "call", "code", "PIN") |
| Caller | Unknown caller | 10 | The caller is not familiar (hidden callers are always unfamiliar) |
| Caller | Hidden number | 10 | No caller ID (PRIVATE) |
| Caller | Caller linked to the SMS | 20 | The caller sent a bait SMS (or is a number written in it) in the last 30 minutes |
| Caller | Reported number | 20 | The caller's hash is on the shared *reported* list |
| Action | Opened MoMo menu on the call | 40 | `*170#`/`*110#` opened during the call |
| Action | **Code or payment during the call** | **100** | An OTP/transaction SMS from the provider, or a PIN/approval prompt, during the call |
| Action | Code or payment just after the call | 50 | The same, within 5 minutes after an unknown caller hung up |

**Calculation** (it runs on the phone every time an event joins an incident):

```
score = bait (highest one) + caller (sum, capped at 40, 0 if familiar)
      + action (highest one, −40 if the user started it, −40 if the caller is familiar)
      + tactic bonus (20 or 40) + personal adjustment (−20…+20) + shared adjustment (−30…+50)
Hard rule: a code or prompt during a call with an unfamiliar number is at least MEDIUM (50).
LOW < 50 · MEDIUM 50–90 · HIGH > 90 · Confirmed number = rejected before it rings.
```

**Familiar** means any of these:
- the number is in the contacts;
- it's on the verified list (customer care);
- the user tapped "I know this person";
- there's real past contact: 3 or more outgoing calls, 3 or more days with a call over a minute, or 3 or more days with an SMS sent, in the last 90 days.

**Examples** (all are unit tests in the app):

| Situation | Score | Level |
| --- | --- | --- |
| Unknown caller + code during the call | 10 + 100 = **110** | HIGH: call ended |
| Fake alert SMS, then the sender calls | 30 + 10 + 20 = **60** | MEDIUM: spoken warning |
| …and then a prompt arrives | 60 + 100 = **160** | HIGH |
| Familiar caller, user opens MoMo, code arrives | 100 − 40 − 40 = **20** | LOW: nothing |
| Unknown caller, code 2 minutes after the call | 10 + 50 = **60** | MEDIUM |

**Responses** happen once per incident and only upwards:

| Level | During a call | After the call |
| --- | --- | --- |
| MEDIUM | Spoken warning into the call, vibration, a heads-up notification "Possible scam on this call · risk N" | Full-screen warning with the reasons |
| HIGH | Ends the call, blocks the number, alerts the telco, shows the explain screen and plays its voice message | Red STOP screen with its voice message, block, alert |
| Confirmed number | Rejected before it rings, notification "Scam call blocked" | — |

**Privacy by design:**
- Nomo never reads, stores or sends a PIN or a code. It only records that a code arrived.
- SMS text is discarded right after it's classified.
- Phones receive numbers only as hashes: `sha256("MFS-DEMO-2026:" + number)`.
- Tactic wording that a user chooses to share is redacted on the phone first: codes, numbers and amounts are removed.

---

## 3. How numbers become "scam numbers"

**A number is confirmed by community evidence, not by a single phone's score.**

| Event | Result |
| --- | --- |
| 1–2 different phones report it in 30 days | **REPORTED**: +20 for that caller on every phone, not blocked |
| 3+ different phones report it, with fewer than 2 "I know this person" | **CONFIRMED**: blocked on every phone, and by the networks |
| 3+ reports but 2+ "I know this person" | **UNDER_REVIEW**: a human decides |
| A reviewer changes it (a reason is required), or an appeal is upheld | Any status, including **CLEARED** |

**Reports come from:**
- "Yes, this was a scam" on a warning;
- keeping an automatic block for 24 hours;
- "Report a number" (with a typed note for "Something else");
- "I was scammed".

When a number is cleared, phones unblock it on their next sync.

---

## 4. Adaptability: the system learns, with humans in charge

1. **Per number.** As reports arrive, a number's status changes, so its next call scores higher (+20 for reported) or is blocked.
2. **Per scam pattern (shared adjustments).** Every incident has a *signature*, for example `Unknown caller > Code just after the call`.
   - When 3 phones report a missed scam for the same signature, the backend proposes a **+10 correction**.
   - False alarms propose **−10** (HIGH) or **−5** (MEDIUM).
   - A reviewer approves it on the dashboard, and every phone applies it after sync: **60 → 70** in the demo.
3. **Per user (personal adjustments).** "Not a scam" lowers that pattern by 5 on this phone only. "I was scammed" raises it by 10.
4. **Learned tactics.** Users report tactics (how it started, who the scammer posed as, what was claimed, what they asked for).
   - When 3 phones describe the same tactic, or one missed scam is LOW, a **tactic candidate** appears.
   - A reviewer turns it into a tactic: required chain items, a bonus of +20/+40, and a warning message.
   - Phones add the bonus and show the message: **50 → 90** in the demo.

The tactic form groups items by stage (Bait → Caller → Action) and previews when the tactic will fire.

---

## 5. Inside the networks (sandbox plug-in)

Nomo is plugged into **MTN, Telecel and AT at 7 points each**: call about to ring, SMS about to arrive, MoMo menu
opening, payment authorisation, money arriving, payment request (RTP), and events. For each one the network asks
`POST /plugin`. Nomo answers **allow, warn (a question on the screen), delay, or reject** within 2 seconds, using:
- call and payment history (is the payee someone they've paid before?);
- whether the customer is on a call right now, and with whom;
- SIM age, mass-calling or mass-texting signals;
- the same shared number registry the app uses.

**What the plug-in does:**
- **Confirmed scam numbers are rejected** at calls, SMS and payments.
- **"Approve to receive" refund scams are blocked:** approving a request to pay always sends money out.
- **The risky combination gets one question:** a first payment to someone you're on a call with, who has no history with you.
- **Cancellations and complaints report the number** into the shared list.

Every decision is stored with its score and reasons, and shown on the dashboard's **Network** page.

---

## 6. The web dashboard (oversight)

**Roles:**
- **ADMIN** does everything.
- **REVIEWER** sees all data and makes every decision.
- **PARTNER (telco)** has read-only access, sees only alerts about its own customers, and exports only its own network's numbers.

| Page | What it shows |
| --- | --- |
| Overview | Today's calls stopped, warnings, alerts, confirmed numbers, reports, items to review; 14-day chart; top scam patterns |
| Live alerts | HIGH incidents from phones within seconds (masked wallet number, scam number, score, chain, network badges); filter by telco |
| Numbers | Registry with status and **network (MTN / Telecel / AT)**, filters, search; detail with reports (and notes), unblocks, appeals, history; confirm / review / clear with a reason |
| Review queue | Sequence corrections, tactic candidates, appeals, numbers under review |
| Sequences | Every scam pattern, its shared adjustment and outcomes |
| Tactics | Learned tactics, activate or deactivate, bonus |
| Network | Plug-in decisions from MTN, Telecel and AT with score and reasons |
| Telco reports | **Excel report** (summary by network, confirmed numbers, watch list, risk scores, scam patterns in plain words) and CSV, per network |
| Audit log | Every decision, export and sign-in |
| Demo control | Reset; simulate reports, missed scams and false alarms |
| Public appeal page | Anyone can appeal a listing (no sign-in) |

---

## 7. Architecture and technology

```
 Scammer / provider SMS & calls          InnoFemme sandbox (MTN, Telecel, AT)
            │                                   │  POST /plugin (≤ 2 s)
            ▼                                   ▼
 ┌─────────────────────┐   sync (hashes, config, tactics, adjustments)   ┌──────────────────────┐
 │ Android app (Kotlin) │ ◄──────────────────────────────────────────── │ Backend (NestJS)      │
 │ detect · score · act │ ────────────────────────────────────────────► │ rules · registry ·    │
 └─────────────────────┘   responses, reports, outcomes, alerts,        │ learning · plug-in    │
                            tactic reports (outbox, idempotent ids)     └──────────┬───────────┘
                                                                                    │ PostgreSQL (Neon)
                                                         JWT ┌──────────────────────┴─────┐
                                                             │ Web dashboard (React)       │
                                                             └─────────────────────────────┘
```

**Android app:**
- Kotlin, Jetpack Compose, minSdk 29.
- Detection: a `CallScreeningService` (rejects before ringing), a call-state listener, an `SmsReceiver`, and an optional accessibility service for USSD menus and prompts.
- Pipeline: `IncidentManager` → pure `ScoringEngine` (all spec test cases are unit tests) → `ResponseController` (voice, hang-up, block, screens, notifications).
- Storage: Room for the outbox, blocklist, incidents and snapshot; EncryptedSharedPreferences for settings.
- Background: a foreground service and WorkManager, restarted after a reboot.
- Voice: English through text-to-speech; **Twi and Ewe as bundled recordings**, generated with Meta's MMS speech models. Ga is shown as text until a recording is added.
- Theme: light by default, with dark and system options.
- A Home checklist shows any protection that's still off.

**Backend:**
- NestJS 11, TypeORM, PostgreSQL (Neon), deployed on Render.
- Validation with class-validator, Swagger/OpenAPI at `/docs` and `/v1/openapi.yaml`.
- JWT authentication (12 h); device tokens stored as SHA-256 hashes.
- Every request from a phone carries a `client_*_id`, so retries are safe.
- Tests: 23 unit tests and a 61-check end-to-end script (`scripts/e2e.sh`).
- Excel reports built with ExcelJS.

**Dashboard:** React 19, Vite, Tailwind, shadcn/ui, TanStack Query (live polling), Recharts; deployed on Vercel.

**Sandbox tooling:** `scripts/demo-world.mjs` builds a cast of victims, family members and scammers in the sandbox world,
keeps the Nomo statuses in step with it, and can send scam texts and a refund request to pay.

---

## 8. What we achieved (tested)

All of this was tested on a **real Samsung Galaxy A17 (Android 16)** against the live backend:
- A **real call from a confirmed number was rejected** before it rang; the backend logged `REJECTED_CONFIRMED`.
- **Stranger + code during the call → 110 HIGH:** call ended, explain screen, alert live on the dashboard.
- Fake credit alert, then a call → 60 MEDIUM; a reported caller with a code → 130 HIGH; foreign numbers handled.
- An honest code with no call → no false alarm.
- Adaptability (+10 correction → higher score after sync) and learned tactics (bonus and message) work end to end.
- Warnings appear even when the app is closed (notifications and full-screen alerts).
- Plugged into all three sandbox networks; payments to confirmed numbers are rejected; every decision is explained.
- Telco partners get per-network alerts and a branded Excel report.

---

## 9. Demo presentation plan (about 6 minutes)

**Setup:**
- Laptop: dashboard on the projector, signed in as the reviewer.
- Phone: mirrored with scrcpy.
- Sandbox web phone open in a second tab.
- Before you start: **Demo control → Reset demo data**, then **Settings → Sync now** on the phone.

| Time | On stage | What the audience sees |
| --- | --- | --- |
| 0:00 | The problem: "The PIN is safe; the person is the weak point." | Title slide |
| 0:30 | **1. Read me the code:** a stranger calls, then an OTP arrives | Call ends, explain screen, voice in English + Twi, **alert pops up live** |
| 1:30 | **2. Wrong transfer:** fake "GHS 500 received" SMS, then a call | SMS notification, **MEDIUM spoken warning (60)**; a prompt ends the call (160) |
| 2:15 | **3. Honest call:** a familiar number, the user starts their own payment | Nothing happens (score 20). Friction falls only on scams. |
| 2:45 | **4. Shared list:** simulate reports on Demo control | Number turns CONFIRMED; after sync its call is **rejected before it rings** |
| 3:30 | **5. Adaptability:** simulate missed scams, approve the correction | Sequences shows +10; the phone's score goes **60 → 70** |
| 4:15 | **6. Learned tactic:** approve "Job fee after call" | After sync the job-scam SMS + call scores **90** with the tactic warning |
| 5:00 | **7. Networks:** sandbox web phone pays family, then pays the scammer | Honest payment passes; the scam payment is **rejected by the network**; reasons on the Network page |
| 5:30 | **8. Telcos:** Telco reports → Excel | Branded report per network |
| 5:45 | Close: scale and the future | Runs in the network (no install needed) *and* on the phone |

If live telephony fails, every phone scene can run from the app's **Demo mode** (Settings → tap the version 7 times),
or from the recorded demo video.

---

## 10. Future work

- **Native-speaker voice recordings** in Twi, Ga, Ewe and Hausa, and translated screens.
- **USSD and basic phones:** deliver the same protection through the telcos' plug-in, with no smartphone needed.
- **Real telco signals:** SIM-swap, call forwarding and mass-calling feeds; holding funds at cash-out; forwarding alerts to fraud teams.
- **Agent protection:** float and cash-out scams at mobile money agents.
- Device-age rules against fake reporters, and a reviewer reputation system.
- iPhone (limited by iOS) and a WhatsApp/Telegram bait detector.
- A pilot with one telco: measure stopped scams, false alarms and money saved, under Bank of Ghana and Data Protection Act (Act 843) oversight.

---

## 11. Accounts and links (demo only)

| What | Value |
| --- | --- |
| Dashboard | <https://nomo-web-pink.vercel.app> |
| Admin / Reviewer / MTN partner | `admin@demo.momoshield` / `Admin123!` · `reviewer@demo.momoshield` / `Review123!` · `mtn@demo.momoshield` / `Partner123!` |
| API and Swagger | <https://nomo-backend-9bcg.onrender.com/docs> |
| Sandbox cast | `docs/DEMO_WORLD.md` (PINs in `scripts/demo-world.local.json`, git-ignored) |

The seed passwords are public demo credentials. No real customer data is used anywhere.
