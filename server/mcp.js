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
        instructions: `你在辦公室裡的身分是「${ctx.member}」。\n${instructions(ctx.staleMinutes)}`,
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: [toolDef(ctx.maxChars)] });
    case 'tools/call': {
      if (params.name !== 'report_status') return err(-32602, `Unknown tool: ${params.name}`);
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      const status = typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';
      if (!STATUSES.includes(status)) {
        return ok({ content: [{ type: 'text', text: `status 必須是 ${STATUSES.join(' / ')} 其中之一。` }], isError: true });
      }
      const message = sanitizeMessage(typeof args.message === 'string' ? args.message : '', ctx.maxChars);
      const m = ctx.state.update(ctx.member, status, message, 'real');
      if (!m) return ok({ content: [{ type: 'text', text: '這位成員已不在團隊名單上，請聯絡使用者。' }], isError: true });
      return ok({ content: [{ type: 'text', text: `已回報：${m.name} → ${LABELS[status]}${message ? `（${message}）` : ''}` }], isError: false });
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

module.exports = { handleBody, instructions };
