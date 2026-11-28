# The Nomo demo world

A ready-made cast in the InnoFemme sandbox (team world `team-07`), plus matching statuses in the Nomo backend. Use it
to demo on your own phones. Everything is simulated: sandbox people, test PINs and fake money.

`scripts/demo-world.mjs` builds and drives the world. The cast, with wallet PINs, is saved to
`scripts/demo-world.local.json`. That file is git-ignored, so the PINs stay out of the public repo.

```bash
export TEAM_KEY=…                          # from the team card; never commit it
node scripts/demo-world.mjs show           # the cast: numbers, PINs, roles
node scripts/demo-world.mjs restore        # back to the clean demo state (sandbox + Nomo statuses)
```

---

## 1. Who is in it

The sandbox picks the names at random. The roles are ours.

| Role | Network | Number | Name | Plays |
| --- | --- | --- | --- | --- |
| VICTIM | MTN | 0591443666 | Alhassan Abubakar | **Demo phone 1** |
| FAMILY | MTN | 0255781263 | Emmanuel Kpodo | Victim 1's sibling. Paid twice before; saved as a contact. |
| VICTIM | Telecel | 0201356978 | Kwame Osei | **Demo phone 2** |
| FAMILY | Telecel | 0201743067 | Esi Tetteh | Victim 2's parent. Paid twice before; saved as a contact. |
| VICTIM | AT | 0260822487 | Elikem Okai | **Demo phone 3** |
| FAMILY | AT | 0261063014 | Adjoa Ankrah | Victim 3's landlord. Paid twice before; saved as a contact. |
| SCAMMER | MTN | 0553886012 | Akosua Quansah | Wrong-transfer (reversal) scammer. New SIM, **unknown to Nomo**. |
| SCAMMER | MTN | 0250871835 (business line 0530495521) | Kelvin Antwi | "Approve to receive" scammer: merchant *QuickCash Refunds* (till 100251) with MoMo API access |
| SCAMMER | Telecel | 0501181155 | Yaa Boateng | Fake customer-care caller. **REPORTED** on the Nomo list. |
| SCAMMER | AT | 0277260692 | Elikem Antwi | Fake-promo fraud line. **CONFIRMED** on the Nomo list. |

**Already in place:**

- every wallet started with GHS 500;
- each victim has paid their family member twice (GHS 20 and GHS 15) and has a thank-you text back;
- each victim has a scam text from their scammer. The confirmed promo line's texts are now **blocked by the network**,
  and the reported care line's texts arrive **labelled as a warning**;
- the simulated country is loaded (4,236 people, 100,023 transactions), so the fraud simulator is ready;
- all 21 Nomo plug-ins are on (MTN, Telecel, AT × 7 points);
- the save point is **"Nomo demo world ready"**.

---

## 2. Before a demo

1. Wake the backend: open <https://nomo-backend-9bcg.onrender.com/v1/health> (the first request can take a minute).
2. `node scripts/demo-world.mjs restore`. This rolls the sandbox back to the save point and re-applies the Nomo statuses.
   It is safe to run as often as you like.
3. On the laptop, open the team home page. On each demo phone, scan **that victim's phone QR code**.
4. Open the scammers' phones on the laptop (**Open this phone**), or on a teammate's phone.

> Calls can only be started from an open phone screen, so scam calls are made live, by hand. The script can send texts
> and requests to pay.

---

## 3. Scenes

| # | Scene | Do this | What the victim's phone shows |
| --- | --- | --- | --- |
| 1 | **Honest payment** | Victim 1 sends GHS 10 to the sibling (0255781263) on `*170#` | Nothing extra: they have paid this person before |
| 2 | **Wrong-transfer scam** | The fake "you received GHS 350" text is already in victim 1's inbox. The reversal scammer (0553886012) **calls** victim 1. During the call, victim 1 dials `*170#` → 1 → 1 and sends GHS 350 to 0553886012. | *"Is someone on the phone telling you to do this?"* 1) Continue 2) Cancel. Press **2**. The scammer is now **REPORTED** in the dashboard. |
| 3 | **"Approve to receive"** | The refund scammer (0250871835) calls victim 1. Meanwhile, on the laptop: `node scripts/demo-world.mjs rtp`. | The request is **blocked** and never reaches *Allow Cash Out* (`*170#` → 4). Needs the deploy in section 5. |
| 4 | **Reported caller** | The fake care line (0501181155) calls victim 2 | A warning on the incoming-call screen. Their text is already labelled. |
| 5 | **Confirmed fraud line** | The promo line (0277260692) calls victim 3, or victim 3 tries to send it the "GHS 50 fee" | The call is **rejected** or the payment is **stopped**, on every network |
| 6 | **Why we decided** | Sign in at `/docs` and open `GET /v1/network/decisions` | Each decision with its score and reasons |
| 7 | **At scale** | `node scripts/demo-world.mjs fraud 40` | Results in Fraud console → Fraud API results |

After the scenes, run `restore` to start clean again.

---

## 4. The Nomo Android app on real phones

The Android app reads **real** calls and SMS, so it can't see the sandbox web phones. For the app demo:

1. Install the app on a real Android test phone. It syncs from the live backend.
2. Pick a consenting teammate's real number to play the scammer and put it on the list:

   ```bash
   node scripts/demo-world.mjs mark 0241234567 confirmed   # or: reported
   ```

3. On the test phone, press **Sync now**. That number is now in the synced hashed lists.
4. The teammate calls, or sends a fake "payment received" text. The app warns, and blocks or ends the call, as in the spec.

The backend list is shared: numbers that the sandbox networks report through the plug-in (scene 2) also reach the app's
synced lists.

**Note:** `POST /v1/demo/reset`, including the one in `scripts/e2e.sh`, wipes these statuses. Run
`node scripts/demo-world.mjs nomo` after any reset, and `mark` again for real numbers.

---

## 5. Rebuilding or changing it

| Command | Does |
| --- | --- |
| `build` | Creates a fresh cast: customers, contacts, history, merchant, Nomo statuses, texts, save point (about 2 min) |
| `save` | Takes the save point again, after you change the world |
| `restore` | Rolls back to the newest "Nomo demo world ready" save point and re-applies the Nomo statuses |
| `nomo` | Re-applies the scammers' statuses only (idempotent) |
| `mark <number> <reported\|confirmed>` | Puts any number on the list |
| `texts` | Sends the scammers' texts again |
| `rtp` | The refund scammer sends victim 1 a "GHS 200 refund" request to pay |
| `fraud [n]` | Starts a fraud-simulator run, with honest activity alongside |

Scene 3 needs the latest backend (the *approve to receive* rule). After pushing, press **Manual Deploy → Deploy latest
commit** on Render.
