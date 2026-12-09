// 「連接 Grok Bot」對話框：建立／重新產生／撤銷連接器權杖
const $ = (s) => document.querySelector(s);
const dlg = $('#conn-dialog');
const api = (path, body) => fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-CSRF': '1' }, body: JSON.stringify(body), credentials: 'same-origin' } : { credentials: 'same-origin' })
  .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `錯誤 ${r.status}`); return d; });

function pasteText(name, token) {
  return `Add this MCP server: ${location.origin}/mcp/${token}\n\n這個連接器讓你回報在「AI 虛擬辦公室」的工作狀態（你的身分是 ${name}）。請照連接器附帶的說明，在狀態改變時呼叫 report_status。`;
}

// 每個 Claude Code 成員用自己的環境變數名稱，例如 OP Claude Code → OFFICE_HOOK_TOKEN_OP
const envName = (name) => { if (/^(cc )?claude code$/i.test(name)) return 'OFFICE_HOOK_TOKEN'; // CT Copilot 沿用原本的變數名稱
  return envName2(name); };
const envName2 = (name) => { const pre = name.replace(/claude code/i, '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, ''); return pre ? `OFFICE_HOOK_TOKEN_${pre}` : 'OFFICE_HOOK_TOKEN'; };

function claudeCodeSteps(token, name) {
  const ev = envName(name);
  const hook = { type: 'http', url: `${location.origin}/hooks/claude-code`, timeout: 5, headers: { Authorization: `Bearer $${ev}` }, allowedEnvVars: [ev] };
  const g = (matcher) => [matcher ? { matcher, hooks: [hook] } : { hooks: [hook] }];
  const settings = { hooks: {
    SessionStart: g(), UserPromptSubmit: g(), PreToolUse: g('*'), PermissionRequest: g('*'),
    Notification: g(), Stop: g(), StopFailure: g(), SessionEnd: g(),
  } };
  return {
    step1: `setx ${ev} "${token}"`,
    step2: `請在這個專案的 .claude/settings.local.json 加入下面的 hooks 設定（檔案已存在就合併，不要刪掉原有設定），完成後告訴我。\n\n${JSON.stringify(settings, null, 2)}`,
  };
}

function teamPasteText(token) {
  return `Add this MCP server: ${location.origin}/mcp/${token}\n\n這是「AI 虛擬辦公室」的團隊共用連接器，所有 Grok Bot 共用。每次呼叫 report_status 時，member 一定要填你自己的名字，不要用別人的名字。請照連接器附帶的說明，在狀態改變時回報。`;
}

function showResult(name, token) {
  if (name === '*team*') {
    $('#conn-extra').hidden = true;
    $('#conn-text').value = teamPasteText(token);
    document.querySelector('#conn-result .dlg-warn').textContent = '請現在複製，關閉後就看不到了。貼給任何一個 Grok Bot 就好（Grok 的連接器所有 Bot 共用）：';
    $('#conn-result').hidden = false; $('#conn-text').select(); return;
  }
  const isCC = /claude code/i.test(name);
  $('#conn-extra').hidden = !isCC;
  if (isCC) {
    const st = claudeCodeSteps(token, name);
    $('#conn-text').value = st.step1;
    $('#conn-extra-title').textContent = '步驟 2：把下面這段貼給 Claude Code（裡面沒有權杖），讓它幫你加好設定，然後重開 Claude Code：';
    $('#conn-text2').value = st.step2;
    document.querySelector('#conn-result .dlg-warn').textContent = '步驟 1：在 Windows 的 PowerShell 執行這一行（只顯示這一次，請自己執行，不要貼給任何 AI）：';
  } else {
    $('#conn-text').value = pasteText(name, token);
    document.querySelector('#conn-result .dlg-warn').textContent = '請現在複製，關閉後就看不到了：';
  }
  $('#conn-result').hidden = false; $('#conn-text').select();
}

async function refresh() {
  const ul = $('#conn-list'); ul.textContent = '';
  const { members, team } = await api('/api/connectors');
  const rows = [{ name: '*team*', label: 'Grok Bot 團隊共用（推薦）', createdAt: team?.createdAt }, ...members];
  for (const m of rows) {
    const li = document.createElement('li');
    const n = document.createElement('span'); n.className = 'c-name'; n.textContent = m.label || m.name;
    if (m.name === '*team*') li.classList.add('team');
    const st = document.createElement('span'); st.className = 'c-state' + (m.createdAt ? ' on' : '');
    st.textContent = m.createdAt ? `已建立 ${new Date(m.createdAt).toLocaleDateString('zh-TW')}` : '尚未建立';
    const make = document.createElement('button'); make.className = 'btn primary'; make.type = 'button';
    make.textContent = m.createdAt ? '重新產生' : '建立';
    make.onclick = async () => {
      if (m.createdAt && !confirm(`重新產生後，${m.label || m.name} 目前的連接器會立刻失效，需要把新網址再貼一次。確定嗎？`)) return;
      try { const r = await api('/api/connectors/create', { name: m.name, replace: !!m.createdAt }); showResult(r.name, r.token); refresh(); }
      catch (e) { alert(e.message); }
    };
    li.append(n, st, make);
    if (m.createdAt) {
      const rv = document.createElement('button'); rv.className = 'btn danger'; rv.type = 'button'; rv.textContent = '撤銷';
      rv.onclick = async () => { if (!confirm(`撤銷「${m.label || m.name}」的連接器？用它的 Bot 將無法再回報狀態。`)) return; try { await api('/api/connectors/revoke', { name: m.name }); refresh(); } catch (e) { alert(e.message); } };
      li.append(rv);
    }
    ul.append(li);
  }
}

$('#conn-btn').addEventListener('click', () => { $('#conn-result').hidden = true; $('#conn-text').value = ''; dlg.showModal(); refresh().catch((e) => alert(e.message)); });
$('#conn-close').addEventListener('click', () => { $('#conn-text').value = ''; dlg.close(); });
dlg.addEventListener('close', () => { $('#conn-text').value = ''; $('#conn-text2').value = ''; $('#conn-result').hidden = true; });
$('#conn-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#conn-text').value); $('#conn-copy').textContent = '已複製'; setTimeout(() => { $('#conn-copy').textContent = '複製'; }, 1500); }
  catch { $('#conn-text').select(); document.execCommand('copy'); }
});

$('#conn-copy2').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#conn-text2').value); $('#conn-copy2').textContent = '已複製'; setTimeout(() => { $('#conn-copy2').textContent = '複製'; }, 1500); }
  catch { $('#conn-text2').select(); document.execCommand('copy'); }
});
