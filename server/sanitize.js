'use strict';
// 短描述過濾：只保留「通用文字」。
// - 去掉 HTML 標籤、控制字元、方向覆寫字元
// - 網址、Email、疑似金鑰/權杖的長字串一律遮蔽，避免機密被顯示在畫面上
// - 壓縮空白、限制最多 N 個字（以 Unicode 字元計，中文一字算一字）

const DEFAULT_MAX = 80;
// 控制字元、零寬字元、雙向文字覆寫字元
const CONTROL_RE = new RegExp('[\\u0000-\\u001F\\u007F-\\u009F\\u200B-\\u200F\\u2028-\\u202E\\u2060-\\u206F\\uFEFF]', 'g');

function sanitizeMessage(input, max = DEFAULT_MAX) {
  if (typeof input !== 'string') return '';
  let s = input.normalize('NFC');
  s = s.replace(/<[^>]*>?/g, ' ');
  s = s.replace(CONTROL_RE, ' ');
  s = s.replace(/\b(?:https?|ftp|file|javascript|data):\S*/gi, '〔連結已隱藏〕');
  s = s.replace(/\bwww\.\S+/gi, '〔連結已隱藏〕');
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '〔信箱已隱藏〕');
  // 20 字以上、沒有空白的英數/符號串（API key、token、hash 之類）
  s = s.replace(/[A-Za-z0-9_\-+/=.:]{20,}/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '〔代碼已隱藏〕' : m));
  s = s.replace(/\s+/g, ' ').trim();
  const chars = Array.from(s);
  if (chars.length > max) s = chars.slice(0, max - 1).join('') + '…';
  return s;
}

module.exports = { sanitizeMessage };
