'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { TeamState, STATUSES } = require('./state');
const { sanitizeMessage } = require('./sanitize');
const { startSimulator } = require('./simulator');
const { safeEqual, Sessions, RateLimiter, parseCookies } = require('./auth');
const { ConnectorTokens } = require('./connectors');
const mcp = require('./mcp');

// ---------- 設定（全部來自環境變數）----------
const env = process.env;
const PORT = Number(env.PORT || 8080);
const PASSWORD = env.DASHBOARD_PASSWORD || '';
let WRITE_KEY = env.REPORT_API_KEY || '';
const STALE_MINUTES = Number(env.STALE_MINUTES || 10);
const MESSAGE_MAX = Number(env.MESSAGE_MAX_CHARS || 80);
const SIMULATION_DEFAULT = /^(1|true|yes|on)$/i.test(env.SIMULATION_MODE || '');
let SIMULATION = false;
const COOKIE_SECURE = /^(1|true|yes|on)$/i.test(env.COOKIE_SECURE || '');
const TRUST_PROXY = /^(1|true|yes|on)$/i.test(env.TRUST_PROXY || '');
const SESSION_HOURS = Number(env.SESSION_HOURS || 12);
const ROOT = path.resolve(__dirname, '..');
const TEAM_FILE = env.TEAM_FILE || path.join(ROOT, 'config', 'team.json');
const DATA_DIR = env.DATA_DIR || path.join(ROOT, 'data');

// 安全預設：沒有設定密碼或金鑰就不啟動
fs.mkdirSync(DATA_DIR, { recursive: true });
// 沒設定寫入金鑰時，自動產生一把存在資料夾裡（權限 600），不會印在畫面或記錄上
if (!WRITE_KEY) {
  const keyFile = path.join(DATA_DIR, 'report-api-key');
  try { WRITE_KEY = fs.readFileSync(keyFile, 'utf8').trim(); } catch {
    WRITE_KEY = require('crypto').randomBytes(32).toString('hex');
    fs.writeFileSync(keyFile, WRITE_KEY + '\n', { mode: 0o600 });
    console.log(`[office3d] 未設定 REPORT_API_KEY，已自動產生並存到 ${keyFile}`);
  }
}
const problems = [];
if (PASSWORD.length < 8) problems.push('DASHBOARD_PASSWORD 未設定或少於 8 個字元（請在環境變數設定登入密碼）');
if (WRITE_KEY.length < 32) problems.push('REPORT_API_KEY 未設定或少於 32 個字元（建議用 openssl rand -hex 32 產生）');
if (problems.length) { console.error('[設定錯誤]\n - ' + problems.join('\n - ')); process.exit(1); }

