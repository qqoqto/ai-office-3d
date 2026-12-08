'use strict';
// 最小化的 MCP 伺服器（Streamable HTTP 傳輸、無狀態、只回 JSON）。
// 只提供一個工具 report_status；成員身分由權杖決定，模型無法指定別人的名字。
const { STATUSES } = require('./state');
const { sanitizeMessage } = require('./sanitize');

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LABELS = { working: '工作中', waiting: '等我決定', error: '出錯', done: '完成', idle: '閒置' };

// 定時回報間隔取逾時時間的 8 成（逾時 10 分 → 每 8 分回報一次），盡量少呼叫、省 Bot 額度
function instructions(stale) {
  const beat = Math.max(1, Math.floor(stale * 0.8));
  return [
    '這個連接器讓你在「AI 虛擬辦公室」回報自己的工作狀態，請把以下當成長期規則：',
    '- 只在狀態改變時呼叫 report_status，不要重複回報相同狀態。',
    '- 開始做一件工作：status=working，message 用一句話說明在做什麼。',
    '- 需要使用者決定或核准：status=waiting。遇到錯誤卡住：status=error。',
    '- 工作完成：status=done。沒有工作：status=idle。',
    `- 唯一例外：同一件工作持續超過 ${beat} 分鐘，每 ${beat} 分鐘再回報一次 working（超過 ${stale} 分鐘沒更新會被視為閒置）。`,
    '- message 只寫一般性描述，最多 80 字；不要放網址、密碼、金鑰、個資或客戶資料。',
  ].join('\n');
}

function toolDef(maxChars) {
  return {
    name: 'report_status',
    title: '回報辦公室狀態',
    description: '回報你目前在 AI 虛擬辦公室的工作狀態。只在狀態改變時呼叫（長時間工作的定時回報規則見伺服器說明）。',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: STATUSES, description: 'working=工作中、waiting=等使用者決定、error=出錯、done=完成、idle=閒置' },
        message: { type: 'string', maxLength: maxChars, description: `一句一般性的短描述（最多 ${maxChars} 字），不要包含機密` },
      },
      required: ['status'],
      additionalProperties: false,
    },
    annotations: { title: '回報辦公室狀態', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
}

// 處理一則 JSON-RPC 訊息；通知（沒有 id）回傳 null
function handleMessage(msg, ctx) {
  const isObj = msg && typeof msg === 'object' && !Array.isArray(msg);
  if (!isObj || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return isObj && 'result' in msg ? null : { jsonrpc: '2.0', id: isObj && msg.id != null ? msg.id : null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const hasId = 'id' in msg && msg.id !== null;
  if (!hasId) return null; // notifications/initialized 等通知
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

  switch (msg.method) {
    case 'initialize': {
      const v = SUPPORTED_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED_VERSIONS[0];
      return ok({
        protocolVersion: v,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ai-office-3d', title: 'AI 虛擬辦公室', version: '1.1.0' },
        instructions: ctx.member === TEAM ? teamInstructions(ctx) : `你在辦公室裡的身分是「${ctx.member}」。\n${instructions(ctx.staleMinutes)}${ctx.state.isGM(ctx.member) ? GM_INSTRUCTIONS : ''}`,
      });
    }
    case 'ping': return ok({});
    case 'tools/list': {
      if (ctx.member !== TEAM) return ok({ tools: [toolDef(ctx.maxChars), ...(ctx.state.isGM(ctx.member) ? gmTools(ctx.maxChars) : [])] });
      // 團隊模式：回報要帶 member；審閱要帶 as_member（必須是總經理）
      const rs = toolDef(ctx.maxChars);
      const withAlias = (list) => list.flatMap((n) => [n, ...ctx.state.aliasLabels(n)]);
      rs.inputSchema.properties = { member: { type: 'string', enum: withAlias(ctx.state.teamNames()), description: '你自己的名字' }, ...rs.inputSchema.properties };
      rs.inputSchema.required = ['member', 'status'];
      const gm = gmTools(ctx.maxChars).map((t) => {
        t.inputSchema.properties = { as_member: { type: 'string', enum: withAlias(ctx.state.gmNames()), description: '總經理的名字（只有總經理可以審閱）' }, ...t.inputSchema.properties };
        t.inputSchema.required = ['as_member', ...(t.inputSchema.required || [])];
        return t;
      });
      return ok({ tools: [rs, ...gm] });
    }
    case 'tools/call': {
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      let who = ctx.member;
      if (ctx.member === TEAM) {
        const raw = params.name === 'report_status' ? args.member : args.as_member;
        who = ctx.state.canonical(String(raw || ''));
        const allowed = params.name === 'report_status' ? ctx.state.teamNames() : ctx.state.gmNames();
        if (!who || !allowed.includes(who)) {
          return ok({ content: [{ type: 'text', text: params.name === 'report_status'
            ? `找不到「${raw || ''}」。member 要填你自己的名字，名單：${ctx.state.teamNames().join('、')}。不在名單上的話，請使用者把你加進辦公室。`
            : '只有總經理可以使用審閱工具。' }], isError: true });
        }
      }
      const isGM = ctx.state.isGM(who);
      const text = (t, isError = false) => ok({ content: [{ type: 'text', text: t }], isError });
      if (params.name === 'list_pending_reviews' && isGM) {
        const list = ctx.state.pendingReviews().filter((r) => !r.userOnly); // Claude Code 的項目由使用者在網頁審
        if (!list.length) return text('目前沒有待審閱的工作。');
        return text(`待審閱 ${list.length} 筆：\n` + list.map((r) => `- id=${r.id}｜${r.name}｜${r.message || '（沒有描述）'}${r.count > 1 ? `（共完成 ${r.count} 次，這是最新一次）` : ''}｜完成於 ${fmtTime(r.doneAt)}`).join('\n'));
      }
      if (params.name === 'review_work' && isGM) {
        const note = sanitizeMessage(typeof args.note === 'string' ? args.note : '', ctx.maxChars);
        const r = ctx.state.decideReview(String(args.id || ''), String(args.decision || ''), note, who, { byGM: true });
        if (r.error) return text(r.error, true);
        return text(`已${r.review.status === 'approved' ? '通過' : '退回'}：${r.review.name} 的「${r.review.message || '（沒有描述）'}」${note ? `（${note}）` : ''}`);
      }
      if (params.name !== 'report_status') return err(-32602, `Unknown tool: ${params.name}`);
      const status = typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';
      if (!STATUSES.includes(status)) {
        return ok({ content: [{ type: 'text', text: `status 必須是 ${STATUSES.join(' / ')} 其中之一。` }], isError: true });
      }
      const message = sanitizeMessage(typeof args.message === 'string' ? args.message : '', ctx.maxChars);
      const m = ctx.state.update(who, status, message, 'real');
      if (!m) return ok({ content: [{ type: 'text', text: '這位成員已不在團隊名單上，請聯絡使用者。' }], isError: true });
      let reply = `已回報：${m.name} → ${LABELS[status]}${message ? `（${message}）` : ''}`;
      const back = ctx.state.takeRejections(m.name);
      if (back.length) reply += '\n\n⚠ 總經理退回了你的工作，請修正後重新回報 done：\n' + back.map((r) => `- 「${r.message || '（沒有描述）'}」→ ${r.note || '（沒有附理由）'}`).join('\n');
      return text(reply);
    }
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    default: return err(-32601, `Method not found: ${msg.method}`);
  }
}

function handleBody(raw, ctx) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { code: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } } }; }
  const batch = Array.isArray(parsed);
  const msgs = batch ? parsed : [parsed];
  if (!msgs.length || msgs.length > 20) return { code: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } } };
  const out = msgs.map((m) => handleMessage(m, ctx)).filter(Boolean);
  if (!out.length) return { code: 202, body: null };
  return { code: 200, body: batch ? out : out[0] };
}

