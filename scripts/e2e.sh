#!/usr/bin/env bash
# Nomo (MoMo Fraud Shield) backend: end-to-end test of the v1 contract.
#
#   BASE_URL=https://nomo-backend-9bcg.onrender.com bash scripts/e2e.sh
#
# Resets the database to the seed (POST /v1/demo/reset), then checks every
# "Done means" item of Part C5 plus the device flows, idempotency, appeals,
# roles and error shapes. Needs: bash, curl, node.
# WARNING: it resets the demo data on the target server.

set -u
BASE_URL="${BASE_URL:-http://localhost:8080}"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@demo.momoshield}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-Admin123!}"
PASS=0; FAIL=0

json() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const o=JSON.parse(s);const v=($1);console.log(typeof v==='object'?JSON.stringify(v):v)}catch(e){console.log('PARSE_ERROR '+s.slice(0,160))}})"; }
uuid() { node -e "console.log(require('crypto').randomUUID())"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
# req METHOD PATH TOKEN BODY -> prints "<status> <body>"
req() { curl -s -m 60 -o /tmp/e2e_body -w '%{http_code}' -X "$1" "$BASE_URL$2" -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} ${4:+-d "$4"}; echo " $(cat /tmp/e2e_body)"; }
body() { cut -d' ' -f2-; }
code() { cut -d' ' -f1; }
check() { if [ "$2" = "$3" ]; then PASS=$((PASS+1)); printf '  \033[32mPASS\033[0m %s\n' "$1"; else FAIL=$((FAIL+1)); printf '  \033[31mFAIL\033[0m %s (got "%s", expected "%s")\n' "$1" "$2" "$3"; fi; }

echo "Nomo backend e2e against $BASE_URL"
for i in $(seq 1 40); do curl -s -m 10 -o /dev/null "$BASE_URL/v1/health" && break; sleep 3; done

