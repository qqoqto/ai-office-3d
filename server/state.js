'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const STATUSES = ['working', 'waiting', 'error', 'done', 'idle'];
const crypto = require('crypto');
const MAX_RECENT = 30;

class TeamState extends EventEmitter {
  constructor({ teamFile, staleMinutes, dataDir }) {
    super();
    const team = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
    this._rawAliases = team.members.filter((m) => Array.isArray(m.aliases)).map((m) => ({ name: String(m.name), aliases: m.aliases.map(String) }));
    this.departments = team.departments.map((d) => ({ id: String(d.id), name: String(d.name), tint: String(d.tint || '#eeeeee') }));
    const deptIds = new Set(this.departments.map((d) => d.id));
    if (!deptIds.has('gm') || !deptIds.has('lounge')) throw new Error('team.json 必須包含 id 為 gm（總經理室）與 lounge（休息區）的部門');

    this.members = new Map();
    this.aliases = new Map(); // 別名 → 正式名字（例如 Grok Bot 叫「馬斯克」，辦公室叫「Elon Musk」）
    for (const m of team.members) {
      if (!deptIds.has(m.dept) || m.dept === 'lounge') throw new Error(`成員 ${m.name} 的部門 ${m.dept} 不正確`);
      const key = TeamState.key(m.name);
      if (this.members.has(key)) throw new Error(`成員名字重複：${m.name}`);
      for (const a of Array.isArray(m.aliases) ? m.aliases : []) {
        const ak = TeamState.key(a);
        if (this.members.has(ak) || this.aliases.has(ak)) throw new Error(`別名重複：${a}`);
        this.aliases.set(ak, key);
      }
      this.members.set(key, {
        name: String(m.name), dept: m.dept, color: String(m.color || '#888888'), title: String(m.title || ''),
        status: 'idle', message: '', updatedAt: 0, source: 'none', lastRealAt: 0,
      });
    }
    this.staleMs = Math.max(1, staleMinutes) * 60_000;
    this.dataFile = dataDir ? path.join(dataDir, 'state.json') : null;
    this.reviews = []; // 待審閱與最近審閱過的工作
    this._load();
    this._lastSig = '';
    // 每 15 秒檢查一次逾時轉 idle，有變化才推送
    this._timer = setInterval(() => this._maybeEmit(), 15_000);
    this._timer.unref();
  }

  static key(name) { return String(name).trim().toLowerCase(); }
  _get(name) { const k = TeamState.key(name); return this.members.get(k) || this.members.get(this.aliases.get(k)); }

  has(name) { return !!this._get(name); }

  update(name, status, message, source = 'real', opts = {}) {
    const m = this._get(name);
    if (!m) return null;
    const now = Date.now();
    const prev = { status: m.status, message: m.message };
    m.status = status; m.message = message; m.updatedAt = now; m.source = source; m.via = opts.via || '';
    if (source === 'real') m.lastRealAt = now;
    // 總經理以外的人完成工作 → 加進待審閱清單
    // Claude Code（透過 hooks 回報）由使用者在 Claude Code 自己審，不進待審閱清單
    if (status === 'done' && m.dept !== 'gm' && opts.via !== 'hook' && (prev.status !== 'done' || prev.message !== message)) {
      // 每人最多一筆待審閱：還沒審的就合併，次數 +1、描述換成最新的
      const open = this.reviews.find((r) => r.name === m.name && r.status === 'pending');
      // userOnly：由 Claude Code hooks 產生的項目，只給使用者在網頁上審，不列給總經理（省 Bot 額度）
      const userOnly = opts.via === 'hook';
      if (open) Object.assign(open, { message, doneAt: now, count: (open.count || 1) + 1, source: source === 'real' ? 'real' : open.source, userOnly: open.userOnly || userOnly });
      else this.reviews.unshift({ id: crypto.randomBytes(6).toString('hex'), name: m.name, dept: m.dept, message, doneAt: now, count: 1, status: 'pending', source, userOnly, reviewer: '', note: '', reviewedAt: 0, notified: false });
      this._trimReviews();
    }
    this._save();
    this._maybeEmit(true);
    return this.view(m, now);
  }

  resetSimulated() {
    let n = 0;
    for (const m of this.members.values()) {
      if (m.source === 'sim') { Object.assign(m, { status: 'idle', message: '', updatedAt: 0, source: 'none' }); n++; }
    }
    const before = this.reviews.length;
    this.reviews = this.reviews.filter((r) => r.source !== 'sim');
    if (this.reviews.length !== before) { n++; this._save(); }
    if (n) this._maybeEmit(true);
  }

