# Challenge, sandbox and phone testing: summary

A short guide for the team: what the hackathon asks for, how the sandbox works, how MoMo Fraud Shield fits in, and
how to test it with your own phone. It also lists what you can and can't do.

---

## 1. The challenge in one page

**Event:** InnoFemme Mobile Money Fraud Hackathon, 26–28 Nov 2026, KNUST, Kumasi.
**Submission:** Saturday 28 November, **11:30**. No late submissions.

**The problem.** Most mobile money fraud isn't hacking. It's **social engineering**: people are persuaded,
pressured or tricked into sending money, sharing a PIN or code, or approving something they don't understand. Every
scam passes through four stages:

| Stage | What happens | Track |
| --- | --- | --- |
| 1. Set-up | Fraudsters get numbers and SIMs, prepare scripts and fake messages | 01 Detection, 04 Community |
| 2. Contact | A call, SMS or post tells a false story | 02 Education, 01 Detection |
| 3. **Authorisation** | A PIN, code, approval prompt or cash hand-over moves the money | **03 Intervention at authorisation** |
| 4. Aftermath | Loss, silence, reporting; the same trick reaches the next person | 04 Community, 01 Detection |

**Our track: Track 03, intervention at authorisation.** The question is *"How might we stop a fraudulent payment at the moment
someone authorises it?"* MoMo Fraud Shield acts in the seconds before money moves: on the phone (end the call when a code
or prompt arrives) and inside the networks (warn, pause or hold the payment). It also draws on Track 01 (signals such as
new SIMs and mass-calling) and Track 04 (the shared fraud list), but we submit under **one** track, as the rules require.

**Rules for every track:**
- One track per team.
- The solution must be **demonstrable**, live or on video.
- An awareness campaign or policy proposal on its own is not eligible.
- **No real customer data.** Use the sandbox and simulated data.
- Follow the Data Protection Act, 2012 (Act 843). Get consent before testing with, recording or photographing anyone.
- **Never ask anyone for a real PIN, code or account detail.** That includes testers.
- Don't name, shame or publish details of individuals.

**Judging (draft):**

| Points | Criterion | How we answer it |
| --- | --- | --- |
| 25 | Does it actually fight the scam? | Fraud simulator results: incidents stopped and held before cash-out |
| 20 | Built for the people who need it | Plain-language warnings on USSD-sized screens; works offline on the phone; English and Twi in the spec |
| 15 | A new angle | "A code or prompt during a call with a stranger" as the main rule, plus a shared list and learned tactics |
| 15 | Actually works | Live deployment; 40/40 end-to-end checks; plugged into all three networks |
| 15 | Could it reach 100,000 people? | Runs inside the networks (no install needed) and as an app; hashed list syncs to any number of phones |
| 10 | Will it last? | Reviewers, appeals, audit log, expiry of old reports, and tactics that adapt as scripts change |

**Track 03, what a strong response shows:** the exact moment and type of authorisation, a working demo (sandbox, prototype
or role-play), attention to basic phones, USSD and agents, and **a clear view of the friction added and who bears it**.
Our answer: honest payments to people you've paid before see nothing. Only risky combinations get one question
(*"Is someone on the phone telling you to do this?"*) or a 15-minute pause.

---

## 2. The sandbox in one page

A working copy of Ghana's mobile money system, built by InnoFemme. **Each team has its own copy, called a "world".** Nothing
touches real money or real people, and nothing you do reaches another team.

| What's in it | What it does |
| --- | --- |
| **NIA** | Issues Ghana Cards (identity) |
| **MTN, Telecel, AT** | SIMs and wallets: MTN MoMo (`*170#`), Telecel Cash (`*110#`), AT Money (`*110#`) |
| **Agents and merchants** | Cash in/out, payments |
| **Banks and the national switch** | Bank transfers and payments between networks |
| **Bank of Ghana and NCA** | Wallet limits and SIM rules |
| **Phones** | Every registered number works as a phone: dial codes, send money, texts, calls. On screen, or on **your own phone through a QR code**. |
| **Fraud console** | Plays fraud incidents against what you built and scores the results |
| **Assistant** | Do things in plain words, e.g. "create two test customers on MTN" |