const state = new TeamState({ teamFile: TEAM_FILE, staleMinutes: STALE_MINUTES, dataDir: DATA_DIR });
// 模擬模式：網頁上可以切換；切換結果存在資料夾，重開後沿用。沒存過時才用 SIMULATION_MODE 環境變數
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
let stopSim = null;
function setSimulation(on, persist = true) {
  on = !!on;
  if (on && !stopSim) stopSim = startSimulator(state);
  if (!on && stopSim) { stopSim(); stopSim = null; state.resetSimulated(); }
  SIMULATION = on;
  if (persist) { try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ simulation: on })); } catch (e) { console.warn('[settings] 無法儲存：', e.message); } }
}
let savedSim = null;
try { savedSim = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')).simulation; } catch { /* 沒存過 */ }
setSimulation(typeof savedSim === 'boolean' ? savedSim : SIMULATION_DEFAULT, false);

const sessions = new Sessions(SESSION_HOURS);
const loginLimiter = new RateLimiter(5, 15 * 60_000);   // 每 IP 15 分鐘最多錯 5 次
const reportLimiter = new RateLimiter(120, 60_000);     // 每 IP 每分鐘最多 120 次回報
const badKeyLimiter = new RateLimiter(20, 15 * 60_000); // 金鑰錯太多次就暫時封鎖
const mcpLimiter = new RateLimiter(60, 60_000);
const hookLimiter = new RateLimiter(600, 60_000);       // Claude Code hook 每分鐘上限
const { mapHook } = require('./claude-hooks');
const hookSeen = new Map();         // 每個 Bot 每分鐘最多 60 次 MCP 請求
const connectors = new ConnectorTokens(DATA_DIR);

// ---------- 共用工具 ----------
const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
function send(res, code, body, headers = {}) {
  res.writeHead(code, { ...SEC_HEADERS, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
const clientIp = (req) => (TRUST_PROXY && (String(req.headers['cf-connecting-ip'] || '').trim() || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || req.socket.remoteAddress || '?';

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 寬鬆讀取：只保留前 keep 個位元組，其餘讀掉丟棄，不中斷連線（避免反向代理回 502）
function readBodyHead(req, keep, hardMax = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0, kept = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (kept < keep) { const part = c.subarray(0, keep - kept); chunks.push(part); kept += part.length; }
      if (size > hardMax) { req.pause(); resolve({ head: Buffer.concat(chunks).toString('utf8'), overflow: true }); }
    });
    req.on('end', () => resolve({ head: Buffer.concat(chunks).toString('utf8'), overflow: size > keep }));
    req.on('error', reject);
  });
}
// 內容太大時，只從開頭抓出需要的欄位
function pickHookFields(head) {
  const get = (k) => { const m = head.match(new RegExp(`"${k}"\\s*:\\s*"([^"]{0,80})"`)); return m ? m[1] : undefined; };
  return { hook_event_name: get('hook_event_name'), tool_name: get('tool_name'), notification_type: get('notification_type') };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveFile(res, baseDir, rel) {
  const full = path.resolve(baseDir, '.' + path.posix.normalize('/' + rel));
  if (!full.startsWith(baseDir + path.sep) && full !== baseDir) return send(res, 404, 'Not found');
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    const type = MIME[path.extname(full)] || 'application/octet-stream';
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': type, 'Cache-Control': type.startsWith('text/html') ? 'no-store' : 'private, max-age=300' });
    fs.createReadStream(full).pipe(res);
  });
}

const LOGIN_HTML = fs.readFileSync(path.join(ROOT, 'public', 'login', 'login.html'), 'utf8');
const PUBLIC_APP = path.join(ROOT, 'public', 'app');
const LOGIN_DIR = path.join(ROOT, 'public', 'login');
const THREE_DIR = path.join(ROOT, 'node_modules', 'three', 'build');
const COOKIE = 'office_sid';

function sessionCookie(token, maxAgeSec) {
  return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${COOKIE_SECURE ? '; Secure' : ''}`;
}

// ---------- SSE 即時推送 ----------
const clients = new Set();
function broadcast() {
  const payload = `event: state\ndata: ${JSON.stringify(state.snapshot({ simulation: SIMULATION }))}\n\n`;
  for (const c of clients) {
    if (!sessions.valid(c.token)) { c.res.end(); clients.delete(c); continue; }
    c.res.write(payload);
  }
}
state.on('change', broadcast);
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25_000).unref();

// ---------- MCP ----------
async function handleMcp(req, res, pathToken) {
  const ip = clientIp(req);
  if (badKeyLimiter.blocked(ip)) return json(res, 429, { error: '錯誤次數過多，請稍後再試' });
  const auth = String(req.headers.authorization || '');
  const token = pathToken || (auth.startsWith('Bearer ') ? auth.slice(7).trim() : '');
  const member = connectors.lookup(token);
  if (!member) { badKeyLimiter.hit(ip); return json(res, 401, { error: '連接器權杖無效' }); }
  // 瀏覽器發出的跨站請求一律拒絕（防 DNS rebinding）；伺服器對伺服器的請求沒有 Origin
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) return json(res, 403, { error: 'Origin 不允許' });
  if (req.method !== 'POST') return send(res, 405, '', { Allow: 'POST' });
  if (mcpLimiter.hit(member)) return json(res, 429, { jsonrpc: '2.0', id: null, error: { code: -32000, message: '請求太頻繁' } });
  let raw;
  try { raw = await readBody(req, 16 * 1024); } catch (e) { return json(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '內容太大' } }); }
  const out = mcp.handleBody(raw, { member, state, maxChars: MESSAGE_MAX, staleMinutes: STALE_MINUTES });
  if (out.code === 202) return send(res, 202, '');
  return json(res, out.code, out.body);
}

// ---------- Claude Code hooks ----------
async function handleClaudeHook(req, res) {
  const ip = clientIp(req);
  if (badKeyLimiter.blocked(ip)) return json(res, 429, {});
  const auth = String(req.headers.authorization || '');
  const member = connectors.lookup(auth.startsWith('Bearer ') ? auth.slice(7).trim() : '');
  if (!member) { badKeyLimiter.hit(ip); return json(res, 401, {}); }
  if (req.method !== 'POST') return send(res, 405, '', { Allow: 'POST' });
  if (hookLimiter.hit(member)) return json(res, 200, {});
  let data;
  try {
    const { head, overflow } = await readBodyHead(req, 256 * 1024);
    data = overflow ? pickHookFields(head) : JSON.parse(head);
  } catch { return json(res, 200, {}); }
  const next = mapHook(data || {});
  if (next) {
    // 相同狀態＋相同描述在 60 秒內不重複更新（工具呼叫很頻繁）
    const key = `${next.status}|${next.message}`;
    const prev = hookSeen.get(member);
    if (!prev || prev.key !== key || Date.now() - prev.at > 60_000) {
      hookSeen.set(member, { key, at: Date.now() });
      state.update(member, next.status, sanitizeMessage(next.message, MESSAGE_MAX), 'real', { via: 'hook' });
    }
  }
  return json(res, 200, {}); // 空回應：不影響 Claude Code 的任何決定
}

// ---------- 連接器管理（登入後才能用）----------
async function handleConnectorAdmin(req, res, p) {
  const team = [...state.members.values()].map((m) => m.name);
  if (p === '/api/connectors' && req.method === 'GET') {
    const rows = connectors.list();
    return json(res, 200, { members: team.map((name) => ({ name, createdAt: rows.find((r) => r.name === name)?.createdAt || null })) });
  }
  if (req.method !== 'POST') return json(res, 405, { error: '只接受 POST' });
  // 防跨站請求：必須是同源、JSON、且帶自訂標頭
  const origin = req.headers.origin;
  if ((origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) || req.headers['x-office-csrf'] !== '1') return json(res, 403, { error: '請求來源不正確' });
  let data; try { data = JSON.parse(await readBody(req, 1024)); } catch { return json(res, 400, { error: '格式錯誤' }); }
  const name = team.find((t) => t.toLowerCase() === String(data.name || '').trim().toLowerCase());
  if (!name) return json(res, 404, { error: '找不到這位成員' });
  if (p === '/api/connectors/create') {
    try { return json(res, 200, { name, token: connectors.create(name, { replace: !!data.replace }) }); }
    catch (e) { return json(res, 409, { error: e.message }); }
  }
  if (p === '/api/connectors/revoke') return json(res, 200, { name, revoked: connectors.revoke(name) });
  return json(res, 404, { error: 'Not found' });
}

// ---------- 路由 ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://local');
  const p = url.pathname;
  const token = parseCookies(req.headers.cookie)[COOKIE];
  const authed = sessions.valid(token);

  // 公開：健康檢查、登入頁
  if (p === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
  if (p === '/login' && req.method === 'GET') {
    if (authed) return send(res, 302, '', { Location: '/' });
    const err = url.searchParams.get('e');
    const msg = err === 'locked' ? '嘗試次數過多，請 15 分鐘後再試。' : err ? '密碼錯誤。' : '';
    return send(res, 200, LOGIN_HTML.replace('{{ERROR}}', msg), { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (p === '/login/login.css') return serveFile(res, LOGIN_DIR, 'login.css');
  if (p === '/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (loginLimiter.blocked(ip)) return send(res, 303, '', { Location: '/login?e=locked' });
    const body = new URLSearchParams(await readBody(req, 2048));
    if (safeEqual(body.get('password') || '', PASSWORD)) {
      loginLimiter.clear(ip);
      return send(res, 303, '', { Location: '/', 'Set-Cookie': sessionCookie(sessions.create(), SESSION_HOURS * 3600) });
    }
    loginLimiter.hit(ip);
    return send(res, 303, '', { Location: '/login?e=1' });
  }
  if (p === '/logout' && req.method === 'POST') {
    sessions.destroy(token);
    return send(res, 303, '', { Location: '/login', 'Set-Cookie': sessionCookie('', 0) });
  }

  // 回報 API：只認寫入金鑰（不需要登入）
  if (p === '/api/report') {
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: '只接受 POST' });
    const ip = clientIp(req);
    if (badKeyLimiter.blocked(ip)) return json(res, 429, { ok: false, error: '錯誤次數過多，請稍後再試' });
    const auth = String(req.headers.authorization || '');
    const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.headers['x-report-key'] || '');
    if (!given || !safeEqual(given, WRITE_KEY)) { badKeyLimiter.hit(ip); return json(res, 401, { ok: false, error: '金鑰無效' }); }
    if (reportLimiter.hit(ip)) return json(res, 429, { ok: false, error: '回報太頻繁' });
    let data;
    try { data = JSON.parse(await readBody(req, 4096)); } catch (e) { return json(res, e.code === 413 ? 413 : 400, { ok: false, error: '內容必須是 JSON，且小於 4KB' }); }
    const name = typeof data.name === 'string' ? data.name : '';
    const status = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';
    if (!STATUSES.includes(status)) return json(res, 400, { ok: false, error: `status 必須是 ${STATUSES.join(' / ')}` });
    if (!state.has(name)) return json(res, 404, { ok: false, error: '找不到這位成員，請先加到 config/team.json' });
    const member = state.update(name, status, sanitizeMessage(data.message ?? data.description ?? '', MESSAGE_MAX), 'real');
    return json(res, 200, { ok: true, member });
  }

  // MCP 連接器（給 Grok Bot 等 AI 助理用）：只認「連接器權杖」，權杖綁定成員
  if (p === '/mcp' || p.startsWith('/mcp/')) return handleMcp(req, res, p.startsWith('/mcp/') ? decodeURIComponent(p.slice(5)) : '');

  // Claude Code HTTP hooks：用連接器權杖驗證，事件自動轉成狀態（不花 Claude 額度）
  if (p === '/hooks/claude-code') return handleClaudeHook(req, res);

  // 以下全部需要登入
  if (!authed) {
    if (p.startsWith('/api/')) return json(res, 401, { ok: false, error: '請先登入' });
    return send(res, 302, '', { Location: '/login' });
  }
  if (p === '/api/state') return json(res, 200, state.snapshot({ simulation: SIMULATION }));
  if (p.startsWith('/api/connectors')) return handleConnectorAdmin(req, res, p);
  if (p === '/api/reviews/decide') {
    if (req.method !== 'POST') return json(res, 405, { error: '只接受 POST' });
    const origin = req.headers.origin;
    if ((origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) || req.headers['x-office-csrf'] !== '1') return json(res, 403, { error: '請求來源不正確' });
    let data; try { data = JSON.parse(await readBody(req, 1024)); } catch { return json(res, 400, { error: '格式錯誤' }); }
    const r = state.decideReview(String(data.id || ''), String(data.decision || ''), sanitizeMessage(String(data.note || ''), MESSAGE_MAX), '你（網頁）');
    return json(res, r.error ? 409 : 200, r);
  }
  if (p === '/api/simulation') {
    if (req.method !== 'POST') return json(res, 405, { error: '只接受 POST' });
    const origin = req.headers.origin;
    if ((origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) || req.headers['x-office-csrf'] !== '1') return json(res, 403, { error: '請求來源不正確' });
    let data; try { data = JSON.parse(await readBody(req, 256)); } catch { return json(res, 400, { error: '格式錯誤' }); }
    setSimulation(!!data.enabled);
    broadcast();
    return json(res, 200, { simulation: SIMULATION });
  }
  if (p === '/api/stream') {
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(state.snapshot({ simulation: SIMULATION }))}\n\n`);
    const c = { res, token }; clients.add(c);
    req.on('close', () => clients.delete(c));
    return;
  }
  if (p === '/' || p === '/index.html') return serveFile(res, PUBLIC_APP, 'index.html');
  if (p.startsWith('/app/')) return serveFile(res, PUBLIC_APP, p.slice(5));
  if (p === '/vendor/three.module.js') return serveFile(res, THREE_DIR, 'three.module.min.js');
  return send(res, 404, 'Not found');
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { state.flush(); process.exit(0); });

http.createServer((req, res) => {
  handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) json(res, e.code === 413 ? 413 : 500, { ok: false, error: '伺服器錯誤' }); });
}).listen(PORT, () => {
  console.log(`[office3d] http://localhost:${PORT}  成員 ${state.members.size} 位  逾時 ${STALE_MINUTES} 分  模擬模式 ${SIMULATION ? '開' : '關'}  連接器 ${connectors.list().length} 個`);
});
