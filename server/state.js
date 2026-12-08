'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const STATUSES = ['working', 'waiting', 'error', 'done', 'idle'];

class TeamState extends EventEmitter {
  constructor({ teamFile, staleMinutes, dataDir }) {
    super();
    const team = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
    this.departments = team.departments.map((d) => ({ id: String(d.id), name: String(d.name), tint: String(d.tint || '#eeeeee') }));
    const deptIds = new Set(this.departments.map((d) => d.id));
    if (!deptIds.has('gm') || !deptIds.has('lounge')) throw new Error('team.json 必須包含 id 為 gm（總經理室）與 lounge（休息區）的部門');

    this.members = new Map();
    for (const m of team.members) {
      if (!deptIds.has(m.dept) || m.dept === 'lounge') throw new Error(`成員 ${m.name} 的部門 ${m.dept} 不正確`);
      const key = TeamState.key(m.name);
      if (this.members.has(key)) throw new Error(`成員名字重複：${m.name}`);
      this.members.set(key, {
        name: String(m.name), dept: m.dept, color: String(m.color || '#888888'),
        status: 'idle', message: '', updatedAt: 0, source: 'none', lastRealAt: 0,
      });
    }
    this.staleMs = Math.max(1, staleMinutes) * 60_000;
    this.dataFile = dataDir ? path.join(dataDir, 'state.json') : null;
    this._load();
    this._lastSig = '';
    // 每 15 秒檢查一次逾時轉 idle，有變化才推送
    this._timer = setInterval(() => this._maybeEmit(), 15_000);
    this._timer.unref();
  }

  static key(name) { return String(name).trim().toLowerCase(); }

  has(name) { return this.members.has(TeamState.key(name)); }

  update(name, status, message, source = 'real') {
    const m = this.members.get(TeamState.key(name));
    if (!m) return null;
    const now = Date.now();
    m.status = status; m.message = message; m.updatedAt = now; m.source = source;
    if (source === 'real') m.lastRealAt = now;
    this._save();
    this._maybeEmit(true);
    return this.view(m, now);
  }

  resetSimulated() {
    let n = 0;
    for (const m of this.members.values()) {
      if (m.source === 'sim') { Object.assign(m, { status: 'idle', message: '', updatedAt: 0, source: 'none' }); n++; }
    }
    if (n) this._maybeEmit(true);
  }

  effective(m, now = Date.now()) {
    if (m.status === 'working' && m.updatedAt && now - m.updatedAt > this.staleMs) return { status: 'idle', stale: true };
    return { status: m.status, stale: false };
  }

  view(m, now = Date.now()) {
    const e = this.effective(m, now);
    return {
      name: m.name, dept: m.dept, color: m.color,
      status: e.status, reportedStatus: m.status, stale: e.stale,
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
      ...extra,
    };
  }

  _maybeEmit(force = false) {
    const now = Date.now();
    const sig = [...this.members.values()].map((m) => `${m.name}:${this.effective(m, now).status}:${m.updatedAt}`).join('|');
    if (force || sig !== this._lastSig) { this._lastSig = sig; this.emit('change'); }
  }

  _load() {
    if (!this.dataFile || !fs.existsSync(this.dataFile)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.dataFile, 'utf8'));
      for (const s of saved) {
        const m = this.members.get(TeamState.key(s.name));
        if (m && STATUSES.includes(s.status) && s.source === 'real') {
          Object.assign(m, { status: s.status, message: String(s.message || ''), updatedAt: Number(s.updatedAt) || 0, source: 'real', lastRealAt: Number(s.updatedAt) || 0 });
        }
      }
    } catch (e) { console.warn('[state] 無法讀取舊狀態：', e.message); }
  }

  _rows() {
    return [...this.members.values()].filter((m) => m.source === 'real')
      .map(({ name, status, message, updatedAt, source }) => ({ name, status, message, updatedAt, source }));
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
