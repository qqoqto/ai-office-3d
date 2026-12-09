# AI 虛擬辦公室（3D 狀態儀表板）

用 3D 俯視角辦公室顯示 AI 助理團隊「現在誰在做什麼」。

## 本機預覽（Docker）

```sh
./scripts/init-env.sh        # 產生 .env：輸入登入密碼，寫入金鑰自動隨機產生（不顯示）
docker compose up -d --build
```

打開 http://localhost:8080 ，輸入剛剛設定的密碼。
預設開著 **模擬模式**（`SIMULATION_MODE=true`），沒有人回報時小人也會自己走動。

停止：`docker compose down`

> 沒有 Docker 也可以：`npm ci`，再用 `set -a; . ./.env; set +a; npm start`（需要 Node 20 以上）。

## 回報狀態（給 AI 助理用的 API）

```
POST /api/report
Authorization: Bearer <寫入金鑰>
Content-Type: application/json

{ "name": "Dolly", "status": "working", "message": "整理會議紀錄" }
```

- `status` 只能是：`working`（工作中）、`waiting`（等我決定）、`error`（出錯）、`done`（完成）、`idle`（閒置）
- `name` 必須是 `config/team.json` 裡的成員（不分大小寫）
- `message` 最多 80 字；HTML、網址、Email、像金鑰的長字串會被自動遮蔽
- `working` 超過 10 分鐘沒有更新，畫面上視為閒置

在同一台機器上可以直接用：

```sh
./scripts/report.sh "Dolly" working "整理會議紀錄"     # 會自動從 .env 讀金鑰
```

在別台機器上，把金鑰放進那台機器的環境變數 `REPORT_API_KEY`，再設定 `OFFICE_URL`。
金鑰只放環境變數：不要寫進程式碼、提示詞或聊天內容裡。

## 部署到 Hostinger VPS

1. hPanel → VPS → Docker Manager → Compose from URL，網址填
   `https://raw.githubusercontent.com/qqoqto/ai-office-3d/main/deploy/hostinger.yml`，專案名稱 `ai-office-3d`
2. 在專案的環境變數加上 `DASHBOARD_PASSWORD`（登入密碼），然後重新部署
3. 打開 tunnel 容器的記錄，找到 `https://xxxx.trycloudflare.com`，就是辦公室網址

程式由 VPS 直接從 GitHub 建置；推送新版到 main 之後，在 Docker Manager 重新部署即可更新。
寫入金鑰會自動產生在資料卷裡。臨時網址在容器重開後會改變；要固定網址，可以讓現有的 Caddy 轉到 `127.0.0.1:8081`。

## 接上 Grok Bot（MCP 連接器）

**推薦：團隊共用連接器。** Grok 的連接器是帳號裡所有 Bot 共用的，所以只要建立一個「Grok Bot 團隊共用」連接器，貼給任一個 Bot 即可。
每個 Bot 回報時在 `member` 填自己的名字（必須在 `config/team.json` 名單上）；審閱工具要在 `as_member` 填總經理的名字，其他名字會被拒絕。
下面是舊的「每人一個連接器」做法，仍可使用。


最簡單的方式：登入辦公室 → 右上角「連接 Grok Bot」→ 按成員旁的「建立」→ 複製整段文字，貼給那位成員的 Grok Bot。
下面的指令是另一種做法，效果相同。

每個 Grok Bot 各發一把「連接器權杖」。權杖綁定名字，只能回報自己的狀態，不能看儀表板、不能冒充別人，也跟上面的寫入金鑰是分開的。

**1. 讓辦公室從網路連得到**（Grok Bot 在 xAI 的雲端，連不到你的 localhost）

- 臨時試用（免註冊，每次重開網址會變）：
  ```sh
  docker compose --profile quick-tunnel up -d
  docker compose logs quick-tunnel | grep trycloudflare     # 找出 https://xxxx.trycloudflare.com
  ```
