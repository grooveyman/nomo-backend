# Database schema

PostgreSQL (Neon). Tables are created from the TypeORM entities in
[`src/shield/entities.ts`](../src/shield/entities.ts) when `DB_SYNCHRONIZE=true`.

The diagram renders on GitHub. Solid lines are foreign keys; dotted lines are logical links
(stored ids without a database constraint).

```mermaid
erDiagram
    fraud_numbers ||--o{ reports : "is reported by"
    fraud_numbers ||--o{ unblocks : "is disputed by"
    fraud_numbers ||--o{ appeals : "is appealed by"
    fraud_numbers ||--o{ status_changes : "has history"
    tactics ||--o{ tactic_reports : "groups"
    dashboard_users ||..o{ audit_log : "acts in"
    dashboard_users ||..o{ status_changes : "decides"
    dashboard_users ||..o{ appeals : "decides"
    dashboard_users ||..o{ tactics : "reviews"
    tactics ||..o{ device_events : "fired / false alarm"

    fraud_numbers {
        uuid id PK
        varchar kind "number | wallet"
        varchar value "233XXXXXXXXX (dashboard only)"
        varchar listHash "sha256(salt:value), sent to phones"
        varchar status "reported | confirmed | under_review | cleared"
        int reporters30d "distinct phones, 30 days"
        int reporters90d "distinct phones, 90 days"
        int totalReports
        int unblockCount "distinct phones"
        jsonb reasons "reason -> count"
        jsonb signals "sms/call/code/prompt -> count"
        bool reviewLocked "reviewer decision holds"
        timestamptz countSince "ignore older reports (after clear)"
        text statusReason
        timestamptz firstReportedAt
        timestamptz lastReportedAt
        timestamptz confirmedAt
        timestamptz createdAt
        timestamptz updatedAt
    }

    reports {
        uuid id PK
        uuid numberId FK
        varchar deviceHash "HMAC of anonymous app ID"
        varchar reason "fake_alert | asked_code | fake_prize_loan | posed_staff | other"
        varchar source "detection | manual | auto_24h | provider | sandbox"
        jsonb signals "sms, call, code, prompt"
        varchar scamType "network/provider reports"
        text note "scrubbed; providers only"
        timestamptz reportedAt "when it happened on the phone"
        timestamptz createdAt
    }

    unblocks {
        uuid id PK
        uuid numberId FK
        varchar deviceHash "unique per number"
        timestamptz createdAt
    }

    appeals {
        uuid id PK
        uuid numberId FK
        varchar contact
        text explanation
        varchar status "open | upheld | rejected"
        text decisionReason
        varchar decidedById "dashboard user"
        timestamptz decidedAt
        timestamptz createdAt
    }

    status_changes {
        uuid id PK
        uuid numberId FK
        varchar fromStatus
        varchar toStatus
        text reason
        varchar actorId "null = system"
        varchar actorName
        timestamptz createdAt
    }

    device_events {
        uuid id PK
        varchar deviceHash
        varchar type "warning_shown | call_ended | call_rejected | number_blocked | number_unblocked | tactic_fired | tactic_false_alarm"
        varchar tacticId
        timestamptz occurredAt
        timestamptz createdAt
    }

    tactics {
        uuid id PK
        varchar signature UK "step types + key labels + timing"
        varchar status "collecting | candidate | approved | rejected | disabled"
        varchar name
        jsonb messages "language -> warning"
        jsonb steps "type, labels, maxGapSeconds, points"
        int reportCount
        int phones30d
        int successfulCount
        int firedCount
        int falseAlarmCount
        text reviewNote
        varchar reviewedById
        timestamptz reviewedAt
        timestamptz createdAt
        timestamptz updatedAt
    }

    tactic_reports {
        uuid id PK
        uuid tacticId FK
        varchar deviceHash
        varchar kind "stopped | successful | manual"
        jsonb steps "type, labels, gapSeconds"
        jsonb context "manual answers"
        varchar outcome "lost_money | nearly_lost | noticed_in_time"
        text description "scrubbed"
        text messageWording "scrubbed"
        timestamptz createdAt
    }

    dashboard_users {
        uuid id PK
        varchar email UK
        varchar name
        varchar role "admin | reviewer | partner"
        varchar organisation
        varchar passwordHash "scrypt"
        bool active
        timestamptz lastLoginAt
        timestamptz createdAt
        timestamptz updatedAt
    }

    audit_log {
        uuid id PK
        varchar actorId
        varchar actorEmail
        varchar action "login | status_change | appeal_decision | export | user_* | tactic_* | ..."
        varchar targetType
        varchar targetId
        jsonb details
        varchar ip
        timestamptz createdAt
    }

    decisions {
        uuid id PK
        varchar hook "plug-in point"
        varchar network "mtn | telecel | at"
        varchar subjectHash
        varchar counterpartyHash
        varchar refId
        varchar action "allow | warn | delay | reject"
        int score
        jsonb reasons
        float amount
        varchar outcome
        timestamptz createdAt
    }

    pair_history {
        uuid id PK
        varchar aHash
        varchar bHash
        int payments
        int calls
        bool trusted "false alarm feedback"
        timestamptz updatedAt
    }

    subscribers {
        varchar msisdnHash PK
        float lastKnownBalance
        timestamptz balanceAt
        bool blockOptIn
        timestamptz updatedAt
    }

    scam_patterns {
        uuid id PK
        varchar signature UK
        varchar scamType
        varchar channel
        jsonb features
        jsonb terms
        jsonb examples
        varchar status "candidate | approved | rejected"
        int reportCount
        timestamptz reviewedAt
        timestamptz createdAt
        timestamptz updatedAt
    }
```

## Table groups

| Group | Tables | Written by |
| --- | --- | --- |
| Shared fraud list | `fraud_numbers`, `reports`, `unblocks`, `appeals`, `status_changes` | Mobile app, public appeal page, dashboard reviewers, network events |
| Learned tactics | `tactics`, `tactic_reports` | Mobile app (captures and reports), dashboard reviewers |
| App telemetry | `device_events` | Mobile app (counts only) |
| Dashboard | `dashboard_users`, `audit_log` | Dashboard |
| Network plug-in | `decisions`, `pair_history`, `subscribers`, `scam_patterns` | Network plug-in (sandbox) |

## Privacy by design

- **No personal data from phones.** `deviceHash` is an HMAC of a random app ID. Reports hold only the reported number, a reason, signal types and a time.
- **Customer numbers in plug-in tables are pseudonymised.** `subjectHash`, `counterpartyHash`, `aHash`, `bHash` and `msisdnHash` are HMACs.
- **Clear-text numbers live only in `fraud_numbers.value`.** These are the reported scam numbers, and only signed-in dashboard users can see them. Phones get `listHash`.
- **Free text is scrubbed before it is stored.** This covers phone numbers, e-mails, codes, amounts and names.
- **Short-term call/text context is held in memory only.** It is kept for about 2 hours and is never written to the database.
