#!/usr/bin/env bash
# MoMo Fraud Shield: end-to-end scenario test.
#
#   BASE_URL=https://nomo-backend-9bcg.onrender.com \
#   ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD='...' \
#   bash scripts/e2e.sh
#
# Plays the real scenarios from the specification against a running server
# (mobile app, public appeals, dashboard, and the network plug-in in the
# sandbox's own envelope format) and prints PASS/FAIL for every check.
# Uses fresh random numbers each run, so it is safe to repeat.
# Needs: bash, curl, node.

set -u
BASE_URL="${BASE_URL:-http://localhost:3000}"
ADMIN_EMAIL="${ADMIN_EMAIL:?set ADMIN_EMAIL}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:?set ADMIN_PASSWORD}"

PASS=0; FAIL=0
R=$(( (RANDOM % 9000) + 1000 ))$(( (RANDOM % 90) + 10 ))   # 6 random digits for this run
num() { echo "02$1${R}1"; }                                  # 10-digit test numbers (02X XXXXXX1), unique per run
SCAMMER=$(num 4); VICTIM=$(num 5); HONEST_A=$(num 6); HONEST_B=$(num 7); RTP=$(num 8); SHOP=$(num 9)
NEWSIM=$(node -e 'console.log(new Date(Date.now()-86400000).toISOString())')

json() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const o=JSON.parse(s);const v=($1);console.log(typeof v==='object'?JSON.stringify(v):v)}catch(e){console.log('PARSE_ERROR '+s.slice(0,200))}})"; }
post() { curl -s -m 30 -X POST "$BASE_URL$1" -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} -d "$2"; }
get()  { curl -s -m 30 "$BASE_URL$1" ${2:+-H "Authorization: Bearer $2"}; }
check() { # name, actual, expected
  if [ "$2" = "$3" ]; then PASS=$((PASS+1)); printf '  \033[32mPASS\033[0m %s\n' "$1"
  else FAIL=$((FAIL+1)); printf '  \033[31mFAIL\033[0m %s (got "%s", expected "%s")\n' "$1" "$2" "$3"; fi
}
plugin() { post /plugin "{\"point\":\"$1\",\"institution\":\"mtn\",\"world\":\"e2e\",\"at\":\"$(date -u +%FT%TZ)\",\"data\":$2}" | json 'o.decision'; }

echo "MoMo Fraud Shield e2e against $BASE_URL (run $R)"
echo "Waking the server (a sleeping free Render instance can take ~60 s)..."
for i in $(seq 1 30); do curl -s -m 10 -o /dev/null "$BASE_URL/" && break; sleep 3; done

echo; echo "0. Health and docs"
check "GET / answers" "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$BASE_URL/")" "200"
check "Swagger JSON is published" "$(get /docs/openapi.json | json "o.info.title")" "MoMo Fraud Shield API"

echo; echo "1. Dashboard sign-in"
TOKEN=$(post /auth/login "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | json 'o.accessToken')
check "admin can sign in" "$( [ ${#TOKEN} -gt 40 ] && echo yes || echo no)" "yes"
check "wrong password is refused" "$(post /auth/login "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"wrong-password\"}" | json 'o.statusCode')" "401"
check "dashboard needs a token" "$(get /dashboard/overview | json 'o.statusCode')" "401"