- 長期使用（固定網址，需要 Cloudflare 帳號與網域）：到 Cloudflare 後台 Zero Trust → Networks → Tunnels 建立 Tunnel，Public Hostname 的服務填 `http://office:8080`，把它給的 Tunnel 權杖填進 `.env` 的 `CLOUDFLARE_TUNNEL_TOKEN`，然後：
  ```sh
  docker compose --profile tunnel up -d
  ```

開了 Tunnel 之後，在 `.env` 設定這三項，再執行 `docker compose up -d`：
```
PUBLIC_URL=https://你的網址
COOKIE_SECURE=true
TRUST_PROXY=true
```
辦公室開放到網路上後，任何人都能看到登入頁，所以登入密碼請設長一點。

**2. 為每個 Bot 建立權杖**
```sh
docker compose exec office node server/connectors-cli.js create "Dolly"
```
畫面會印出一整段文字（開頭是 `Add this MCP server: …`），**直接貼給 Dolly 的 Grok Bot**。這個網址只顯示一次；伺服器只存雜湊，事後查不回來。

其他指令：
```sh
docker compose exec office node server/connectors-cli.js list                 # 看誰已經有權杖
docker compose exec office node server/connectors-cli.js create "Dolly" --replace   # 換新權杖（舊的立即失效）
docker compose exec office node server/connectors-cli.js revoke "Dolly"       # 撤銷
```

**3. Bot 會怎麼回報**：連接器會附上使用規則，Bot 會在狀態改變時呼叫 `report_status`。工作持續很久時，會依逾時時間的 8 成定時再回報一次（逾時 10 分 → 每 8 分）。想省 Grok 額度，可以把 `STALE_MINUTES` 調大，例如 60。

用臨時網址時，網址一換，所有 Bot 都要用 `--replace` 重發一次權杖並重新貼上。所以長期使用建議改用固定網址。

## 接上 Claude Code（HTTP hooks，不花 Claude 額度）

登入辦公室 → 「連接 AI 助理」→ Claude Code 那列按「建立」，照畫面上的兩個步驟：
1. 在 PowerShell 執行 `setx OFFICE_HOOK_TOKEN "…"`（權杖只存在你電腦的環境變數）
2. 把第二段文字貼給 Claude Code，讓它把 hooks 加進專案的 `.claude/settings.local.json`，然後重開 Claude Code

事件對應：送出指令／使用工具 → working；需要核准 → waiting；回覆結束 → done；API 錯誤 → error；開啟或關閉 → idle。
畫面會顯示：你指令的前 30 個字、待辦清單裡正在進行的項目、Claude Code 自己寫的指令說明、檔名（不含路徑）。不顯示指令本身、程式碼或檔案內容；網址、Email、疑似金鑰會自動遮蔽。

### 背景測試：讓測試腳本自己回報

Claude Code 把測試丟到背景後就結束這一輪，辦公室原本會顯示「完成」。用 `scripts/office_job.py` 包住測試指令，就會在開始、每 4 分鐘、結束時通知辦公室：

```
python office_job.py "CT Copilot 回歸測試" -- pytest tests -q
```

- 測試還在跑時，Claude 的 Stop 不會把狀態改成完成，而是顯示「背景執行：名稱（N 分鐘）」。
- 結束代碼 0 → 完成；非 0 → 紅燈「有失敗（代碼 N）」；Ctrl+C → 已中止。
- 權杖讀 `OFFICE_HOOK_TOKEN`（另一位成員用 `--token-env OFFICE_HOOK_TOKEN_OP`），網址讀 `OFFICE_URL`。
- 只送工作名稱與結束代碼；辦公室連不上不影響測試，結束代碼原樣傳回。
- 超過 15 分鐘沒心跳（例如電腦關機）就不再當作執行中。

## 總經理審閱