**How our backend plugs in.** At each step (a call about to ring, a text about to arrive, a payment about to go through), the
network sends our API a question. It waits up to **2 seconds** and does what we answer: `allow`, `warn`, `delay` or `reject`.
We are plugged into MTN, Telecel and AT at 7 points each (see [USAGE_AND_TESTING.md](USAGE_AND_TESTING.md#24-networks-sandbox-plug-in)).

**The simulated country.** You can load thousands of people, wallets and agents with three months of history: 100,023
transactions, 22% of them fraud of ten kinds. The fraud simulator needs it, because it uses these people as victims.

**The fraud simulator** plays scams live through the sandbox and reports, per run:
- **stopped**: the victim lost nothing;
- **held before cash-out**: the money left, but was blocked before withdrawal;
- **got through**: the money was withdrawn;
- and how much **honest activity** was stopped by mistake.

> A warning doesn't stop an incident on its own. Simulated victims heed it only some of the time, and fraudsters never do.
> A `delay`, or a `reject` at `payment.receive`, stops more.

---

## 3. Test it with your mobile phone

Your phone becomes a **sandbox customer's phone** (a web phone in the browser). You'll see MoMo Shield's warnings exactly where a
real customer would: on the USSD menu, on the incoming-call screen, and as a label on a text.

### 3.1 One-time set-up (on the laptop)

1. Open the team link from the team card (link or QR). The consoles stay on the laptop.
2. **Wake our backend:** open <https://nomo-backend-9bcg.onrender.com/> and wait for the welcome text. If it's asleep, the
   networks *carry on as normal* without us.
3. On the team home page, choose a network and press **Create a test customer**, **twice** (for example both on MTN). Each gets a
   number, a wallet with GHS 500 and a **PIN shown only once**. Write it down. These are test PINs, not real ones.
   - **Customer A** plays the scammer, and **customer B** the victim.
4. *(Optional, for the fraud simulator)* take a save point, then press **Load the simulated country**. This replaces the
   world, so create the test customers after it.

### 3.2 Turn your phone into customer B's phone

On the home page, scan **customer B's phone QR code** with your phone's camera. Your phone now works as B's phone, and the
laptop keeps the consoles. Your phone needs internet access. Open A's phone on the laptop (**Open this phone**) or on a
teammate's phone.

### 3.3 Scenarios to try

| # | What you do | What you should see on your phone (B) | Why |
| --- | --- | --- | --- |
| 1 | **Honest payment.** Send GHS 5 from B to A once, and confirm with B's PIN. Then send again. | First time: possibly the question *"Is someone on the phone telling you to do this?"* if a call is going on. Without a call: no friction. Second time: nothing. | Paying someone you've paid before is never interrupted. |
| 2 | **Wrong-transfer scam.** From A: text B ("I sent you money by mistake"), then **call** B. While the call is on, B dials `*170#` and sends money to A. | Warning on the call screen and/or a label on the text if A looks like a fraud line. When B opens MoMo or pays during the call: *"Is someone on the phone telling you to do this?"* with **1) Continue 2) Cancel**. | Stranger on the call + paying that caller + first payment = risky combination. |
| 3 | **Cancel after the warning.** In scenario 2, choose **Cancel**. | The payment doesn't go. | The network tells us B cancelled, and A is **reported** on the shared list (see it in the dashboard). |
| 4 | **"Approve to receive" (RTP).** A, as a business or agent, sends B a request to pay. B checks the approvals menu (MTN: `*170#` → 4 *Allow Cash Out*; Telecel/AT: `*110#` → My Wallet → My Approvals). | A request from a new personal wallet during a call, or with "refund"/"receive" wording, is **blocked** before it reaches B. A known shop's request goes through. | `payment.request` only accepts allow or reject, so risky requests are stopped. |
| 5 | **Confirmed scam number.** Make A confirmed (3 different devices report it: `POST /v1/reports`, or `POST /v1/demo/simulate-reports` from the dashboard). Then A calls B, or B tries to pay A. | The call is **rejected**, or the payment is **stopped** with a message. | Confirmed numbers are blocked on every network. |
| 6 | **Read our side.** On the laptop, sign in at <https://nomo-backend-9bcg.onrender.com/docs> and open `GET /v1/network/decisions`. | Each answer we gave, with its score and every reason ("+20 on a call with someone they have no history with", …). | Explainable decisions, for judges and reviewers. |

