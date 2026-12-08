// 「連接 Grok Bot」對話框：建立／重新產生／撤銷連接器權杖
const $ = (s) => document.querySelector(s);
const dlg = $('#conn-dialog');
const api = (path, body) => fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-CSRF': '1' }, body: JSON.stringify(body), credentials: 'same-origin' } : { credentials: 'same-origin' })
  .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `錯誤 ${r.status}`); return d; });

function pasteText(name, token) {
  return `Add this MCP server: ${location.origin}/mcp/${token}\n\n這個連接器讓你回報在「AI 虛擬辦公室」的工作狀態（你的身分是 ${name}）。請照連接器附帶的說明，在狀態改變時呼叫 report_status。`;
}

async function refresh() {
  const ul = $('#conn-list'); ul.textContent = '';
  const { members } = await api('/api/connectors');
  for (const m of members) {
    const li = document.createElement('li');
    const n = document.createElement('span'); n.className = 'c-name'; n.textContent = m.name;
    const st = document.createElement('span'); st.className = 'c-state' + (m.createdAt ? ' on' : '');
    st.textContent = m.createdAt ? `已建立 ${new Date(m.createdAt).toLocaleDateString('zh-TW')}` : '尚未建立';
    const make = document.createElement('button'); make.className = 'btn primary'; make.type = 'button';
    make.textContent = m.createdAt ? '重新產生' : '建立';
    make.onclick = async () => {
      if (m.createdAt && !confirm(`重新產生後，${m.name} 目前的連接器會立刻失效，需要把新網址再貼給它一次。確定嗎？`)) return;
      try { const r = await api('/api/connectors/create', { name: m.name, replace: !!m.createdAt }); $('#conn-text').value = pasteText(r.name, r.token); $('#conn-result').hidden = false; $('#conn-text').select(); refresh(); }
      catch (e) { alert(e.message); }
    };
    li.append(n, st, make);
    if (m.createdAt) {
      const rv = document.createElement('button'); rv.className = 'btn danger'; rv.type = 'button'; rv.textContent = '撤銷';
      rv.onclick = async () => { if (!confirm(`撤銷 ${m.name} 的連接器？它將無法再回報狀態。`)) return; try { await api('/api/connectors/revoke', { name: m.name }); refresh(); } catch (e) { alert(e.message); } };
      li.append(rv);
    }
    ul.append(li);
  }
}

$('#conn-btn').addEventListener('click', () => { $('#conn-result').hidden = true; $('#conn-text').value = ''; dlg.showModal(); refresh().catch((e) => alert(e.message)); });
$('#conn-close').addEventListener('click', () => { $('#conn-text').value = ''; dlg.close(); });
dlg.addEventListener('close', () => { $('#conn-text').value = ''; $('#conn-result').hidden = true; });
$('#conn-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#conn-text').value); $('#conn-copy').textContent = '已複製'; setTimeout(() => { $('#conn-copy').textContent = '複製'; }, 1500); }
  catch { $('#conn-text').select(); document.execCommand('copy'); }
});
