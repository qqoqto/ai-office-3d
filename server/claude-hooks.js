'use strict';
// 把 Claude Code 的 hook 事件轉成辦公室狀態。
// 顯示「看得懂又不洩漏內容」的描述：指令前幾個字、待辦清單目前項目、指令說明、檔名（不含路徑）。
// 不顯示檔案內容、指令本身（command）、程式碼；網址與疑似金鑰會再由 sanitizeMessage 遮蔽。

const PROMPT_CHARS = 30;
const memo = new Map(); // 每位成員：{ prompt, todo, busy, jobs }
const JOB_IDLE_MS = 15 * 60_000;   // 背景工作超過 15 分鐘沒心跳就當作已結束（例如電腦關機）
const JOB_MAX_MS = 12 * 3600_000;  // 最長追蹤 12 小時

const short = (s, n) => { const a = Array.from(String(s || '').replace(/\s+/g, ' ').trim()); return a.length > n ? a.slice(0, n).join('') + '…' : a.join(''); };
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';

function toolText(name, input = {}) {
  const n = String(name || '');
  if (/^(Bash|PowerShell)$/.test(n)) return input.description ? `執行：${short(input.description, 50)}` : '執行指令';
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(n)) return input.file_path || input.notebook_path ? `修改 ${base(input.file_path || input.notebook_path)}` : '修改程式';
  if (/^Read$/.test(n)) return input.file_path ? `閱讀 ${base(input.file_path)}` : '閱讀程式碼';
  if (/^(Grep|Glob|LS)$/.test(n)) return '搜尋程式碼';
  if (/^(WebFetch|WebSearch)$/.test(n)) return '查資料';
  if (/^(Task|Agent)$/.test(n)) return input.description ? `分派子任務：${short(input.description, 40)}` : '分派子任務';
  if (/^TodoWrite$/.test(n)) return '整理待辦';
  return '處理中';
}

// 待辦清單裡「進行中」的那一項
function currentTodo(input = {}) {
  const list = Array.isArray(input.todos) ? input.todos : [];
  const t = list.find((x) => x && x.status === 'in_progress');
  return t ? short(t.activeForm || t.content, 50) : '';
}

// 背景工作（測試腳本透過 office_job.py 回報）
function liveJobs(m) {
  if (!m.jobs) m.jobs = new Map();
  const now = Date.now();
  for (const [id, j] of m.jobs) if (now - j.seen > JOB_IDLE_MS || now - j.start > JOB_MAX_MS) m.jobs.delete(id);
  return m.jobs;
}
function jobText(jobs) {
  const list = [...jobs.values()];
  const first = list[list.length - 1];
  const mins = Math.floor((Date.now() - first.start) / 60_000);
  const more = list.length > 1 ? `等 ${list.length} 項` : '';
  return `背景執行：${first.name}${more}（${mins} 分鐘）`;
}
function jobEvent(d, m) {
  const jobs = liveJobs(m);
  const id = short(d.job_id, 40);
  const name = short(d.job || '背景工作', 30) || '背景工作';
  if (!id) return null;
  const phase = String(d.phase || '');
  if (phase === 'start') { jobs.set(id, { name, start: Date.now(), seen: Date.now() }); return { status: 'working', message: jobText(jobs) }; }
  if (phase === 'heartbeat') {
    const j = jobs.get(id);
    if (j) j.seen = Date.now(); else jobs.set(id, { name, start: Date.now(), seen: Date.now() });
    // Claude 正在做別的事（5 分鐘內有動作）時不搶畫面
    const claudeActive = m.busy && Date.now() - (m.busyAt || 0) < 5 * 60_000;
    return claudeActive ? null : { status: 'working', message: jobText(jobs) };
  }
  if (phase === 'end') {
    jobs.delete(id);
    const code = Number.isInteger(d.exit_code) ? d.exit_code : Number.parseInt(d.exit_code, 10);
    if (code === 0) return { status: 'done', message: `完成：${name}` };
    if (code === 130) return { status: 'waiting', message: `已中止：${name}` };
    return { status: 'error', message: `${name} 結束，有失敗（代碼 ${Number.isFinite(code) ? code : '?'}）` };
  }
  return null;
}

function mapHook(d, member = '') {
  const ev = String(d && d.hook_event_name || '');
  const ntype = String(d.notification_type || d.matcher || '');
  const m = memo.get(member) || {}; memo.set(member, m);
  const input = d.tool_input && typeof d.tool_input === 'object' ? d.tool_input : {};
  if (ev === 'OfficeJob') return jobEvent(d, m);
  if (/^(UserPromptSubmit|PreToolUse|PermissionRequest)$/.test(ev)) { m.busy = true; m.busyAt = Date.now(); }
  if (/^(Stop|StopFailure|SessionEnd)$/.test(ev)) m.busy = false;
  switch (ev) {
    case 'SessionStart': m.prompt = ''; m.todo = ''; return { status: 'idle', message: '已開啟，待命中' };
    case 'UserPromptSubmit':
      m.prompt = short(d.prompt, PROMPT_CHARS); m.todo = '';
      return { status: 'working', message: m.prompt ? `收到指令：${m.prompt}` : '收到新指令，開始處理' };
    case 'PreToolUse': {
      if (d.tool_name === 'TodoWrite') { const t = currentTodo(input); if (t) m.todo = t; else if (Array.isArray(input.todos) && input.todos.every((x) => x.status === 'completed')) m.todo = ''; }
      const what = toolText(d.tool_name, input);
      // 有待辦項目時，主要顯示「正在做哪一項」
      return { status: 'working', message: m.todo ? `${m.todo}｜${what}` : what };
    }
    case 'PermissionRequest': return { status: 'waiting', message: `等你核准：${toolText(d.tool_name, input)}` };
    case 'Notification':
      if (/permission/i.test(ntype) || /permission/i.test(String(d.message || ''))) return { status: 'waiting', message: '等你核准操作' };
      if (/elicitation_dialog|agent_needs_input/i.test(ntype)) return { status: 'waiting', message: '等你回答問題' };
      return null; // idle_prompt 等其他通知不改狀態
    case 'Stop':
      // Claude 回覆完了，但測試還在背景跑：維持「工作中」，等測試自己回報結果
      if (liveJobs(m).size) return { status: 'working', message: jobText(m.jobs) };
      return { status: 'done', message: m.prompt ? `完成：${m.prompt}` : '這一輪完成了' };
    case 'StopFailure': return { status: 'error', message: '連線或額度錯誤，已中斷' };
    case 'SessionEnd':
      m.prompt = ''; m.todo = '';
      if (liveJobs(m).size) return { status: 'working', message: jobText(m.jobs) };
      return { status: 'idle', message: '已關閉' };
    default: return null;
  }
}

module.exports = { mapHook };
