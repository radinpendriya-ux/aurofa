#!/usr/bin/env bash
# Site watchdog on the VPS host, outside Docker (same idea as Core's scripts/site-watchdog.sh): every minute opens
# aurofa, syafaa and the Kasir through Cloudflare and directly on 127.0.0.1; after 3 failed minutes in a row it emails
# radinpendriya@gmail.com, reminds every 30 minutes while down, and emails again when it is back (with how long).
# Cron: /etc/cron.d/apps-watchdog. Test without sending: WATCHDOG_DRY_RUN=1 WATCHDOG_STATE=/tmp/wd site-watchdog.sh
set -uo pipefail
STATE=${WATCHDOG_STATE:-/var/lib/apps-watchdog}
FAILS_TO_ALERT=3
REMIND_MINUTES=30
TARGETS='aurofa.com|https://www.aurofa.com/api/model-config
aurofa (container)|http://127.0.0.1:3000/api/model-config
syafaa.com|https://syafaa.com/
syafaa (container)|http://127.0.0.1:3001/
kasir (container)|http://127.0.0.1:3002/kasir/
aurofa.com/game|https://www.aurofa.com/game/api/sehat
game (container)|http://127.0.0.1:3003/game/api/sehat'

mkdir -p "$STATE"
exec 9> "$STATE/.lock"
flock -n 9 || exit 0
now=$(date +%s)
wib() { TZ=Asia/Jakarta date -d "@$1" '+%d %b %H:%M WIB'; }

mail() {
  if [ "${WATCHDOG_DRY_RUN:-0}" = 1 ]; then printf 'MAIL: %s\n' "$1"; return 0; fi
  local key
  key=$(sed -n 's/^RESEND_API_KEY=`\(.*\)`$/\1/p' /opt/apps/env/aurofa.env)
  [ -n "$key" ] || return 1
  curl -s -m 20 -o /dev/null https://api.resend.com/emails -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
    -d "{\"from\":\"VPS Aurofa <admin@aurofa.com>\",\"to\":[\"radinpendriya@gmail.com\"],\"subject\":\"$1\",\"text\":\"$1\n\nVPS 103.181.142.88 (ssh aurofa-vps). Log: docker compose -f /opt/apps/compose.yml logs --tail 100\"}"
}

while IFS='|' read -r name url; do
  [ -n "$name" ] || continue
  id=$(printf '%s' "$name" | tr -c 'a-zA-Z0-9' '_')
  case "$url" in
    http://127.0.0.1:3000*) code=$(curl -s -o /dev/null -m 20 -H 'Host: www.aurofa.com' -w '%{http_code}' "$url") ;;
    http://127.0.0.1:3001*) code=$(curl -s -o /dev/null -m 20 -H 'Host: syafaa.com' -w '%{http_code}' "$url") ;;
    *) code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$url") ;;
  esac
  fails=$(cat "$STATE/$id.fails" 2>/dev/null || echo 0)
  if [ "$code" -ge 200 ] && [ "$code" -lt 400 ]; then
    if [ -f "$STATE/$id.down" ]; then
      since=$(cat "$STATE/$id.down")
      mail "PULIH: $name kembali normal ($(wib "$now"), mati $(( (now - since + 59) / 60 )) menit)"
      rm -f "$STATE/$id.down" "$STATE/$id.reminded"
    fi
    echo 0 > "$STATE/$id.fails"
    continue
  fi
  fails=$((fails + 1)); echo "$fails" > "$STATE/$id.fails"
  if [ "$fails" -eq "$FAILS_TO_ALERT" ]; then
    echo $((now - 120)) > "$STATE/$id.down"; echo "$now" > "$STATE/$id.reminded"
    mail "MATI: $name tidak menjawab 3 menit (kode $code, sejak $(wib $((now - 120))))"
  elif [ "$fails" -gt "$FAILS_TO_ALERT" ] && [ $((now - $(cat "$STATE/$id.reminded"))) -ge $((REMIND_MINUTES * 60)) ]; then
    echo "$now" > "$STATE/$id.reminded"
    mail "MASIH MATI: $name (kode $code, sejak $(wib "$(cat "$STATE/$id.down")"))"
  fi
done <<< "$TARGETS"