echo; echo "2. Story A/D: three phones report a scam number, it is confirmed and blocked everywhere"
check "phone 1 report -> reported" "$(post /app/reports "{\"deviceId\":\"e2e-$R-phone-1\",\"number\":\"$SCAMMER\",\"reason\":\"fake_alert\",\"source\":\"detection\",\"signals\":[\"sms\",\"call\",\"prompt\"]}" | json 'o.status')" "reported"
check "phone 1 again (counts once) -> reported" "$(post /app/reports "{\"deviceId\":\"e2e-$R-phone-1\",\"number\":\"$SCAMMER\",\"reason\":\"asked_code\",\"source\":\"manual\"}" | json 'o.status')" "reported"
check "phone 2 report -> reported" "$(post /app/reports "{\"deviceId\":\"e2e-$R-phone-2\",\"number\":\"$SCAMMER\",\"reason\":\"fake_alert\",\"source\":\"auto_24h\",\"signals\":[\"sms\",\"call\"]}" | json 'o.status')" "reported"
check "phone 3 report -> confirmed" "$(post /app/reports "{\"deviceId\":\"e2e-$R-phone-3\",\"number\":\"$SCAMMER\",\"reason\":\"fake_alert\",\"source\":\"detection\",\"signals\":[\"sms\",\"call\",\"code\"]}" | json 'o.status')" "confirmed"
SALT=$(get /app/config | json 'o.listHashSalt')
NORM="233${SCAMMER:1}"
HASH=$(node -e "console.log(require('crypto').createHash('sha256').update('$SALT:$NORM').digest('hex'))")
check "phones receive it hashed as confirmed" "$(get /app/fraud-list | json "(o.entries.find(e=>e.hash==='$HASH')||{}).status")" "confirmed"
check "the network rejects its calls (call.connect)" "$(plugin call.connect "{\"from\":\"$SCAMMER\",\"to\":\"$HONEST_A\",\"callsBetweenThemBefore\":0,\"numbersTheCallerHasRungToday\":2}")" "reject"
check "payments to it are rejected (payment.authorize)" "$(plugin payment.authorize "{\"amount\":50,\"payer\":{\"msisdn\":\"$HONEST_A\",\"balance\":400},\"payee\":{\"msisdn\":\"$SCAMMER\"},\"paymentsToThisPayeeBefore\":0}")" "reject"

echo; echo "3. Wrong-transfer scam inside the network (sandbox plug-in format)"
check "fake 'money received' text from a brand-new mass-texting SIM -> warn" "$(plugin sms.deliver "{\"from\":\"$RTP\",\"fromType\":\"person\",\"to\":\"$VICTIM\",\"senderSimRegisteredAt\":\"$NEWSIM\",\"numbersTheSenderTextedToday\":40,\"textsBetweenThemBefore\":0}")" "warn"
check "same number calls, mass-calling new SIM -> warn on call screen" "$(plugin call.connect "{\"from\":\"$RTP\",\"to\":\"$VICTIM\",\"callerSimRegisteredAt\":\"$NEWSIM\",\"callsBetweenThemBefore\":0,\"numbersTheCallerHasRungToday\":35}")" "warn"
check "victim opens MoMo during that call -> warn" "$(plugin menu.open "{\"msisdn\":\"$VICTIM\",\"onCallWith\":\"$RTP\",\"hasWallet\":true}")" "warn"
check "victim 'sends it back' to the caller -> delay" "$(plugin payment.authorize "{\"type\":\"p2p\",\"channel\":\"ussd\",\"amount\":500,\"payer\":{\"msisdn\":\"$VICTIM\",\"balance\":520,\"onCallWith\":\"$RTP\",\"lastSimSwapAt\":null,\"paymentsInLast24Hours\":0},\"payee\":{\"msisdn\":\"$RTP\",\"walletType\":\"person\"},\"paymentsToThisPayeeBefore\":0,\"afterDelay\":false}")" "delay"
check "if it still reaches the payee's network it is held (payment.receive)" "$(plugin payment.receive "{\"amount\":500,\"payer\":{\"msisdn\":\"$VICTIM\"},\"payee\":{\"msisdn\":\"$RTP\",\"walletOpenedAt\":\"$NEWSIM\",\"differentPayersInLast24Hours\":1},\"paymentsFromThisPayerBefore\":0}")" "reject"
check "'approve this prompt to receive your refund' request -> reject" "$(plugin payment.request "{\"amount\":200,\"message\":\"approve to receive your refund\",\"requester\":{\"msisdn\":\"$RTP\",\"walletType\":\"person\",\"walletOpenedAt\":\"$NEWSIM\"},\"customer\":{\"msisdn\":\"$VICTIM\"},\"customerHasPaidThisRequesterBefore\":false,\"requestsFromThisRequesterToday\":9}")" "reject"
plugin events "{\"event\":\"payment.cancelled_after_warning\",\"amount\":500,\"payer\":{\"msisdn\":\"$VICTIM\",\"onCallWith\":\"$RTP\"},\"payee\":{\"msisdn\":\"$RTP\"}}" >/dev/null
sleep 2
check "victim cancelling after the warning reports the payee" "$(get "/dashboard/numbers?search=${RTP:1}" "$TOKEN" | json "(o.items[0]||{}).status")" "reported"

