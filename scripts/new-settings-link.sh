#!/usr/bin/env bash
# Lost the settings link? Rotates the admin token (TOKEN secret), issues the named account a new settings link through
# the admin page, and saves both to gitignored files. The old settings/admin links stop working; calendar, bus and
# dismiss links are separate keys and keep working. Tokens are never printed.
# run: bash scripts/new-settings-link.sh 김보리 [roster.json to import right after]
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${1:?usage: bash scripts/new-settings-link.sh <account name> [roster.json]}"
BASE=https://commute-alarm.example.workers.dev
umask 077
case "$NAME" in *\'*) echo "이름에 작은따옴표는 쓸 수 없어요"; exit 1;; esac # it goes into a SQL string below

NEW=$(node -e 'console.log(require("crypto").randomBytes(24).toString("base64url"))')
printf '%s' "$NEW" | npx wrangler secret put TOKEN --env="" >/dev/null # production
printf '%s' "$NEW" > .admin-token
echo "관리자 토큰 교체됨 (.admin-token)"
sleep 15 # let the new secret reach the edge

ID=$(npx wrangler d1 execute commute-alarm --remote --json --command "SELECT id FROM users WHERE name = '$NAME'" 2>/dev/null | grep -o '"id": *"[^"]*"' | head -1 | cut -d'"' -f4)
[ -n "$ID" ] || { echo "계정 '$NAME'을 못 찾았어요"; exit 1; }
LINK=$(curl -s -X POST "$BASE/admin" --data-urlencode "t=$NEW" -d action=reset -d id="$ID" | grep -o "$BASE/?t=[A-Za-z0-9_-]*" | head -1)
[ -n "$LINK" ] || { echo "새 링크 발급 실패 (관리 페이지 응답을 확인해 주세요)"; exit 1; }
printf '%s\n' "$LINK" > .settings-link
echo "$NAME 새 설정 링크 저장됨 (.settings-link) — 열기: open \"\$(cat ~/commute-alarm/.settings-link)\""

if [ -n "${2:-}" ]; then T="$LINK" node scripts/import-roster.mjs "$2" "$BASE"; fi
