'use strict';
// 連接器權杖管理
//   docker compose exec office node server/connectors-cli.js create "Dolly"
//   docker compose exec office node server/connectors-cli.js create "Dolly" --replace
//   docker compose exec office node server/connectors-cli.js list
//   docker compose exec office node server/connectors-cli.js revoke "Dolly"
const fs = require('fs');
const path = require('path');
const { ConnectorTokens } = require('./connectors');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const TEAM_FILE = process.env.TEAM_FILE || path.join(ROOT, 'config', 'team.json');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');

const [cmd, rawName, ...flags] = process.argv.slice(2);
const store = new ConnectorTokens(DATA_DIR);
const team = JSON.parse(fs.readFileSync(TEAM_FILE, 'utf8')).members.map((m) => m.name);
const canonical = (n) => team.find((t) => t.toLowerCase() === String(n || '').trim().toLowerCase());
const die = (msg) => { console.error(msg); process.exit(1); };

if (cmd === 'create') {
  const name = canonical(rawName);
  if (!name) die(`找不到成員「${rawName || ''}」。團隊名單：${team.join('、')}`);
  let token;
  try { token = store.create(name, { replace: flags.includes('--replace') }); } catch (e) { die(e.message); }
  const base = PUBLIC_URL || 'https://你的辦公室網址';
  const url = `${base}/mcp/${token}`;
  console.log(`
已建立「${name}」的連接器權杖。⚠ 這個網址只會顯示這一次，請直接複製給 ${name} 的 Grok Bot，不要存在別的地方。
${PUBLIC_URL ? '' : '（還沒設定 PUBLIC_URL，請把網址前半段換成你的辦公室網址）\n'}
──── 複製以下整段，貼給 ${name} 的 Grok Bot ────
Add this MCP server: ${url}

這個連接器讓你回報在「AI 虛擬辦公室」的工作狀態。請照連接器附帶的說明，在狀態改變時呼叫 report_status。
────────────────────────────────
`);
} else if (cmd === 'list') {
  const rows = store.list();
  if (!rows.length) console.log('目前沒有任何連接器權杖。');
  for (const r of rows) console.log(`${r.name}\t建立於 ${r.createdAt}`);
  const missing = team.filter((t) => !rows.some((r) => r.name === t));
  if (missing.length) console.log(`尚未建立：${missing.join('、')}`);
} else if (cmd === 'revoke') {
  const name = canonical(rawName) || rawName;
  console.log(store.revoke(name) ? `已撤銷「${name}」的權杖，立即生效。` : `「${name}」沒有權杖。`);
} else {
  console.log('用法：connectors-cli.js create <名字> [--replace] | list | revoke <名字>');
}
