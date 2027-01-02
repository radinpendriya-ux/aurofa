#!/usr/bin/env bash
# Daily backup of the VPS apps (aurofa.com, syafaa.com) to Google Drive radinpendriya@gmail.com, encrypted with
# rclone crypt "radincrypt" (Drive folder "Backup VPS Aurofa Syafaa/", file names readable, contents .bin locked).
# Same pattern as Core / HRIS: 7 daily + 4 weekly + 3 monthly per item on Drive (retention.py), 3 copies on the VPS.
# Failure -> email to the owner through Resend. Installed as /opt/apps/backup/backup.sh, cron /etc/cron.d/apps-backup
# at 02.00 WIB. Restore: deploy/vps/README.md.
set -Eeuo pipefail
BASE=/opt/apps/backup
APPS=/opt/apps
REMOTE="radincrypt:"
LOCAL_KEEP=3
STAMP=$(TZ=Asia/Jakarta date +%Y-%m-%d_%H%M)
STEP="mulai"

notify() {
  local key
  key=$(sed -n 's/^RESEND_API_KEY=`\(.*\)`$/\1/p' "$APPS/env/aurofa.env")
  [ -n "$key" ] || return 0
  curl -s -m 20 https://api.resend.com/emails -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
    -d "{\"from\":\"VPS Aurofa <admin@aurofa.com>\",\"to\":[\"radinpendriya@gmail.com\"],\"subject\":\"Backup VPS GAGAL ($STAMP WIB)\",\"text\":\"Langkah: $STEP. Cek /opt/apps/backup/backup.log di VPS 103.181.142.88.\"}" > /dev/null || true
}
trap notify ERR

# upload <label> <file>: copy to Drive, keep LOCAL_KEEP locally, apply retention on Drive.
upload() {
  local label=$1 file=$2 dir="$BASE/files/$1"
  STEP="unggah $label"
  rclone copyto "$dir/$file" "$REMOTE$label/$file" --retries 5
  STEP="rapikan $label"
  ls -1t "$dir"/*_*.gz | tail -n +$((LOCAL_KEEP + 1)) | xargs -r rm --
  rclone lsf --files-only "$REMOTE$label" | python3 "$BASE/retention.py" | while read -r old; do
    rclone deletefile "$REMOTE$label/$old"
  done
  echo "$(date -u +%FT%TZ) OK $label $file $(du -h "$dir/$file" | cut -f1)"
}

# sqlite_one <label> <db>: consistent copy (.backup), integrity check, gzip, upload.
sqlite_one() {
  local label=$1 db=$2 dir="$BASE/files/$1" file="$1_${STAMP}.db.gz"
  mkdir -p "$dir"
  STEP="salin database $label"
  sqlite3 "$db" ".backup '$dir/tmp.db'"
  [ "$(sqlite3 "$dir/tmp.db" 'PRAGMA integrity_check')" = ok ]
  gzip -c "$dir/tmp.db" > "$dir/$file"
  rm "$dir/tmp.db"
  upload "$label" "$file"
}

# aurofa's data lives in Upstash KV (outside the VPS); a JSON copy of every key, read-only token.
kv_aurofa() {
  local dir="$BASE/files/aurofa-kv" file="aurofa-kv_${STAMP}.json.gz"
  mkdir -p "$dir"
  STEP="ekspor KV aurofa"
  docker run --rm -v "$APPS/env/aurofa.env:/e:ro" -v "$BASE/kv-export.mjs:/k.mjs:ro" node:24-alpine node --env-file=/e /k.mjs > "$dir/tmp.json"
  [ "$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))))' "$dir/tmp.json")" -gt 10 ]
  gzip -c "$dir/tmp.json" > "$dir/$file"
  rm "$dir/tmp.json"
  upload aurofa-kv "$file"
}

# Photos and voice notes of the Kasir's WhatsApp chats (the database only points at them).
kasir_media() {
  local dir="$BASE/files/kasir-wa" file="kasir-wa_${STAMP}.tar.gz"
  mkdir -p "$dir"
  STEP="arsip media kasir"
  tar -czf "$dir/$file" -C "$APPS/data/kasir" wa
  upload kasir-wa "$file"
}

# Secrets, origin certificates and the server setup, so a new VPS can be rebuilt from Drive alone.
config_one() {
  local dir="$BASE/files/config" file="config_${STAMP}.tar.gz"
  mkdir -p "$dir"
  STEP="arsip konfigurasi"
  tar -czf "$dir/$file" -C / opt/apps/env opt/apps/certs opt/apps/compose.yml opt/apps/Caddyfile opt/apps/backup/backup.sh \
    opt/apps/backup/kv-export.mjs opt/apps/backup/retention.py root/.config/rclone/rclone.conf etc/cron.d/apps-backup
  upload config "$file"
}

exec 9> "$BASE/.lock"
flock -n 9 || { echo "backup lain masih berjalan"; exit 0; }
sqlite_one syafaa "$APPS/data/syafaa/syafaa.db"
sqlite_one kasir "$APPS/data/kasir/kasir.db"
sqlite_one game "$APPS/data/game/game.db"
kasir_media
kv_aurofa
config_one
