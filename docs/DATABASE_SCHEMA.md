# Database schema

PostgreSQL (Neon). Every table lives in the Postgres schema `mfs` (set with `DB_SCHEMA`). Tables are created from the
TypeORM entities on start when `DB_SYNCHRONIZE=true`:

- [`src/v1/entities.ts`](../src/v1/entities.ts) holds the Demo Build Specification tables (Part C2);
- [`src/shield/entities.ts`](../src/shield/entities.ts) holds the network plug-in tables.

Column names are snake_case, exactly as in Part C2. Additions beyond C2 are marked *(added)*.

The spec tables have **no database foreign keys** (Part C2 lists none). Links are by value (`number`, `device_id`,
`signature`, `tactic_id`), which keeps writes fast and lets a report arrive before its number row exists. The diagram
shows these logical links as dotted lines. GitHub renders it.

```mermaid
erDiagram
    devices ||..o{ reports : "device_id"
    devices ||..o{ unblocks : "device_id"
    devices ||..o{ responses : "device_id"
    devices ||..o{ outcomes : "device_id"
    devices ||..o{ alerts : "device_id"
    devices ||..o{ tactic_reports : "device_id"
    devices ||..o{ correction_votes : "device_id"
    numbers ||..o{ reports : "number"
    numbers ||..o{ unblocks : "number"
    numbers ||..o{ number_history : "number"
    numbers ||..o{ appeals : "number"
    outcomes ||..o| correction_votes : "outcome_id"
    correction_votes }o..o| corrections : "signature + reason"
    corrections }o..|| sequence_adjustments : "signature"
    tactic_reports }o..o| tactic_candidates : "group_key"
    outcomes }o..o| tactic_candidates : "signature (MISSED_SCAM)"
    tactic_candidates ||..o| tactics : "approve"
    tactics ||..o{ responses : "tactic_id"
    users ||..o{ audit_log : "user_email"

    devices {
        uuid device_id PK
        varchar token_hash UK "SHA-256 of the device token"
        varchar app_version
        varchar language "en tw ee gaa ha"
        varchar provider "MTN TELECEL AIRTELTIGO"
        bool is_fake "demo/seed devices"
        timestamptz created_at
    }
    numbers {
        varchar number PK "E.164 +233XXXXXXXXX"
        varchar number_hash UK "sha256(pepper:number)"
        varchar status "REPORTED CONFIRMED UNDER_REVIEW CLEARED"
        varchar previous_status "before an appeal"
        timestamptz created_at
        timestamptz updated_at
    }
    number_history {
        uuid id PK
        varchar number
        varchar from_status
        varchar to_status
        varchar by "reviewer e-mail or SYSTEM"
        text reason
        timestamptz at
    }
    reports {
        uuid report_id PK
        varchar client_report_id UK
        uuid device_id
        varchar number
        varchar source "USER_CONFIRMED KEPT_BLOCKED MANUAL"
        varchar reason
        varchar incident_id
        varchar signature
        int score
        varchar level
        timestamptz occurred_at
        timestamptz received_at
        jsonb result "(added) replayed for duplicates"
    }
    unblocks {
        uuid unblock_id PK
        varchar client_unblock_id UK
        uuid device_id
        varchar number
        varchar incident_id
        varchar signature
        timestamptz occurred_at
        timestamptz received_at
        jsonb result "(added)"
    }
    responses {
        uuid response_id PK
        varchar client_response_id UK
        uuid device_id
        varchar incident_id
        varchar signature
        jsonb items
        jsonb modifiers
        int score
        varchar level
        varchar action "VOICE_WARNING ... REJECTED_CONFIRMED"
        varchar tactic_id
        timestamptz occurred_at
        timestamptz received_at
    }
    outcomes {
        uuid outcome_id PK
        varchar client_outcome_id UK
        uuid device_id
        varchar incident_id
        varchar signature
        jsonb items
        jsonb modifiers
        int score
        varchar level
        varchar outcome "REAL_SCAM FALSE_ALARM MISSED_SCAM LIKELY_HONEST"
        varchar label_source
        varchar number
        timestamptz occurred_at
        timestamptz received_at
        jsonb result "(added)"
    }
    correction_votes {
        uuid id PK
        varchar signature
        varchar reason "MISSED_SCAM FALSE_ALARM_HIGH FALSE_ALARM_MEDIUM"
        int delta "+10 -10 -5"
        uuid device_id
        uuid outcome_id
        bool used
        timestamptz created_at
    }
    corrections {
        uuid correction_id PK
        varchar signature
        varchar reason
        int delta
        int distinct_devices
        int current_adjustment
        int proposed_adjustment
        varchar status "PENDING APPROVED REJECTED"
        text note
        varchar decided_by
        timestamptz decided_at
        timestamptz created_at
    }
    sequence_adjustments {
        varchar signature PK
        int adjustment "-30..+50"
        timestamptz updated_at
    }
    alerts {
        uuid alert_id PK
        varchar client_alert_id UK
        uuid device_id
        varchar incident_id
        varchar provider
        varchar user_wallet_number
        varchar scam_number
        varchar signature
        jsonb items
        int score
        varchar level
        bool involved_auth
        bool call_in_progress
        timestamptz occurred_at
        timestamptz received_at
    }
    tactic_reports {
        uuid id PK
        varchar client_tactic_report_id UK
        uuid device_id
        varchar start_channel
        varchar posed_as
        varchar claim
        jsonb asked_to
        varchar happened_to
        varchar result
        varchar description "max 500"
        varchar message_wording "max 500"
        varchar group_key "channel|posed_as|claim|asked_to"
        timestamptz occurred_at
        timestamptz received_at
    }
    tactic_candidates {
        uuid candidate_id PK
        varchar source "TACTIC_REPORTS MISSED_SCAM"
        varchar group_key
        varchar summary
        int distinct_devices
        jsonb suggested_required_items
        varchar status "OPEN APPROVED REJECTED"
        text note
        varchar decided_by
        timestamptz decided_at
        timestamptz created_at
    }
    tactics {
        uuid tactic_id PK
        varchar name
        jsonb required_items
        int bonus "20 or 40"
        jsonb messages "language -> text"
        varchar status "ACTIVE INACTIVE"
        varchar created_by
        timestamptz created_at
        timestamptz updated_at
    }
    verified_numbers {
        varchar number PK
        varchar number_hash
        varchar label
    }
    appeals {
        uuid appeal_id PK
        varchar number
        varchar contact
        text message
        varchar status "OPEN UPHELD REJECTED"
        text note
        varchar decided_by
        timestamptz decided_at
        timestamptz created_at
    }
    users {
        uuid user_id PK
        varchar name
        varchar email UK
        varchar password_hash "bcrypt"
        varchar role "ADMIN REVIEWER PARTNER"
        varchar provider "PARTNER only"
    }
    audit_log {
        uuid id PK
        timestamptz at
        varchar user_email
        varchar action
        varchar target
        jsonb details
    }
    settings {
        varchar key PK "sync_version, scoring_config"
        jsonb value
    }
```

