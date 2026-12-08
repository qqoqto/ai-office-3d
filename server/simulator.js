'use strict';
// 模擬模式：沒人回報時，隨機切換成員狀態，方便檢查畫面。
// 有真實回報的成員，在 graceMs 內不會被模擬蓋掉。

const MESSAGES = {
  working: ['模擬：整理資料中', '模擬：撰寫程式', '模擬：跑測試案例', '模擬：準備報告', '模擬：回覆問題'],
  waiting: ['模擬：需要你確認方向', '模擬：等你決定要不要上線', '模擬：兩個方案請你選'],
  error:   ['模擬：測試失敗，需要處理', '模擬：連線逾時', '模擬：資料格式不符'],
  done:    ['模擬：任務完成', '模擬：報告已交付', '模擬：測試全部通過'],
  idle:    ['模擬：休息中', '模擬：等待新任務'],
};
const WEIGHTS = [['working', 40], ['idle', 15], ['waiting', 15], ['done', 18], ['error', 12]];

function pickStatus() {
  const total = WEIGHTS.reduce((a, [, w]) => a + w, 0);
  let r = Math.random() * total;
  for (const [s, w] of WEIGHTS) { if ((r -= w) < 0) return s; }
  return 'working';
}
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function startSimulator(state, { intervalMs = 4000, graceMs = 5 * 60_000 } = {}) {
  const eligible = () => [...state.members.values()].filter((m) => Date.now() - m.lastRealAt > graceMs);
  for (const m of eligible()) { const s = pickStatus(); state.update(m.name, s, pick(MESSAGES[s]), 'sim'); }
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const list = eligible();
    if (list.length) {
      const m = pick(list);
      let s = pickStatus();
      if (s === m.status) s = pickStatus();
      state.update(m.name, s, pick(MESSAGES[s]), 'sim');
    }
    timer = setTimeout(tick, intervalMs * (0.6 + Math.random() * 0.8));
  };
  let timer = setTimeout(tick, intervalMs);
  timer.unref?.();
  return () => { stopped = true; clearTimeout(timer); };
}

module.exports = { startSimulator };