const GM_INSTRUCTIONS = [
  '',
  '你是總經理，負責審閱其他成員完成的工作：',
  '- 其他成員回報完成（done）時，工作會進入待審閱清單。',
  '- 有空時呼叫 list_pending_reviews 取得清單，逐筆判斷後呼叫 review_work：approved（通過）或 rejected（退回），並附一句理由。',
  '- 清單只有成員自己寫的短描述；需要看實際內容時，請向該成員或使用者確認後再決定，不要憑空判斷。',
  '- 退回的理由會在該成員下次回報狀態時告訴它。理由只寫一般性描述，不要放機密。',
].join('\n');

function gmTools(maxChars) {
  return [
    {
      name: 'list_pending_reviews',
      title: '列出待審閱工作',
      description: '列出其他成員完成、等待總經理審閱的工作（id、成員、短描述、完成時間）。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: '列出待審閱工作', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'review_work',
      title: '審閱工作',
      description: '對一筆待審閱工作做出決定：approved（通過）或 rejected（退回），並附一句理由。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'list_pending_reviews 給的 id' },
          decision: { type: 'string', enum: ['approved', 'rejected'] },
          note: { type: 'string', maxLength: maxChars, description: `一句理由（最多 ${maxChars} 字），不要包含機密` },
        },
        required: ['id', 'decision'],
        additionalProperties: false,
      },
      annotations: { title: '審閱工作', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  ];
}

const TEAM = '*team*'; // 團隊共用連接器（Grok Bot 的連接器是所有 Bot 共用的）

function teamInstructions(ctx) {
  const label = (n) => { const a = ctx.state.aliasLabels(n); return a.length ? `${n}（也可填：${a.join('、')}）` : n; };
  const names = ctx.state.teamNames().map(label), gms = ctx.state.gmNames().map(label);
  return [
    '這是 Grok Bot 團隊共用的連接器，所有 Bot 都用同一個。',
    `每次呼叫 report_status 都要在 member 填「你自己的名字」，名單：${names.join('、')}。不要用別人的名字回報。`,
    '如果你的名字不在名單上，請告訴使用者，請他把你加進辦公室名單。',
    instructions(ctx.staleMinutes),
    '',
    `審閱工具（list_pending_reviews、review_work）只有總經理（${gms.join('、') || '無'}）可以使用，呼叫時 as_member 填總經理的名字。其他 Bot 不要使用。`,
    GM_INSTRUCTIONS,
  ].join('\n');
}

const fmtTime = (ts) => new Date(ts).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });

module.exports = { handleBody, instructions, TEAM };