echo; echo "4. Honest activity is left alone (stories E/F)"
check "regular payment to someone paid before -> allow" "$(plugin payment.authorize "{\"amount\":80,\"payer\":{\"msisdn\":\"$HONEST_A\",\"balance\":900,\"onCallWith\":null},\"payee\":{\"msisdn\":\"$HONEST_B\"},\"paymentsToThisPayeeBefore\":6}")" "allow"
check "family member calls -> allow" "$(plugin call.connect "{\"from\":\"$HONEST_B\",\"to\":\"$HONEST_A\",\"callerSimRegisteredAt\":\"2019-05-01T00:00:00Z\",\"callsBetweenThemBefore\":40,\"numbersTheCallerHasRungToday\":2}")" "allow"
check "known shop's payment request -> allow" "$(plugin payment.request "{\"amount\":120,\"message\":\"Order 1042\",\"requester\":{\"msisdn\":\"$SHOP\",\"walletType\":\"merchant\",\"walletOpenedAt\":\"2025-01-04T08:00:00Z\"},\"customer\":{\"msisdn\":\"$HONEST_A\"},\"customerHasPaidThisRequesterBefore\":true,\"requestsFromThisRequesterToday\":4}")" "allow"
check "genuine credit arriving -> allow" "$(plugin payment.receive "{\"amount\":80,\"payer\":{\"msisdn\":\"$HONEST_A\"},\"payee\":{\"msisdn\":\"$HONEST_B\",\"walletOpenedAt\":\"2024-03-01T00:00:00Z\",\"differentPayersInLast24Hours\":1},\"paymentsFromThisPayerBefore\":6}")" "allow"

echo; echo "5. Keeping the list fair: unblocks, appeal, reviewer decision"
post /app/unblocks "{\"deviceId\":\"e2e-$R-friend-1\",\"number\":\"$SCAMMER\"}" >/dev/null
check "2 users say 'I know this person' -> under_review" "$(post /app/unblocks "{\"deviceId\":\"e2e-$R-friend-2\",\"number\":\"$SCAMMER\"}" | json 'o.status')" "under_review"
APPEAL=$(post /appeals "{\"number\":\"$SCAMMER\",\"contact\":\"owner-$R@example.com\",\"explanation\":\"This is my shop line; I call customers about deliveries.\"}")
APPEAL_ID=$(echo "$APPEAL" | json 'o.id')
check "public appeal is accepted" "$(echo "$APPEAL" | json 'o.status')" "open"
NUMBER_ID=$(get "/dashboard/numbers?search=${SCAMMER:1}" "$TOKEN" | json "o.items[0].id")
check "number shows in the review queue with the appeal" "$(get /dashboard/review-queue "$TOKEN" | json "((o.find(i=>i.number.id==='$NUMBER_ID')||{}).queueReasons||[]).includes('open_appeal')")" "true"
check "reviewer upholds the appeal -> cleared" "$(post "/dashboard/appeals/$APPEAL_ID/decision" '{"decision":"upheld","reason":"Verified business line (e2e)"}' "$TOKEN" | json 'o.number.status')" "cleared"
check "the person can see the outcome" "$(get "/appeals/$APPEAL_ID" | json 'o.status')" "upheld"
check "phones are told to remove it" "$(get "/app/fraud-list?since=2020-01-01T00:00:00Z" | json "o.removed.includes('$HASH')")" "true"
check "status change needs a reason" "$(post "/dashboard/numbers/$NUMBER_ID/status" '{"status":"confirmed","reason":""}' "$TOKEN" | json 'o.statusCode')" "400"