echo; echo "0. Health, contract, sign-in, reset"
check "GET /v1/health ok" "$(req GET /v1/health | body | json 'o.status')" "ok"
check "GET /v1/openapi.yaml served" "$(curl -s -m 30 "$BASE_URL/v1/openapi.yaml" | head -1)" "openapi: 3.0.0"
ADMIN=$(req POST /v1/auth/login "" "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | body | json 'o.token')
check "admin signs in" "$( [ ${#ADMIN} -gt 40 ] && echo yes || echo no)" "yes"
check "POST /v1/demo/reset" "$(req POST /v1/demo/reset "$ADMIN" '{}' | body | json 'o.ok')" "true"
ADMIN=$(req POST /v1/auth/login "" "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | body | json 'o.token')
REVIEWER=$(req POST /v1/auth/login "" '{"email":"reviewer@demo.momoshield","password":"Review123!"}' | body | json 'o.token')
PARTNER=$(req POST /v1/auth/login "" '{"email":"mtn@demo.momoshield","password":"Partner123!"}' | body | json 'o.token')
check "reviewer and partner sign in" "$( [ ${#REVIEWER} -gt 40 ] && [ ${#PARTNER} -gt 40 ] && echo yes || echo no)" "yes"
check "wrong password -> 401 UNAUTHORIZED" "$(req POST /v1/auth/login "" '{"email":"admin@demo.momoshield","password":"nope"}' | body | json 'o.error.code')" "UNAUTHORIZED"
check "sync_version back to 1 after reset" "$(req GET /v1/health | body | json 'o.sync_version')" "1"

echo; echo "1. Seed data (Part C4)"
check "+233209998887 CONFIRMED" "$(req GET '/v1/numbers/%2B233209998887' "$ADMIN" | body | json 'o.status')" "CONFIRMED"
check "+233208887776 REPORTED" "$(req GET '/v1/numbers/%2B233208887776' "$ADMIN" | body | json 'o.status')" "REPORTED"
check "+233207776665 UNDER_REVIEW with an open appeal" "$(req GET '/v1/numbers/%2B233207776665' "$ADMIN" | body | json "o.status+'/'+o.appeals.filter(a=>a.status==='OPEN').length")" "UNDER_REVIEW/1"
check "seeded OPEN candidate" "$(req GET '/v1/tactic-candidates?status=OPEN' "$ADMIN" | body | json "o.items[0].summary")" "SMS · EMPLOYER · JOB · SEND_MONEY"
check "stats has 14 days" "$(req GET /v1/stats "$ADMIN" | body | json 'o.daily.length')" "14"

echo; echo "2. Device registration and sync"
REG=$(req POST /v1/devices "" '{"app_version":"0.1.0","language":"en","provider":"MTN"}')
check "POST /v1/devices -> 201" "$(echo "$REG" | code)" "201"
DEV=$(echo "$REG" | body | json 'o.device_token')
SYNC=$(req GET /v1/sync "$DEV" | body)
check "sync: version 1, changed" "$(echo "$SYNC" | json "o.version+'/'+o.changed")" "1/true"
check "sync: seeded confirmed hash listed" "$(echo "$SYNC" | json "o.lists.confirmed.includes(require('crypto').createHash('sha256').update('MFS-DEMO-2026:+233209998887').digest('hex'))")" "true"
check "sync: verified customer care listed" "$(echo "$SYNC" | json 'o.lists.verified.length')" "1"
check "sync: scoring_config points" "$(echo "$SYNC" | json 'o.scoring_config.points.ACTION_AUTH_DURING_CALL')" "100"
check "sync?version=1 -> changed false" "$(req GET '/v1/sync?version=1' "$DEV" | body | json 'o.changed')" "false"
check "device call without token -> 401" "$(req GET /v1/sync | code)" "401"

echo; echo "3. Shared list (C5): 3 reports confirm +233241234567"
RID=$(uuid)
R1=$(req POST /v1/reports "$DEV" "{\"client_report_id\":\"$RID\",\"number\":\"024 123 4567\",\"source\":\"USER_CONFIRMED\",\"reason\":\"AUTO_DETECTED\",\"incident_id\":\"inc-1\",\"signature\":\"CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL\",\"score\":110,\"level\":\"HIGH\",\"occurred_at\":\"$(now)\"}")
check "phone report -> 200 REPORTED (1 reporter)" "$(echo "$R1" | code) $(echo "$R1" | body | json "o.number_status+'/'+o.distinct_reporters")" "200 REPORTED/1"
R1b=$(req POST /v1/reports "$DEV" "{\"client_report_id\":\"$RID\",\"number\":\"024 123 4567\",\"source\":\"USER_CONFIRMED\",\"reason\":\"AUTO_DETECTED\",\"occurred_at\":\"$(now)\"}")
check "same client_report_id -> same result, 200" "$(echo "$R1b" | code) $(echo "$R1b" | body | json 'o.distinct_reporters')" "200 1"
check "invalid number -> 422 INVALID_NUMBER" "$(req POST /v1/reports "$DEV" "{\"client_report_id\":\"$(uuid)\",\"number\":\"12345\",\"source\":\"MANUAL\",\"reason\":\"OTHER\",\"occurred_at\":\"$(now)\"}" | body | json 'o.error.code')" "INVALID_NUMBER"
check "unknown enum -> 422 VALIDATION_ERROR" "$(req POST /v1/reports "$DEV" "{\"client_report_id\":\"$(uuid)\",\"number\":\"0241234567\",\"source\":\"NOPE\",\"reason\":\"OTHER\",\"occurred_at\":\"$(now)\"}" | body | json 'o.error.code')" "VALIDATION_ERROR"
V_BEFORE=$(req GET /v1/health | body | json 'o.sync_version')
check "simulate 2 more reports -> CONFIRMED" "$(req POST /v1/demo/simulate-reports "$ADMIN" '{"number":"+233241234567","count":2}' | body | json 'o.number_status')" "CONFIRMED"
SYNC2=$(req GET "/v1/sync?version=$V_BEFORE" "$DEV" | body)
check "next sync lists e62025cd… under confirmed" "$(echo "$SYNC2" | json "o.lists.confirmed.includes('e62025cd03c067948e37e06df7ead6576892ce0f7ac592f48b81ba3eaab28fea')")" "true"
check "…with a higher version" "$(echo "$SYNC2" | json "o.version>$V_BEFORE")" "true"
check "export CSV lists it" "$(curl -s -m 30 "$BASE_URL/v1/exports/confirmed.csv" -H "Authorization: Bearer $ADMIN" | grep -c '+233241234567,CONFIRMED')" "1"

echo; echo "4. Unblocks"
U="{\"client_unblock_id\":\"$(uuid)\",\"number\":\"+233208887776\",\"incident_id\":\"inc-u\",\"signature\":\"CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL\",\"occurred_at\":\"$(now)\"}"
check "1st unblock keeps REPORTED" "$(req POST /v1/unblocks "$DEV" "$U" | body | json 'o.number_status')" "REPORTED"
DEV2=$(req POST /v1/devices "" '{"app_version":"0.1.0","language":"tw","provider":"TELECEL"}' | body | json 'o.device_token')
check "2nd device unblock -> UNDER_REVIEW" "$(req POST /v1/unblocks "$DEV2" "{\"client_unblock_id\":\"$(uuid)\",\"number\":\"+233208887776\",\"occurred_at\":\"$(now)\"}" | body | json 'o.number_status')" "UNDER_REVIEW"
check "unblock of unknown number -> null status" "$(req POST /v1/unblocks "$DEV" "{\"client_unblock_id\":\"$(uuid)\",\"number\":\"+233501112223\",\"occurred_at\":\"$(now)\"}" | body | json 'o.number_status')" "null"

echo; echo "5. Responses, alerts, partner scoping"
check "POST /v1/responses -> 201 accepted" "$(req POST /v1/responses "$DEV" "{\"client_response_id\":\"$(uuid)\",\"incident_id\":\"inc-1\",\"signature\":\"CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL\",\"items\":[\"CALLER_UNFAMILIAR\",\"ACTION_AUTH_DURING_CALL\"],\"modifiers\":[],\"score\":110,\"level\":\"HIGH\",\"action\":\"CALL_ENDED\",\"tactic_id\":null,\"occurred_at\":\"$(now)\"}" | code)" "201"
A_MTN=$(req POST /v1/alerts "$DEV" "{\"client_alert_id\":\"$(uuid)\",\"incident_id\":\"inc-1\",\"provider\":\"MTN\",\"user_wallet_number\":\"+233551112222\",\"scam_number\":\"+233241234567\",\"signature\":\"CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL\",\"items\":[\"CALLER_UNFAMILIAR\",\"ACTION_AUTH_DURING_CALL\"],\"score\":110,\"level\":\"HIGH\",\"involved_auth\":true,\"call_in_progress\":true,\"occurred_at\":\"$(now)\"}")
check "POST /v1/alerts (MTN) -> 201 alert_id" "$(echo "$A_MTN" | code) $(echo "$A_MTN" | body | json 'o.alert_id.length')" "201 36"
req POST /v1/alerts "$DEV2" "{\"client_alert_id\":\"$(uuid)\",\"provider\":\"TELECEL\",\"signature\":\"CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL\",\"items\":[\"CALLER_UNFAMILIAR\"],\"score\":110,\"level\":\"HIGH\",\"involved_auth\":true,\"call_in_progress\":false,\"occurred_at\":\"$(now)\"}" >/dev/null
check "admin sees both alerts" "$(req GET /v1/alerts "$ADMIN" | body | json 'o.total')" "2"
check "PARTNER (MTN) sees only MTN alerts" "$(req GET /v1/alerts "$PARTNER" | body | json "o.items.every(a=>a.provider==='MTN')+'/'+o.total")" "true/1"
check "PARTNER write -> 403 FORBIDDEN" "$(req PATCH '/v1/numbers/%2B233241234567' "$PARTNER" '{"status":"CLEARED","reason":"x"}' | body | json 'o.error.code')" "FORBIDDEN"
check "REVIEWER cannot read audit -> 403" "$(req GET /v1/audit "$REVIEWER" | code)" "403"
check "stats: calls ended + alerts today" "$(req GET /v1/stats "$ADMIN" | body | json "(o.calls_ended_today>=1)+'/'+o.alerts_today")" "true/2"

echo; echo "6. Adaptability (C5): 3 missed scams -> correction -> +10 in sync"
check "simulate 3 missed scams -> correction created" "$(req POST /v1/demo/simulate-outcomes "$ADMIN" '{"signature":"CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL","items":["CALLER_UNFAMILIAR","ACTION_AUTH_AFTER_CALL"],"modifiers":[],"level":"LOW","outcome":"MISSED_SCAM","label_source":"I_WAS_SCAMMED","count":3}' | body | json 'o.correction_created')" "true"
CORR=$(req GET '/v1/corrections?status=PENDING' "$REVIEWER" | body)
check "one PENDING correction, delta +10, 0 -> 10" "$(echo "$CORR" | json "o.total+'/'+o.items[0].delta+'/'+o.items[0].current_adjustment+'/'+o.items[0].proposed_adjustment")" "1/10/0/10"
CID=$(echo "$CORR" | json 'o.items[0].correction_id')
check "approve correction" "$(req POST "/v1/corrections/$CID/approve" "$REVIEWER" '{"note":"e2e"}' | body | json 'o.status')" "APPROVED"
check "next sync has the +10 adjustment" "$(req GET /v1/sync "$DEV" | body | json "JSON.stringify(o.sequence_adjustments.find(a=>a.signature==='CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL'))")" '{"signature":"CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL","adjustment":10}'
check "sequences shows +10" "$(req GET /v1/sequences "$ADMIN" | body | json "o.items.find(s=>s.signature==='CALLER_UNFAMILIAR>ACTION_AUTH_AFTER_CALL').shared_adjustment")" "10"
check "LOW missed scam also opened a candidate" "$(req GET '/v1/tactic-candidates?status=OPEN' "$ADMIN" | body | json "o.items.some(c=>c.source==='MISSED_SCAM')")" "true"
OUT="{\"client_outcome_id\":\"$(uuid)\",\"incident_id\":\"inc-1\",\"signature\":\"CALLER_UNFAMILIAR>ACTION_AUTH_DURING_CALL\",\"items\":[\"CALLER_UNFAMILIAR\",\"ACTION_AUTH_DURING_CALL\"],\"modifiers\":[],\"score\":110,\"level\":\"HIGH\",\"outcome\":\"REAL_SCAM\",\"label_source\":\"USER_YES_SCAM\",\"number\":\"+233241234567\",\"occurred_at\":\"$(now)\"}"
check "device outcome -> 201, no correction" "$(req POST /v1/outcomes "$DEV" "$OUT" | body | json 'o.accepted+"/"+o.correction_created')" "true/false"
check "repeated outcome -> 200" "$(req POST /v1/outcomes "$DEV" "$OUT" | code)" "200"

echo; echo "7. Learned tactic: approve the seeded candidate"
CAND=$(req GET '/v1/tactic-candidates?status=OPEN' "$REVIEWER" | body | json "o.items.find(c=>c.source==='TACTIC_REPORTS').candidate_id")
check "bonus must be 20 or 40" "$(req POST "/v1/tactic-candidates/$CAND/approve" "$REVIEWER" '{"name":"x","required_items":["BAIT_SMISHING"],"bonus":30,"messages":{"en":"x"}}' | code)" "422"
TAC=$(req POST "/v1/tactic-candidates/$CAND/approve" "$REVIEWER" '{"name":"Job fee after call","required_items":["BAIT_SMISHING","CALLER_LINKED_BAIT"],"bonus":40,"messages":{"en":"Scammers using this pattern ask you to send a fee after the call. Do not send money."}}' | body)
check "approve -> ACTIVE tactic" "$(echo "$TAC" | json 'o.status')" "ACTIVE"
TID=$(echo "$TAC" | json 'o.tactic_id')
check "sync lists the tactic" "$(req GET /v1/sync "$DEV" | body | json "o.tactics.some(t=>t.name==='Job fee after call'&&t.bonus===40)")" "true"
check "PATCH tactic INACTIVE" "$(req PATCH "/v1/tactics/$TID" "$REVIEWER" '{"status":"INACTIVE"}' | body | json 'o.status')" "INACTIVE"
check "inactive tactic leaves sync" "$(req GET /v1/sync "$DEV" | body | json "o.tactics.length")" "0"
TR="{\"client_tactic_report_id\":\"$(uuid)\",\"start_channel\":\"WHATSAPP\",\"posed_as\":\"EMPLOYER\",\"claim\":\"JOB\",\"asked_to\":[\"SEND_MONEY\"],\"happened_to\":\"ME\",\"result\":\"LOST_MONEY\",\"description\":\"They said I got the job\",\"occurred_at\":\"$(now)\"}"
check "POST /v1/tactic-reports -> 201" "$(req POST /v1/tactic-reports "$DEV" "$TR" | code)" "201"

echo; echo "8. Appeals and reviewer changes"
AP=$(req POST /v1/appeals "" '{"number":"+233241234567","contact":"owner@example.com","message":"This is my shop line."}')
check "public appeal -> 201" "$(echo "$AP" | code)" "201"
AID=$(echo "$AP" | body | json 'o.appeal_id')
check "number moved to UNDER_REVIEW" "$(req GET '/v1/numbers/%2B233241234567' "$ADMIN" | body | json 'o.status')" "UNDER_REVIEW"
check "reject appeal -> back to CONFIRMED" "$(req PATCH "/v1/appeals/$AID" "$REVIEWER" '{"status":"REJECTED","note":"Consistent reports"}' >/dev/null; req GET '/v1/numbers/%2B233241234567' "$ADMIN" | body | json 'o.status')" "CONFIRMED"
check "deciding again -> 409" "$(req PATCH "/v1/appeals/$AID" "$REVIEWER" '{"status":"UPHELD"}' | code)" "409"
check "reviewer clears with reason" "$(req PATCH '/v1/numbers/%2B233241234567' "$REVIEWER" '{"status":"CLEARED","reason":"Verified pharmacy line (e2e)"}' | body | json 'o.status')" "CLEARED"
check "reason required -> 422" "$(req PATCH '/v1/numbers/%2B233241234567' "$REVIEWER" '{"status":"CONFIRMED"}' | code)" "422"
check "history records the reviewer" "$(req GET '/v1/numbers/%2B233241234567' "$ADMIN" | body | json "o.history[0].by")" "reviewer@demo.momoshield"
check "audit log has the actions" "$(req GET /v1/audit "$ADMIN" | body | json "['NUMBER_STATUS_CHANGED','APPEAL_DECIDED','CORRECTION_APPROVED','CANDIDATE_APPROVED','EXPORT_CONFIRMED_CSV','LOGIN'].every(a=>o.items.some(i=>i.action===a))")" "true"

echo; echo "9. Network plug-in (sandbox) still answers"
check "POST /plugin allow" "$(req POST /plugin "" '{"point":"payment.authorize","institution":"mtn","data":{"amount":20,"payer":{"msisdn":"0207778888","balance":500},"payee":{"msisdn":"0209990000"},"paymentsToThisPayeeBefore":4}}' | body | json 'o.decision')" "allow"
check "confirmed number rejected at call.connect" "$(req POST /plugin "" '{"point":"call.connect","institution":"mtn","data":{"from":"0209998887","to":"0241112222","callsBetweenThemBefore":0}}' | body | json 'o.decision')" "reject"

echo; echo "Leaving the server in the seed state…"
req POST /v1/demo/reset "$ADMIN" '{}' >/dev/null
echo; echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