  // ---- 審閱 ----
  teamNames() { return [...this.members.values()].filter((m) => !/^claude code$/i.test(m.name)).map((m) => m.name); }
  gmNames() { return [...this.members.values()].filter((m) => m.dept === 'gm').map((m) => m.name); }
  canonical(name) { return this._get(name)?.name || null; }
  // 別名原文（保留大小寫）供 Bot 看
  aliasLabels(name) { const out = []; for (const m of this._rawAliases || []) if (m.name === name) out.push(...m.aliases); return out; }
  aliasesOf(name) { return [...this.aliases.entries()].filter(([, k]) => k === TeamState.key(name)).map(([a]) => a); }
  isGM(name) { const m = this._get(name); return !!m && m.dept === 'gm'; }
  pendingReviews() { return this.reviews.filter((r) => r.status === 'pending'); }
  reviewView(r) { const { notified, ...rest } = r; return rest; }
  decideReview(id, decision, note, reviewer, { byGM = false } = {}) {
    const r = this.reviews.find((x) => x.id === id);
    if (!r || (byGM && r.userOnly)) return { error: '找不到這筆待審閱工作' };
    if (r.status !== 'pending') return { error: '這筆工作已經審閱過了' };
    if (!['approved', 'rejected'].includes(decision)) return { error: 'decision 必須是 approved 或 rejected' };
    Object.assign(r, { status: decision, note: String(note || ''), reviewer: String(reviewer || ''), reviewedAt: Date.now(), notified: decision === 'approved' });
    this._trimReviews(); this._save(); this._maybeEmit(true);
    return { review: this.reviewView(r) };
  }
  // 被退回、還沒通知過本人的工作（通知一次後標記）
  takeRejections(name) {
    const out = this.reviews.filter((r) => r.name === name && r.status === 'rejected' && !r.notified);
    for (const r of out) r.notified = true;
    if (out.length) this._save();
    return out;
  }
  _trimReviews() {
    const pending = this.reviews.filter((r) => r.status === 'pending').slice(0, 100);
    const done = this.reviews.filter((r) => r.status !== 'pending').sort((a, b) => b.reviewedAt - a.reviewedAt).slice(0, MAX_RECENT);
    this.reviews = [...pending, ...done];
  }

  effective(m, now = Date.now()) {
    if (m.status === 'working' && m.updatedAt && now - m.updatedAt > this.staleMs) return { status: 'idle', stale: true };
    return { status: m.status, stale: false };
  }

  view(m, now = Date.now()) {
    const e = this.effective(m, now);
    return {
      name: m.name, dept: m.dept, color: m.color, title: m.title || '',
      status: e.status, reportedStatus: m.status, stale: e.stale, via: m.via || '',
      message: m.message, updatedAt: m.updatedAt, source: m.source,
    };
  }

  snapshot(extra = {}) {
    const now = Date.now();
    return {
      serverTime: now,
      staleMinutes: this.staleMs / 60_000,
      departments: this.departments,
      members: [...this.members.values()].map((m) => this.view(m, now)),
      reviews: {
        pending: this.pendingReviews().map((r) => this.reviewView(r)),
        recent: this.reviews.filter((r) => r.status !== 'pending').slice(0, 10).map((r) => this.reviewView(r)),
      },
      ...extra,
    };
  }

  _maybeEmit(force = false) {
    const now = Date.now();
    const sig = [...this.members.values()].map((m) => `${m.name}:${this.effective(m, now).status}:${m.updatedAt}`).join('|') + `#${this.reviews.length}`;
    if (force || sig !== this._lastSig) { this._lastSig = sig; this.emit('change'); }
  }

  _load() {
    if (!this.dataFile || !fs.existsSync(this.dataFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.dataFile, 'utf8'));
      const saved = Array.isArray(raw) ? raw : (raw.members || []);   // 舊版是陣列
      if (!Array.isArray(raw) && Array.isArray(raw.reviews)) this.reviews = raw.reviews.filter((r) => r && r.id && r.source !== 'sim' && !r.userOnly);
      for (const s of saved) {
        const m = this.members.get(TeamState.key(s.name));
        if (m && STATUSES.includes(s.status) && s.source === 'real') {
          Object.assign(m, { status: s.status, message: String(s.message || ''), updatedAt: Number(s.updatedAt) || 0, source: 'real', lastRealAt: Number(s.updatedAt) || 0 });
        }
      }
    } catch (e) { console.warn('[state] 無法讀取舊狀態：', e.message); }
  }

  _rows() {
    return {
      members: [...this.members.values()].filter((m) => m.source === 'real')
        .map(({ name, status, message, updatedAt, source }) => ({ name, status, message, updatedAt, source })),
      reviews: this.reviews.filter((r) => r.source !== 'sim'),
    };
  }

  _save() {
    if (!this.dataFile) return;
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      const tmp = this.dataFile + '.tmp';
      fs.writeFile(tmp, JSON.stringify(this._rows()), (err) => {
        if (err) return console.warn('[state] 存檔失敗：', err.message);
        fs.rename(tmp, this.dataFile, () => {});
      });
    }, 500);
  }

  // 關機前立即寫入（容器重開時不會遺失最後半秒的回報）
  flush() {
    if (!this.dataFile) return;
    clearTimeout(this._saveT);
    try { fs.writeFileSync(this.dataFile + '.tmp', JSON.stringify(this._rows())); fs.renameSync(this.dataFile + '.tmp', this.dataFile); } catch (e) { console.warn('[state] 存檔失敗：', e.message); }
  }
}

module.exports = { TeamState, STATUSES };
