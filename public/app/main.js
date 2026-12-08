import { Office, STATUS_META } from './scene.js';
import { QualityManager, guessTier, TIERS } from './quality.js';
import './connectors-ui.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#c'), overlay = $('#overlay'), tooltip = $('#tooltip'), stage = $('#stage');
let office = null, snapshot = null, layoutSig = '', autoTier = 'medium', quality = null;
let hovered = null, pinned = null, clockSkew = 0;

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
function ago(ts) {
  if (!ts) return '尚未回報';
  const s = Math.max(0, Math.round((Date.now() + clockSkew - ts) / 1000));
  if (s < 60) return `${s} 秒前`; if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`; return `${Math.floor(s / 86400)} 天前`;
}
const deptName = (id) => snapshot?.departments.find((d) => d.id === id)?.name || id;

// ---------- 3D 初始化 ----------
function initOffice() {
  try {
    const probe = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    if (!probe) throw new Error('no webgl');
    office = new Office(canvas, overlay, 'medium');
    autoTier = guessTier(office.gl);
    office.applyTier(autoTier);
    quality = new QualityManager(autoTier, (tier) => { office.applyTier(tier); updateQualityBtn(); });
    updateQualityBtn();
  } catch (e) {
    console.warn('3D 無法啟動：', e); office = null; $('#fallback').hidden = false; canvas.hidden = true;
  }
}
function updateQualityBtn() {
  const label = quality.mode === 'auto' ? `自動（${TIERS[quality.tier].name}）` : TIERS[quality.tier].name;
  $('#quality-btn').textContent = `畫質：${label}`;
}
$('#quality-btn').addEventListener('click', () => { if (quality) { quality.cycle(autoTier); updateQualityBtn(); } });

// ---------- 渲染狀態 ----------
function render(snap) {
  snapshot = snap; clockSkew = snap.serverTime - Date.now();
  const sb = $('#sim-btn'); sb.classList.toggle('on', !!snap.simulation); sb.setAttribute('aria-pressed', String(!!snap.simulation));
  sb.title = snap.simulation ? '模擬模式開啟中：沒有真實回報的成員會自動走動。按一下關閉' : '模擬模式已關閉：只顯示真實回報。按一下開啟';
  const sig = JSON.stringify([snap.departments, snap.members.map((m) => [m.name, m.dept, m.color])]);
  if (office && sig !== layoutSig) { office.build(snap.departments, snap.members); layoutSig = sig; }
  if (office) { office.applyState(snap.members); office.setPending(snap.reviews?.pending.length || 0); }
  renderRoster();
  renderReviews();
  if (pinned) showTooltipFor(pinned);
}

function renderRoster() {
  const counts = $('#counts'); counts.textContent = '';
  for (const [k, meta] of Object.entries(STATUS_META)) {
    const n = snapshot.members.filter((m) => m.status === k).length;
    const c = el('span', 'count'); const d = el('span', 'sdot'); d.style.background = meta.color;
    c.append(d, `${meta.label} ${n}`); counts.append(c);
  }
  const ul = $('#roster'); ul.textContent = '';
  for (const m of snapshot.members) {
    const meta = STATUS_META[m.status];
    const li = el('li'); li.dataset.name = m.name; if (pinned === m.name) li.classList.add('active');
    const av = el('span', 'avatar'); av.style.background = m.color;
    const nm = el('div', 'r-name', m.name); nm.append(el('span', 'r-dept', deptName(m.dept)));
    const chip = el('span', 'chip', meta.label); chip.style.background = meta.color;
    if (m.status === 'waiting') chip.style.color = '#3d2c00';
    const msg = el('div', 'r-msg', m.message || '—');
    msg.append(el('span', 'r-time', `· ${ago(m.updatedAt)}`));
    if (m.stale) msg.append(el('div', 'stale', `超過 ${snapshot.staleMinutes} 分鐘沒更新，視為閒置`));
    li.append(av, nm, chip, msg);
    li.addEventListener('click', () => { pinned = pinned === m.name ? null : m.name; renderRoster(); pinned ? showTooltipFor(pinned) : hideTooltip(); });
    ul.append(li);
  }
  $('#foot').textContent = `working 超過 ${snapshot.staleMinutes} 分鐘未更新會視為閒置${snapshot.simulation ? ' · 模擬模式：沒有真實回報的成員會自動隨機變換狀態' : ''}`;
}

// ---------- 待審閱 ----------
const colorOf = (name) => snapshot.members.find((m) => m.name === name)?.color || '#999';
async function decide(id, decision) {
  let note = '';
  if (decision === 'rejected') { note = prompt('退回的理由（會告訴該成員，最多 80 字）：', ''); if (note === null) return; }
  try {
    const r = await fetch('/api/reviews/decide', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Office-CSRF': '1' }, body: JSON.stringify({ id, decision, note }) });
    if (r.status === 401) { location.href = '/login'; return; }
    const d = await r.json(); if (!r.ok) throw new Error(d.error || r.status);
  } catch (e) { alert('審閱失敗：' + e.message); }
}
function renderReviews() {
  const box = $('#reviews'); box.textContent = '';
  const rv = snapshot.reviews || { pending: [], recent: [] };
  const h = el('h3', null, '待審閱'); if (rv.pending.length) h.append(el('span', 'n', String(rv.pending.length)));
  box.append(h);
  if (!rv.pending.length) box.append(el('p', 'rv-empty', '目前沒有待審閱的工作。'));
  for (const r of rv.pending) {
    const card = el('div', 'rv');
    const head = el('div', 'rv-head'); const dot = el('span', 'dot'); dot.style.background = colorOf(r.name);
    head.append(dot, r.name, el('span', 'rv-meta', `${r.userOnly ? '由你審 · ' : ''}${r.count > 1 ? `完成 ${r.count} 次 · ` : ''}${ago(r.doneAt)}${r.source === 'sim' ? ' · 模擬' : ''}`));
    const act = el('div', 'rv-actions');
    const okb = el('button', 'btn ok', '通過'); okb.type = 'button'; okb.onclick = () => decide(r.id, 'approved');
    const nob = el('button', 'btn no', '退回'); nob.type = 'button'; nob.onclick = () => decide(r.id, 'rejected');
    act.append(okb, nob);
    card.append(head, el('div', 'rv-msg', r.message || '（沒有描述）'), act);
    box.append(card);
  }
  if (rv.recent.length) {
    const d = el('details'); d.append(el('summary', null, `最近審閱（${rv.recent.length}）`));
    for (const r of rv.recent) {
      const row = el('div', 'rv-done');
      row.append(el('b', r.status === 'approved' ? 'ok' : 'no', r.status === 'approved' ? '✓ 通過' : '✗ 退回'), ` ${r.name}：${r.message || '（沒有描述）'}`);
      row.append(el('div', null, `${r.reviewer} · ${ago(r.reviewedAt)}${r.note ? ` · ${r.note}` : ''}`));
      d.append(row);
    }
    box.append(d);
  }
}

// ---------- 提示框 ----------
function fillTooltip(m) {
  const meta = STATUS_META[m.status];
  tooltip.textContent = '';
  const head = el('div'); head.append(el('span', 't-name', m.name), el('span', 't-dept', deptName(m.dept)));
  const st = el('div', 't-status'); const d = el('span', 'sdot'); d.style.background = meta.color; st.append(d, meta.label + (m.stale ? '（逾時，視為閒置）' : ''));
  tooltip.append(head, st, el('div', 't-msg', m.message || '（沒有描述）'), el('div', 't-time', `${ago(m.updatedAt)}${m.source === 'sim' ? ' · 模擬資料' : ''}`));
  tooltip.hidden = false;
}
function placeTooltip(x, y) {
  const r = stage.getBoundingClientRect(); const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
  let left = x + 14, top = y - h - 12;
  if (left + w > r.width - 8) left = x - w - 14;
  if (left < 8) left = 8; if (top < 8) top = y + 16; if (top + h > r.height - 8) top = r.height - h - 8;
  tooltip.style.left = `${left}px`; tooltip.style.top = `${top}px`;
}
function showTooltipFor(name, px, py) {
  const m = snapshot?.members.find((x) => x.name === name); if (!m) return hideTooltip();
  fillTooltip(m);
  if (px == null && office) { const a = office.agents.get(name); if (a) { const p = office.screenPos(a, 2.4); px = p.x; py = p.y; } }
  placeTooltip(px ?? 20, py ?? 40);
}
function hideTooltip() { tooltip.hidden = true; }

canvas.addEventListener('pointermove', (e) => {
  if (!office || e.pointerType === 'touch') return;
  const r = canvas.getBoundingClientRect(); const a = office.pick(e.clientX, e.clientY);
  hovered = a ? a.name : null; canvas.style.cursor = a ? 'pointer' : 'default';
  if (a) showTooltipFor(a.name, e.clientX - r.left, e.clientY - r.top);
  else if (pinned) showTooltipFor(pinned); else hideTooltip();
});
canvas.addEventListener('pointerleave', () => { hovered = null; if (!pinned) hideTooltip(); });
canvas.addEventListener('pointerdown', (e) => {   // 手機：點小人顯示，點空白關閉
  if (!office) return;
  const a = office.pick(e.clientX, e.clientY);
  pinned = a ? a.name : null; renderRoster();
  if (a) showTooltipFor(a.name); else hideTooltip();
});

// ---------- 迴圈 ----------
function loop() {
  requestAnimationFrame(loop);
  if (!office || document.hidden) return;
  office.resize();
  const dt = office.tick();
  if (dt) quality.frame(dt);
  if (pinned && !hovered && !tooltip.hidden) { const a = office.agents.get(pinned); if (a) { const p = office.screenPos(a, 2.4); placeTooltip(p.x, p.y); } }
}
setInterval(() => { if (snapshot) { renderRoster(); renderReviews(); } }, 15000);

// ---------- 即時資料 ----------
function setConn(ok, text) { const c = $('#conn'); c.textContent = text; c.className = `badge conn ${ok ? 'ok' : 'bad'}`; }
async function connect() {
  const r = await fetch('/api/state', { credentials: 'same-origin' });
  if (r.status === 401) { location.href = '/login'; return; }
  render(await r.json());
  const es = new EventSource('/api/stream');
  es.addEventListener('state', (ev) => { render(JSON.parse(ev.data)); setConn(true, '即時連線'); });
  es.onopen = () => setConn(true, '即時連線');
  es.onerror = async () => {
    setConn(false, '重新連線中…');
    try { const t = await fetch('/api/state', { credentials: 'same-origin' }); if (t.status === 401) location.href = '/login'; } catch { /* 網路斷線，EventSource 會自己重試 */ }
  };
}

$('#sim-btn').addEventListener('click', async () => {
  const sb = $('#sim-btn'); const next = !sb.classList.contains('on');
  if (!next && !confirm('關閉模擬模式？沒有真實回報的成員會回到「尚未回報」。')) return;
  sb.disabled = true;
  try {
    const r = await fetch('/api/simulation', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Office-CSRF': '1' }, body: JSON.stringify({ enabled: next }) });
    if (r.status === 401) { location.href = '/login'; return; }
    if (!r.ok) throw new Error(`錯誤 ${r.status}`);
  } catch (e) { alert('切換失敗：' + e.message); } finally { sb.disabled = false; }
});

initOffice();
connect().catch(() => setConn(false, '無法連線'));
requestAnimationFrame(loop);