## Network plug-in tables (same schema)

| Table | Purpose |
| --- | --- |
| `plugin_decisions` | Every answer given to MTN / Telecel / AT, with score, reasons and outcome. Customer numbers are HMAC pseudonyms. |
| `plugin_pair_history` | Durable relationship facts (payments, calls, trusted after a false alarm) between two pseudonymous customers |
| `plugin_subscribers` | Per-customer preferences, such as opting in to rejecting confirmed scam numbers |

Plug-in reports (a customer cancelling after a warning, or a complaint) are written to `reports` with a deterministic
pseudonymous `device_id` per customer, so they count towards the same "3 distinct reporters" rule.

## Indexes

Unique: every `client_*_id`, `devices.token_hash`, `numbers.number_hash`, `users.email`.

Lookup indexes:

- `numbers(status)`
- `reports(number, occurred_at)`, `reports(device_id)`
- `unblocks(number, occurred_at)`
- `responses(signature)`, `responses(tactic_id)`, `responses(received_at)`
- `outcomes(signature)`, `outcomes(incident_id)`
- `correction_votes(signature, reason, used)`
- `corrections(status)`
- `alerts(received_at)`, `alerts(provider, received_at)`
- `tactic_reports(group_key, received_at)`
- `tactic_candidates(status)`, `tactic_candidates(group_key, status)`
- `tactics(status)`
- `appeals(status)`, `appeals(number)`
- `number_history(number, at)`
- `audit_log(at)`

## Privacy

- Device tokens are stored only as SHA-256 hashes. Dashboard passwords are hashed with bcrypt.
- Phones receive numbers only as `number_hash`. Full numbers are visible only to signed-in dashboard users.
- No SMS text, PIN or code is ever accepted by the API. `message_wording` is optional, at most 500 characters, and
  redacted on the phone before sending.
