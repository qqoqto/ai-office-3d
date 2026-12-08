// 畫質管理：開場依裝置推估，執行中依 FPS 自動降級。
export const TIERS = {
  high:   { name: '高', shadows: true,  maxPixelRatio: 2,    segments: 20, fpsCap: 60 },
  medium: { name: '中', shadows: false, maxPixelRatio: 1.5,  segments: 14, fpsCap: 60 },
  low:    { name: '低', shadows: false, maxPixelRatio: 1,    segments: 8,  fpsCap: 30 },
};
const ORDER = ['high', 'medium', 'low'];

export function guessTier(gl) {
  const nav = navigator;
  const mem = nav.deviceMemory || 8;
  const cores = nav.hardwareConcurrency || 8;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent) || (nav.maxTouchPoints > 1 && innerWidth < 900);
  let gpu = '';
  try { const ext = gl.getExtension('WEBGL_debug_renderer_info'); if (ext) gpu = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || ''; } catch { /* ignore */ }
  if (/SwiftShader|llvmpipe|Software|Basic Render/i.test(gpu)) return 'low';
  if (mem <= 2 || cores <= 2) return 'low';
  if (mobile || mem <= 4 || cores <= 4) return 'medium';
  return 'high';
}

export class QualityManager {
  constructor(initial, onChange) {
    this.mode = 'auto';         // auto | high | low
    this.tier = initial;
    this.onChange = onChange;
    this.samples = []; this.lastDowngrade = performance.now();
  }
  // 每幀呼叫；自動模式下，持續 4 秒低於 26 fps 就降一級
  frame(dt) {
    if (this.mode !== 'auto' || document.hidden) return;
    this.samples.push(dt);
    const total = this.samples.reduce((a, b) => a + b, 0);
    if (total < 4) return;
    const fps = this.samples.length / total;
    this.samples = [];
    const cap = TIERS[this.tier].fpsCap;
    if (fps < Math.min(26, cap * 0.85) && performance.now() - this.lastDowngrade > 5000) {
      const i = ORDER.indexOf(this.tier);
      if (i < ORDER.length - 1) { this.tier = ORDER[i + 1]; this.lastDowngrade = performance.now(); this.onChange(this.tier); }
    }
  }
  cycle(autoTier) {
    this.mode = { auto: 'high', high: 'low', low: 'auto' }[this.mode];
    this.tier = this.mode === 'auto' ? autoTier : this.mode;
    this.samples = [];
    this.onChange(this.tier);
    return this.mode;
  }
}
