#!/usr/bin/env sh
# 產生 .env：寫入金鑰自動隨機產生、密碼由你輸入；兩者都不會顯示在螢幕上。
set -eu
cd "$(dirname "$0")/.."
if [ -f .env ]; then echo ".env 已存在，為了安全不覆蓋。要重產請先自行刪除 .env。"; exit 1; fi
command -v openssl >/dev/null || { echo "需要 openssl"; exit 1; }
printf "設定登入密碼（至少 8 字元，輸入時不會顯示）："; stty -echo; read -r PW1; stty echo; echo
printf "再輸入一次："; stty -echo; read -r PW2; stty echo; echo
[ "$PW1" = "$PW2" ] || { echo "兩次密碼不同"; exit 1; }
[ "${#PW1}" -ge 8 ] || { echo "密碼至少 8 個字元"; exit 1; }
umask 077
KEY=$(openssl rand -hex 32)
sed -e "s|^DASHBOARD_PASSWORD=.*|DASHBOARD_PASSWORD=${PW1}|" -e "s|^REPORT_API_KEY=.*|REPORT_API_KEY=${KEY}|" .env.example > .env
unset PW1 PW2 KEY
echo "已建立 .env（權限 600）。寫入金鑰已存進去，需要給 AI 助理用時，請在伺服器上直接讀 .env，不要貼到聊天或程式碼裡。"
