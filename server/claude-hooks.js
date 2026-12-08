'use strict';
// 把 Claude Code 的 hook 事件轉成辦公室狀態。
// 只用事件種類與工具類別產生通用描述，絕不顯示指令內容、檔名或對話內容。
const TOOL_LABEL = [
  [/^(Bash|PowerShell)$/, '執行指令'],
  [/^(Edit|MultiEdit|Write|NotebookEdit)$/, '修改程式'],
  [/^(Read|Grep|Glob|LS)$/, '閱讀程式碼'],
  [/^(WebFetch|WebSearch)$/, '查資料'],
  [/^(Task|Agent)$/, '分派子任務'],
  [/^TodoWrite$/, '整理待辦'],
];
const toolLabel = (name) => (TOOL_LABEL.find(([re]) => re.test(String(name || ''))) || [null, '處理中'])[1];

function mapHook(d) {
  const ev = String(d && d.hook_event_name || '');
  const ntype = String(d.notification_type || d.matcher || '');
  switch (ev) {
    case 'SessionStart': return { status: 'idle', message: 'Claude Code：已開啟，待命中' };
    case 'UserPromptSubmit': return { status: 'working', message: 'Claude Code：收到新指令，開始處理' };
    case 'PreToolUse':
    case 'PostToolUse': return { status: 'working', message: `Claude Code：${toolLabel(d.tool_name)}` };
    case 'PermissionRequest': return { status: 'waiting', message: 'Claude Code：等你核准操作' };
    case 'Notification':
      if (/permission/i.test(ntype) || /permission/i.test(String(d.message || ''))) return { status: 'waiting', message: 'Claude Code：等你核准操作' };
      if (/elicitation_dialog|agent_needs_input/i.test(ntype)) return { status: 'waiting', message: 'Claude Code：等你回答問題' };
      return null; // idle_prompt 等其他通知不改狀態
    case 'Stop': return { status: 'done', message: 'Claude Code：這一輪完成了' };
    case 'StopFailure': return { status: 'error', message: 'Claude Code：連線或額度錯誤，已中斷' };
    case 'SessionEnd': return { status: 'idle', message: 'Claude Code：已關閉' };
    default: return null;
  }
}

module.exports = { mapHook };
