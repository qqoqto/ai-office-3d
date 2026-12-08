#!/usr/bin/env sh
# 回報狀態：  REPORT_API_KEY=... ./scripts/report.sh "Dolly" working "整理會議紀錄"
# 金鑰只從環境變數讀（或同一台機器上的 .env），不要寫死在這個檔案裡。
set -eu
NAME="${1:?用法：report.sh 名字 狀態 [短描述]}"; STATUS="${2:?狀態：working/waiting/error/done/idle}"; MSG="${3:-}"
URL="${OFFICE_URL:-http://localhost:8080}"
if [ -z "${REPORT_API_KEY:-}" ] && [ -f "$(dirname "$0")/../.env" ]; then
  REPORT_API_KEY=$(grep -E '^REPORT_API_KEY=' "$(dirname "$0")/../.env" | head -1 | cut -d= -f2-)
fi
[ -n "${REPORT_API_KEY:-}" ] || { echo "請先設定環境變數 REPORT_API_KEY"; exit 1; }
BODY=$(python3 -c 'import json,sys; print(json.dumps({"name":sys.argv[1],"status":sys.argv[2],"message":sys.argv[3]}, ensure_ascii=False))' "$NAME" "$STATUS" "$MSG" 2>/dev/null \
  || node -e 'console.log(JSON.stringify({name:process.argv[1],status:process.argv[2],message:process.argv[3]}))' "$NAME" "$STATUS" "$MSG")
printf 'header = "Authorization: Bearer %s"\n' "$REPORT_API_KEY" | curl -sS -X POST "$URL/api/report" -K - \
  -H 'Content-Type: application/json' --data-binary "$BODY"
echo