> **The new-SIM signals.** Test customers are brand new, so their SIMs are hours old. In real life that's a strong fraud
> signal, and here it can make a test customer look riskier. Expect more warnings between brand-new test customers than
> between people from the simulated country.

### 3.4 Then let the simulator test it at scale

From the laptop (Fraud console, or the API in [USAGE_AND_TESTING.md](USAGE_AND_TESTING.md#34-live-in-the-hackathon-sandbox)),
run `reversal_scam`, `rtp_abuse`, `fake_promo`, `relative_impersonation`, `sim_swap` and `pin_phishing`, with honest activity
alongside. Read **Fraud console → Fraud API results**. These are the numbers to put in the pitch.

---

## 4. What we can and can't do

### Sandbox and networks

| ✅ We can | ❌ We can't |
| --- | --- |
| Answer the networks at calls, texts, menu opening, payments, money arriving and payment requests, and learn from events | See what a person-to-person **text says**: networks only give us who, when and how often (business bulk texts include their words) |
| See if the customer is **on a call right now** and with whom (`onCallWith`), their balance, SIM-swap date, payment history | See the customer's **saved contacts**: they stay on the phone, so we use call and payment history instead |
| `warn` with a question (Continue / Cancel) on the phone screen | Warn when nobody is looking at a screen: a warning on an API or agent payment counts as allow |
| `delay` a payment (a pause, then `afterDelay: true` on the retry) | Delay anything except payments. `payment.request` and `payment.receive` accept only allow or reject. |
| Hold money at `payment.receive` before it's withdrawn | Take longer than **2 seconds** to answer, or be reached at `localhost` (we're hosted publicly) |
| Test with our own phones as sandbox customers, through the QR code | Use **real customer data**, or ask anyone for a **real PIN or code** |
| Load a simulated country with labelled fraud, and run the fraud simulator | Get the simulator's per-incident answers sent to our API: results show only in the Fraud console |

### The MoMo Fraud Shield app (spec)

| ✅ The app design can | ❌ It can't, or not during the hackathon |
| --- | --- |
| Read SMS, see calls, end a call, reject calls from confirmed numbers, all **offline** (Android) | Run on **iPhone**: iOS doesn't let apps read SMS or end calls |
| Notice that a code, prompt or transaction arrived during a call, without reading or storing the code | Send message text, PINs, codes or the user's number to the backend: never, by design |
| Download the sync snapshot (hashed lists, tactics, adjustments); send responses, reports, unblocks, outcomes, alerts and tactic reports | See USSD prompts without the optional accessibility permission |
| Be demonstrated against our live backend (`/v1/*` device endpoints) | Be demonstrated on the **sandbox web phone**: that's a browser page, so our Android app can't read its SMS or calls. Demo the app on a real Android test phone with consenting testers, or show its backend side through the API. |

### The backend (deployed)

| ✅ It does | ⚠️ Keep in mind |
| --- | --- |
| Live at <https://nomo-backend-9bcg.onrender.com>, with Swagger at `/docs` | The free Render plan **sleeps after 15 minutes**. Wake it before a demo or simulator run, or use a paid instance. |
| Plugged into MTN, Telecel and AT (21 plug-ins, *carry on* if it doesn't answer) | Render doesn't auto-deploy from the public repo: after a push, use **Manual Deploy** |
| Fraud list, appeals, dashboard roles, audit log, tactic learning; 40/40 end-to-end checks | The team key and Neon password must never be committed (the repo is public) |

---

## 5. Two-minute demo script

1. **The problem (20 s).** "The PIN is safe; the person is the weak point. Most losses happen at authorisation, while a scammer is on the phone."
2. **Live on a phone (60 s).** On your phone (customer B), take a call from A, open `*170#`, and send to A. The question appears: *"Is someone on the phone telling you to do this?"* Press **Cancel**. Show A is now *reported* in the dashboard, then pay a known contact with no friction.
3. **Why it decided (20 s).** Show the decision with its reasons in `GET /v1/network/decisions`.
4. **At scale (20 s).** Show the Fraud console results: stopped, held before cash-out, honest activity stopped by mistake.