echo; echo "6. Story G: a new tactic is learned"
STEPS='[{"type":"sms_received","labels":{"senderType":"ordinary_number","category":"job","hasPhoneNumber":true}},{"type":"call","labels":{"callerType":"linked_sms","direction":"in"},"gapSeconds":900},{"type":"app_action","labels":{"action":"transfer_opened_'$R'"},"gapSeconds":600},{"type":"money_moved","labels":{"direction":"sent","amountBand":"100-1000"},"gapSeconds":120}]'
TAC=$(post /app/tactics "{\"deviceId\":\"e2e-$R-kojo\",\"kind\":\"successful\",\"steps\":$STEPS,\"outcome\":\"lost_money\",\"messageWording\":\"Hi Kojo Mensah, job offer, call 0244123456, pay GHS 300 fee\"}")
TACTIC_ID=$(echo "$TAC" | json 'o.tacticId')
check "'I was scammed' makes a candidate straight away" "$(echo "$TAC" | json 'o.status')" "candidate"
check "shared wording is scrubbed" "$(get "/dashboard/tactics/$TACTIC_ID" "$TOKEN" | json "o.examples[0].messageWording.includes('[NUMBER]') && !o.examples[0].messageWording.includes('0244')")" "true"
check "cannot approve without a name" "$(post "/dashboard/tactics/$TACTIC_ID/review" '{"status":"approved","note":"e2e"}' "$TOKEN" | json 'o.statusCode')" "400"
curl -s -m 30 -X PATCH "$BASE_URL/dashboard/tactics/$TACTIC_ID" -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" \
  -d '{"name":"Job fee after call (e2e)","messages":{"en":"Scammers using this pattern ask you to send a fee after the call. Do not send money."}}' >/dev/null
check "reviewer approves it" "$(post "/dashboard/tactics/$TACTIC_ID/review" '{"status":"approved","note":"e2e approval"}' "$TOKEN" | json 'o.status')" "approved"
check "phones download it in the tactic library" "$(get /app/tactics | json "o.tactics.some(t=>t.id==='$TACTIC_ID')")" "true"
post /dashboard/tactics/$TACTIC_ID/review '{"status":"disabled","note":"e2e cleanup"}' "$TOKEN" >/dev/null

echo; echo "7. Roles, export and audit"
PEMAIL="e2e-partner-$R@example.com"
post /dashboard/users "{\"email\":\"$PEMAIL\",\"name\":\"E2E Partner\",\"role\":\"partner\",\"organisation\":\"MTN\",\"password\":\"PartnerPass-$R\"}" "$TOKEN" >/dev/null
PTOKEN=$(post /auth/login "{\"email\":\"$PEMAIL\",\"password\":\"PartnerPass-$R\"}" | json 'o.accessToken')
check "partner sees only confirmed numbers" "$(get "/dashboard/numbers?status=reported" "$PTOKEN" | json "o.items.every(n=>n.status==='confirmed')")" "true"
check "partner cannot open the review queue" "$(get /dashboard/review-queue "$PTOKEN" | json 'o.statusCode')" "403"
check "partner can export confirmed numbers (CSV)" "$(get /dashboard/export/confirmed.csv "$PTOKEN" | head -1 | cut -d, -f1)" "number"
check "the export is in the audit log" "$(get "/dashboard/audit-log?action=export&limit=5" "$TOKEN" | json "o.items.some(e=>e.actorEmail==='$PEMAIL')")" "true"
check "overview has figures" "$(get "/dashboard/overview?days=7" "$TOKEN" | json "o.totals.reportsReceived>0")" "true"
PID=$(get /dashboard/users "$TOKEN" | json "(o.find(u=>u.email==='$PEMAIL')||{}).id")
curl -s -m 30 -X DELETE "$BASE_URL/dashboard/users/$PID" -H "Authorization: Bearer $TOKEN" >/dev/null

echo; echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