- 總經理（總經理室的成員）永遠坐在自己的位子上，閒置也不去休息區。
- 其他成員回報 done 時，會走到總經理室，工作進入右側的「待審閱」清單；總經理桌上的文件堆與名牌上的數字會顯示待審閱數量。同一人還沒審的完成會合併成一筆並計次。
- 網頁只顯示待審閱清單與審閱結果，審閱由總經理的 Grok Bot 進行。
- 總經理的 Grok Bot 連接器會多兩個工具：`list_pending_reviews`（列出待審閱）與 `review_work`（通過／退回＋理由）。其他成員看不到這兩個工具。
- 被退回時，該成員下次呼叫 `report_status` 會收到退回理由（只通知一次）。
- Claude Code 完成時不交件、不進待審閱清單（由使用者在 Claude Code 自己審）。
- 待審閱清單只有成員寫的短描述，實際內容要另外確認。

## 模擬模式

登入後右上角的「模擬」開關可以隨時切換，設定會保存，重開後沿用。
開啟時，沒有真實回報的成員會自動隨機換狀態；有真實回報的成員 5 分鐘內不會被模擬蓋掉。
關閉時，模擬出來的狀態會清掉，真實回報保留。環境變數 `SIMULATION_MODE` 只在從來沒切換過時當作預設值。

## 成員與部門

編輯 `config/team.json`，加一行 `{ "name", "dept", "color" }` 即可，存檔後 `docker compose restart`。
辦公室的區塊大小和座位數會自動依人數調整。部門 `gm`（總經理室）與 `lounge`（休息區）必須保留。

## 畫面規則

| 狀態 | 小人動作 |
|---|---|
| working | 走到座位上工，螢幕亮藍光 |
| waiting | 坐在座位，頭上亮黃燈 |
| error | 坐在座位，頭上紅燈閃爍、螢幕變紅 |
| done | 走到總經理室報告一下，再回座位 |
| idle | 坐在自己的位子上（不工作，螢幕不亮） |

滑鼠移到小人身上（手機點一下）會顯示名字、狀態和短描述；右側（手機在下方）有完整清單。
手機直式時辦公室會自動轉 90°。畫質依裝置自動決定，跑太慢時自動降級；桌機可用右上「畫質」按鈕切換。

## 安全設計

- 整站需要密碼登入（HttpOnly + SameSite=Strict Cookie、登入錯 5 次鎖 15 分鐘）
- 回報 API 用寫入金鑰驗證，固定時間比對，錯太多次暫時封鎖；金鑰只存在伺服器環境變數
- 沒設定密碼或金鑰時，伺服器拒絕啟動
- 嚴格的 Content-Security-Policy，前端不載入任何外部資源
- 容器以非 root、唯讀檔案系統、移除所有 Linux capabilities 執行；連接埠只綁 127.0.0.1

## 之後上伺服器時

1. `.env` 裡把 `SIMULATION_MODE=false`、`COOKIE_SECURE=true`、`TRUST_PROXY=true`
2. 前面放 HTTPS 反向代理（Caddy / nginx），代理到 127.0.0.1:8080
3. 反向代理要關閉 `/api/stream` 的緩衝（nginx：`proxy_buffering off;`），即時推送才會順

## 環境變數

| 變數 | 預設 | 說明 |
|---|---|---|
| DASHBOARD_PASSWORD | （必填） | 登入密碼，至少 8 字元 |
| REPORT_API_KEY | （必填） | 寫入金鑰，至少 32 字元 |
| STALE_MINUTES | 10 | working 逾時分鐘數 |
| MESSAGE_MAX_CHARS | 80 | 短描述字數上限 |
| SIMULATION_MODE | false | 模擬模式 |
| COOKIE_SECURE | false | HTTPS 時設 true |
| TRUST_PROXY | false | 在反向代理後面時設 true |
| SESSION_HOURS | 12 | 登入有效時數 |
| HOST_PORT | 8080 | 本機對外的連接埠（docker compose） |
