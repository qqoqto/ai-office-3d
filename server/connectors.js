'use strict';
// 連接器權杖：每個 Grok Bot 一把，綁定一位成員，只能回報該成員的狀態。
// 檔案裡只存 SHA-256 雜湊，權杖本身只在建立時顯示一次。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const hash = (t) => crypto.createHash('sha256').update(String(t), 'utf8').digest('hex');

class ConnectorTokens {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'connector-tokens.json');
    this.mtime = -1; this.byHash = new Map(); this.rows = [];
  }

  _reload() {
    let st; try { st = fs.statSync(this.file); } catch { this.rows = []; this.byHash.clear(); this.mtime = 0; return; }
    if (st.mtimeMs === this.mtime) return;
    try {
      this.rows = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.byHash = new Map(this.rows.map((r) => [r.hash, r.name]));
      this.mtime = st.mtimeMs;
    } catch (e) { console.warn('[connectors] 無法讀取權杖檔：', e.message); }
  }

  // 傳回權杖對應的成員名字；無效則 null。用固定長度雜湊查表，不做逐字比對。
  lookup(token) {
    if (typeof token !== 'string' || !/^ofc_[A-Za-z0-9_-]{40,}$/.test(token)) return null;
    this._reload();
    return this.byHash.get(hash(token)) || null;
  }

  list() { this._reload(); return this.rows.map(({ name, createdAt }) => ({ name, createdAt })); }

  _write(rows) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.mtime = -1;
  }

  create(name, { replace = false } = {}) {
    this._reload();
    const exists = this.rows.some((r) => r.name === name);
    if (exists && !replace) throw new Error(`「${name}」已經有權杖了。要換一把新的請加 --replace（舊的會立即失效）。`);
    const token = 'ofc_' + crypto.randomBytes(32).toString('base64url');
    const rows = this.rows.filter((r) => r.name !== name);
    rows.push({ name, hash: hash(token), createdAt: new Date().toISOString() });
    this._write(rows);
    return token;
  }

  // 成員改名時，把舊名字的權杖轉到新名字（權杖本身不變，使用者不用重設）
  rename(from, to) {
    this._reload();
    if (!this.rows.some((r) => r.name === from) || this.rows.some((r) => r.name === to)) return false;
    this._write(this.rows.map((r) => (r.name === from ? { ...r, name: to } : r)));
    return true;
  }

  revoke(name) {
    this._reload();
    const rows = this.rows.filter((r) => r.name !== name);
    if (rows.length === this.rows.length) return false;
    this._write(rows); return true;
  }
}

module.exports = { ConnectorTokens };
