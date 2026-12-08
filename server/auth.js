'use strict';
const crypto = require('crypto');

const sha = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest();
// 固定時間比對，避免從回應時間猜出密碼/金鑰
function safeEqual(a, b) { return crypto.timingSafeEqual(sha(a), sha(b)); }

class Sessions {
  constructor(ttlHours) {
    this.ttl = ttlHours * 3600_000;
    this.map = new Map();
    setInterval(() => { const now = Date.now(); for (const [k, v] of this.map) if (v < now) this.map.delete(k); }, 600_000).unref();
  }
  create() { const t = crypto.randomBytes(32).toString('base64url'); this.map.set(t, Date.now() + this.ttl); return t; }
  valid(t) { const exp = t && this.map.get(t); if (!exp) return false; if (exp < Date.now()) { this.map.delete(t); return false; } return true; }
  destroy(t) { this.map.delete(t); }
}

// 簡單的滑動視窗計數限流
class RateLimiter {
  constructor(limit, windowMs) { this.limit = limit; this.windowMs = windowMs; this.hits = new Map();
    setInterval(() => { const now = Date.now(); for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k); }, windowMs).unref(); }
  blocked(key) { const h = this.hits.get(key); return !!h && h.reset > Date.now() && h.count >= this.limit; }
  hit(key) { const now = Date.now(); let h = this.hits.get(key); if (!h || h.reset < now) { h = { count: 0, reset: now + this.windowMs }; this.hits.set(key, h); } h.count++; return h.count > this.limit; }
  clear(key) { this.hits.delete(key); }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

module.exports = { safeEqual, Sessions, RateLimiter, parseCookies };
