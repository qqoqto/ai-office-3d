import * as THREE from '/vendor/three.module.js';
import { TIERS } from './quality.js';

export const STATUS_META = {
  working: { label: '工作中',   color: '#3b82f6' },
  waiting: { label: '等我決定', color: '#f5b301' },
  error:   { label: '出錯',     color: '#e5484d' },
  done:    { label: '完成',     color: '#22a06b' },
  idle:    { label: '閒置',     color: '#9aa3ad' },
};

const ROW_D = 9;          // 每排部門的深度
const CORR = 4;           // 中央走道寬
const COL_W = 3;          // 座位間距
const SPEED = 3.2;        // 走路速度（單位/秒）
const v3 = (x, z, y = 0) => new THREE.Vector3(x, y, z);

// ---------------- 版面配置 ----------------
const AISLE = 2.6;   // 多排時左側的縱向走道寬
function computeLayout(departments, members, portrait = false) {
  const work = departments.filter((d) => d.id !== 'lounge');
  const lounge = departments.find((d) => d.id === 'lounge');
  const byDept = Object.fromEntries(work.map((d) => [d.id, members.filter((m) => m.dept === d.id)]));
  // 總經理室在最上方獨佔一排，面向下方的各部門。手機直式時下面每排兩區，畫面才不會太扁
  const rest = [...work.filter((d) => d.id !== 'gm'), lounge];
  const rows = [work.filter((d) => d.id === 'gm')];
  if (portrait) for (let i = 0; i < rest.length; i += 2) rows.push(rest.slice(i, i + 2)); else rows.push(rest);

  const baseW = (d) => {
    if (d.id === 'lounge') return Math.max(13, 7 + Math.ceil(members.length / 2) * 1.2);
    const n = Math.max(1, byDept[d.id].length);
    return Math.max(9, Math.ceil(n / 2) * COL_W + 3);
  };
  const W = Math.max(...rows.slice(1).map((r) => r.reduce((a, d) => a + baseW(d), 0)), 14);
  const aisle = rows.length > 2 ? AISLE : 0;
  const D = rows.length * ROW_D + (rows.length - 1) * CORR;
  const xStart = -(W + aisle) / 2 + aisle, zStart = -D / 2;
  const zones = {}; const corridors = [];
  rows.forEach((row, ri) => {
    const z0 = zStart + ri * (ROW_D + CORR);
    if (ri < rows.length - 1) corridors.push({ z0: z0 + ROW_D, z1: z0 + ROW_D + CORR, cz: z0 + ROW_D + CORR / 2 });
    const sum = row.reduce((a, d) => a + baseW(d), 0);
    let x = xStart;
    for (const d of row) {
      const w = (baseW(d) * W) / sum;
      zones[d.id] = { ...d, row: ri, lastRow: ri === rows.length - 1, x0: x, x1: x + w, z0, z1: z0 + ROW_D, cx: x + w / 2, cz: z0 + ROW_D / 2,
        doorZ: ri === 0 ? z0 + ROW_D : z0, corrZ: ri === 0 ? z0 + ROW_D + CORR / 2 : z0 - CORR / 2 };
      x += w;
    }
  });
  const seats = {}; let report = null;
  for (const d of work) {
    const z = zones[d.id]; const list = byDept[d.id];
    const n = list.length;
    const cols = Math.max(1, Math.ceil(n / 2));
    const off = z.x0 + ((z.x1 - z.x0) - cols * COL_W) / 2;
    const single = n === 1;
    list.forEach((m, i) => {
      const r = single ? 1 : Math.floor(i / cols), c = single ? 0 : i % cols;
      const big = d.id === 'gm' && single;
      // 總經理：坐在靠後牆的位置，面向下方各部門（face=-1 表示面向鏡頭方向）
      seats[m.name] = big ? { zone: d.id, x: z.cx, z: z.z0 + 3.0, big, face: -1 }
        : { zone: d.id, x: single ? z.cx : off + COL_W / 2 + c * COL_W, z: z.z0 + (r === 0 ? 2.35 : 6.95), big, face: 1 };
    });
    // 門開在最靠近中間的座位縫隙
    const mid = Math.floor(cols / 2);
    z.doorX = single ? z.cx - 1.9 : off + mid * COL_W;
    if (n === 0) z.doorX = z.cx;
  }
  const L = zones.lounge; L.doorX = L.cx - (L.x1 - L.x0) * 0.25;
  L.table = { x: L.cx + 1.2, z: L.cz + 0.6 };

  // 總經理室「報告位置」：站在總經理桌子前面
  const gm = zones.gm; const gmMembers = byDept.gm || [];
  if (gmMembers.length === 1) { const s = seats[gmMembers[0].name]; report = { x: s.x - 1.75, z: s.z + 0.45, side: true }; } // 站在總經理桌子左側遞文件
  else report = { x: gm.cx, z: gm.row === 0 ? gm.z1 - 1.6 : gm.z0 + 1.6 };

  // 休息區位置：繞著茶几一圈
  const spots = {}; const R = Math.min(3.1, 2.0 + members.length * 0.08);
  members.forEach((m, i) => {
    const a = (i / Math.max(1, members.length)) * Math.PI * 2 + 0.3;
    spots[m.name] = { x: L.table.x + Math.cos(a) * R, z: L.table.z + Math.sin(a) * R * 0.8 };
  });
  return { W, D, xStart, xEnd: xStart + W, aisle: aisle ? { x: xStart - aisle / 2, z0: corridors[0].z0, z1: corridors[corridors.length - 1].z1 } : null,
    corridors, bounds: { x0: xStart - aisle, x1: xStart + W, z0: zStart, z1: zStart + D }, portrait,
    zones, seats, report, spots, gmIds: new Set(gmMembers.map((m) => m.name)) };
}

// 路徑繞開茶几
function avoidCircle(a, b, c, r) {
  const ab = new THREE.Vector2(b.x - a.x, b.z - a.z); const len = ab.length(); if (len < 0.01) return [];
  const t = Math.max(0, Math.min(1, ((c.x - a.x) * ab.x + (c.z - a.z) * ab.y) / (len * len)));
  const px = a.x + ab.x * t, pz = a.z + ab.y * t;
  const d = Math.hypot(px - c.x, pz - c.z);
  if (d >= r || t <= 0.02 || t >= 0.98) return [];
  let nx = px - c.x, nz = pz - c.z; if (Math.hypot(nx, nz) < 0.01) { nx = -ab.y; nz = ab.x; }
  const k = (r + 0.3) / Math.hypot(nx, nz);
  return [v3(c.x + nx * k, c.z + nz * k)];
}

// ---------------- 場景 ----------------
export class Office {
  constructor(canvas, overlay, tier) {
    this.canvas = canvas; this.overlay = overlay; this.tier = tier;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: tier !== 'low', powerPreference: 'high-performance' });
    this.renderer.setClearColor(0xf3f1ec);
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xf3f1ec, 60, 120);
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.5, 300);
    this.root = new THREE.Group(); this.scene.add(this.root);
    this.raycaster = new THREE.Raycaster();
    this.agents = new Map(); this.screens = new Map();
    this.clock = new THREE.Clock();
    this.portrait = null;

    const hemi = new THREE.HemisphereLight(0xffffff, 0xd8d2c4, 1.6); this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(-14, 30, 18);
    sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 24, bottom: -24, near: 1, far: 90 });
    sun.shadow.bias = -0.0005; this.scene.add(sun); this.sun = sun;
    this.applyTier(tier);
  }

  get gl() { return this.renderer.getContext(); }

  applyTier(tier) {
    this.tier = tier; const T = TIERS[tier];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, T.maxPixelRatio));
    this.renderer.shadowMap.enabled = T.shadows; this.sun.castShadow = T.shadows;
    this.scene.traverse((o) => { if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.needsUpdate = true; }); } });
    for (const a of this.agents.values()) a.blob.visible = !T.shadows;
    this.minFrame = 1 / T.fpsCap;
    this.resize(true);
  }

  // ---- 建立辦公室 ----
  isPortrait() { const w = this.canvas.clientWidth, h = this.canvas.clientHeight; return !!w && h > w * 1.05; }

  build(departments, members) {
    this.root.clear(); this.agents.clear(); this.screens.clear(); this.overlay.textContent = ''; this.labels = [];
    this.inbox = null; this.inboxSheets = null;
    this._buildArgs = [departments, members];
    this.layout = computeLayout(departments, members, this.isPortrait());
    const { zones, bounds: BB } = this.layout;
    const seg = TIERS[this.tier].segments;
    const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0, ...o });
    const box = (w, h, d, m, x, y, z, cast = true) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); b.castShadow = cast; b.receiveShadow = true; this.root.add(b); return b; };

    // 地板
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(BB.x1 - BB.x0 + 4, BB.z1 - BB.z0 + 4), mat(0xd9d3c7));
    floor.rotation.x = -Math.PI / 2; floor.position.set((BB.x0 + BB.x1) / 2, 0, (BB.z0 + BB.z1) / 2); floor.receiveShadow = true; this.root.add(floor);
    const corrM = mat(0xcfc8ba);
    const plane = (w, d, x, z) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), corrM); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.005, z); m.receiveShadow = true; this.root.add(m); };
    for (const c of this.layout.corridors) plane(BB.x1 - BB.x0, CORR, (BB.x0 + BB.x1) / 2, c.cz);
    if (this.layout.aisle) { const a = this.layout.aisle; plane(AISLE, a.z1 - a.z0, a.x, (a.z0 + a.z1) / 2); }

    // 部門區塊與隔間
    const wallM = mat(0xfafaf7), wallTop = mat(0xb9b2a4);
    const wallH = 0.7, wallT = 0.18;
    for (const z of Object.values(zones)) {
      const w = z.x1 - z.x0;
      const f = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.1, ROW_D - 0.1), mat(z.tint));
      f.rotation.x = -Math.PI / 2; f.position.set(z.cx, 0.01, z.cz); f.receiveShadow = true; this.root.add(f);
      const outerZ = z.doorZ === z.z0 ? z.z1 : z.z0;                                       // 門的對面那道牆
      const tall = z.row === 0 || z.lastRow;
      box(w, wallH * (tall ? 1.6 : 1), wallT, wallM, z.cx, wallH * (tall ? 0.8 : 0.5), outerZ);
      box(wallT, wallH, ROW_D, wallM, z.x0, wallH / 2, z.cz);                             // 左隔間
      if (Math.abs(z.x1 - this.layout.xEnd) < 0.01) box(wallT, wallH, ROW_D, wallM, z.x1, wallH / 2, z.cz);
      const gap = z.id === 'lounge' ? 3.2 : 2.0;                                           // 走道側（含門）
      const gl = z.doorX - gap / 2 - z.x0, gr = z.x1 - (z.doorX + gap / 2);
      if (gl > 0.05) box(gl, wallH, wallT, wallM, z.x0 + gl / 2, wallH / 2, z.doorZ);
      if (gr > 0.05) box(gr, wallH, wallT, wallM, z.x1 - gr / 2, wallH / 2, z.doorZ);
      // 牆頂細線
      if (tall) box(w, 0.03, wallT + 0.02, wallTop, z.cx, wallH * 1.6 + 0.015, outerZ, false);
      // 部門名稱放在區塊外側的左角落，避開座位與人物
      this.addLabel('zone-label', z.name, () => v3(z.x0 + 0.35, z.doorZ === z.z0 ? z.z1 - 0.45 : z.z0 + 0.45, 0.1));
    }

    // 座位（桌、椅、螢幕）
    const deskM = mat(0xc9a77c), legM = mat(0x6b6258), chairM = mat(0x3b4149), monM = mat(0x22262b, { roughness: 0.5 });
    const panelM = mat(0xb9c3cf, { roughness: 0.95 }), trimM = mat(0x7d8794);
    for (const m of members) {
      const s = this.layout.seats[m.name]; if (!s) continue;
      const f = s.face || 1; // 1：面向後方（背對鏡頭）；-1：面向前方（總經理）
      const dw = s.big ? 2.6 : 1.7, dz = s.z - 0.95 * f;
      box(dw, 0.08, 0.9, deskM, s.x, 0.78, dz);
      for (const sx of [-1, 1]) box(0.08, 0.74, 0.8, legM, s.x + sx * (dw / 2 - 0.08), 0.37, dz);
      box(0.6, 0.38, 0.05, monM, s.x, 1.08, dz - 0.25 * f);
      box(0.08, 0.2, 0.08, monM, s.x, 0.9, dz - 0.27 * f);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.32), new THREE.MeshStandardMaterial({ color: 0x0c0e11, emissive: 0x000000, roughness: 0.3 }));
      screen.position.set(s.x, 1.08, dz - 0.222 * f); if (f < 0) screen.rotation.y = Math.PI; this.root.add(screen); this.screens.set(m.name, screen);
      box(0.55, 0.08, 0.55, chairM, s.x, 0.48, s.z);                                       // 椅墊
      box(0.55, 0.6, 0.08, chairM, s.x, 0.8, s.z + 0.26 * f);                              // 椅背
      box(0.08, 0.44, 0.08, legM, s.x, 0.22, s.z, false);
      if (s.big) {
        box(0.35, 0.02, 0.25, mat(0xf4f1ea), s.x + 0.8, 0.83, dz + 0.1 * f, false); box(0.12, 0.25, 0.12, mat(0x2a6d4a), s.x + 0.95, 0.95, dz - 0.2 * f);
        // 待審閱文件堆：一張代表一筆，最多疊 10 張
        this.inbox = new THREE.Group(); this.inbox.position.set(s.x - 0.62, 0.83, dz + 0.1 * f); this.inbox.scale.setScalar(1.35); this.root.add(this.inbox);
        const tray = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.38), mat(0x5d4a38)); this.inbox.add(tray);
        const paperM = mat(0xfbfaf6);
        this.inboxSheets = Array.from({ length: 10 }, (_, i) => {
          const sh = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.022, 0.3), paperM);
          sh.position.set((i % 2 ? 0.012 : -0.01), 0.03 + i * 0.024, (i % 3) * 0.006); sh.rotation.y = (i % 2 ? 0.05 : -0.04); sh.visible = false; this.inbox.add(sh); return sh;
        });
      }
      // 部門裡每人一個隔間（總經理室本身就是獨立房間，不加）
      if (s.zone !== 'gm') {
        const HW = 1.15, H = 1.0, T = 0.07;
        const zf = s.z - 1.6, zb = s.z + 0.85, len = zb - zf;
        box(HW * 2 + T, H, T, panelM, s.x, H / 2, zf);                          // 前隔板
        for (const sx of [-1, 1]) box(T, H, len, panelM, s.x + sx * HW, H / 2, zf + len / 2); // 左右隔板
        box(HW * 2 + T, 0.04, T + 0.03, trimM, s.x, H + 0.02, zf, false);       // 隔板頂條
        for (const sx of [-1, 1]) box(T + 0.03, 0.04, len, trimM, s.x + sx * HW, H + 0.02, zf + len / 2, false);
        // 名牌：掛在前隔板上緣，朝向鏡頭
        const plate = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 0.55), new THREE.MeshBasicMaterial({ map: nameTexture(m.name, m.color, m.title), transparent: true }));
        plate.position.set(s.x, H + 0.36, zf + 0.02); plate.rotation.x = -0.55; this.root.add(plate);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.12, 0.05), trimM); post.position.set(s.x, H + 0.05, zf); this.root.add(post);
      }
    }

    // 總經理室：書櫃與地毯
    const gm = zones.gm;
    const rug = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 3.2), mat(0xb6463f));
    rug.rotation.x = -Math.PI / 2; { const gs = this.layout.seats[[...this.layout.gmIds][0]]; rug.position.set(gs ? gs.x : gm.cx, 0.015, gs ? gs.z + 0.5 * (gs.face || 1) * -1 : gm.cz); } rug.receiveShadow = true; this.root.add(rug);
    // 總經理背後的書櫃
    { const gs = this.layout.seats[[...this.layout.gmIds][0]]; const bx = gs ? gs.x : gm.cx;
      for (const sx of [-1, 1]) box(2.4, 1.6, 0.4, mat(0x7a5a3a), bx + sx * 2.6, 0.8, gm.z0 + 0.4); }
    // 會議桌（總經理室右側）
    if (gm.x1 - gm.x0 > 20) {
      const mx = gm.x1 - 6, mz = gm.cz + 0.3;
      const mt = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.08, 40), mat(0x8a6a4a)); mt.scale.z = 0.62; mt.position.set(mx, 0.76, mz); mt.castShadow = true; this.root.add(mt);
      box(0.25, 0.72, 0.25, legM, mx, 0.36, mz, false);
      for (const [cx, cz] of [[-1.9, 0], [1.9, 0], [-0.7, -1.25], [0.7, -1.25], [-0.7, 1.25], [0.7, 1.25]]) box(0.5, 0.5, 0.5, chairM, mx + cx, 0.25, mz + cz);
      // 白板
      box(3.2, 1.4, 0.08, mat(0xfafafa), mx, 1.4, gm.z0 + 0.3); box(3.3, 0.06, 0.12, mat(0x9aa3ad), mx, 0.7, gm.z0 + 0.32, false);
    }

    // 休息區：茶几、沙發、植物、咖啡機
    const L = zones.lounge, T = L.table;
    const lrug = new THREE.Mesh(new THREE.CircleGeometry(3.4, 48), mat(0xe2d3bb)); lrug.scale.z = 0.82;
    lrug.rotation.x = -Math.PI / 2; lrug.position.set(T.x, 0.015, T.z); lrug.receiveShadow = true; this.root.add(lrug);
    const table = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.08, 32), mat(0x8a6a4a)); table.position.set(T.x, 0.45, T.z); table.castShadow = true; this.root.add(table);
    const tleg = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 0.45, seg), legM); tleg.position.set(T.x, 0.22, T.z); this.root.add(tleg);
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.07, 0.14, seg), mat(0xffffff)); cup.position.set(T.x + 0.3, 0.56, T.z - 0.1); this.root.add(cup);
    const sofaM = mat(0x6c8fb3);
    const sofaZ = L.row === 0 ? L.z0 + 0.7 : L.z1 - 0.75;
    box(4.6, 0.45, 1.0, sofaM, T.x, 0.32, sofaZ); box(4.6, 0.6, 0.25, sofaM, T.x, 0.75, sofaZ + (L.row === 0 ? -0.4 : 0.4));
    box(1.0, 0.45, 2.4, sofaM, L.x1 - 0.8, 0.32, T.z); box(0.25, 0.6, 2.4, sofaM, L.x1 - 0.4, 0.75, T.z);
    const plant = (x, z) => {
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.24, 0.5, seg), mat(0xd6cfc2)); pot.position.set(x, 0.25, z); pot.castShadow = true; this.root.add(pot);
      const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55, 0), mat(0x5e9e5a, { flatShading: true })); leaf.position.set(x, 0.95, z); leaf.castShadow = true; this.root.add(leaf);
    };
    plant(L.x0 + 0.8, L.row === 0 ? L.z0 + 0.8 : L.z1 - 0.8); plant(L.x1 - 0.8, L.row === 0 ? L.z1 - 0.8 : L.z0 + 0.8);
    plant(gm.x1 - 0.7, gm.row === 0 ? gm.z1 - 0.7 : gm.z0 + 0.7);
    box(0.7, 1.3, 0.6, mat(0x3a3f46), L.x0 + 0.7, 0.65, L.cz + 1.8); box(0.5, 0.15, 0.3, mat(0xc0392b), L.x0 + 0.7, 1.0, L.cz + 1.45, false);

    // 小人
    for (const m of members) this.agents.set(m.name, new Agent(this, m));
    this.resize(true);
  }

  addLabel(cls, text, posFn) {
    const el = document.createElement('div'); el.className = cls; el.textContent = text;
    this.overlay.appendChild(el); (this.labels ||= []).push({ el, posFn });
    return el;
  }

  // ---- 路徑 ----
  innerDoor(zid) { const z = this.layout.zones[zid]; return v3(z.doorX, z.doorZ + (z.doorZ === z.z1 ? -0.7 : 0.7)); }
  outerDoor(zid) { const z = this.layout.zones[zid]; return v3(z.doorX, z.corrZ); }

  // 從門口走到目的地的路線（不含門口）
  inPath(dest) {
    const { seats, spots, report, zones } = this.layout;
    if (dest.kind === 'seat') { const s = seats[dest.name]; const z = zones[s.zone]; if (s.face < 0) return [v3(z.doorX, s.z), v3(s.x, s.z)]; return [v3(z.doorX, s.z + 1.0), v3(s.x, s.z + 1.0), v3(s.x, s.z)]; }
    if (dest.kind === 'report') { const z = zones.gm; return report.side ? [v3(z.doorX, report.z - dest.slot * 0.8), v3(report.x, report.z - dest.slot * 0.8)] : [v3(z.doorX, report.z), v3(report.x + dest.slot * 0.7, report.z)]; }
    const sp = spots[dest.name]; const L = zones.lounge; const door = this.innerDoor('lounge');
    const target = v3(sp.x, sp.z); return [...avoidCircle(door, target, L.table, 1.4), target];
  }
  destZone(dest) { return dest.kind === 'seat' ? this.layout.seats[dest.name].zone : dest.kind === 'report' ? 'gm' : 'lounge'; }
  destPoint(dest) { const p = this.inPath(dest); return p[p.length - 1]; }

  route(fromDest, toDest) {
    const pts = [];
    const exit = this.inPath(fromDest).slice(0, -1).reverse();
    const za = this.destZone(fromDest), zb = this.destZone(toDest);
    pts.push(...exit, this.innerDoor(za));
    if (za !== zb) {
      const A = this.layout.zones[za], B = this.layout.zones[zb];
      pts.push(this.outerDoor(za));
      // 不同走道：經過左側縱向走道
      if (A.corrZ !== B.corrZ && this.layout.aisle) pts.push(v3(this.layout.aisle.x, A.corrZ), v3(this.layout.aisle.x, B.corrZ));
      pts.push(this.outerDoor(zb), this.innerDoor(zb));
    }
    pts.push(...this.inPath(toDest));
    return pts;
  }

  // ---- 遞文件動畫 ----
  flyPaper(from, color) {
    const to = new THREE.Vector3();
    if (this.inbox) this.inbox.localToWorld(to.set(0, 0.3, 0));
    else { const z = this.layout.zones.gm; this.root.localToWorld(to.set(z.cx, 0.9, z.cz)); }
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.03, 0.46), new THREE.MeshStandardMaterial({ color, roughness: 0.6 }));
    m.position.copy(from); this.scene.add(m);
    (this.flyers ||= []).push({ m, from: from.clone(), to, t0: this.clock.elapsedTime, dur: 0.7 });
  }
  _updateFlyers(t) {
    if (!this.flyers?.length) return;
    this.flyers = this.flyers.filter((f) => {
      const p = Math.min(1, (t - f.t0) / f.dur), e = p * p * (3 - 2 * p);
      f.m.position.lerpVectors(f.from, f.to, e); f.m.position.y += Math.sin(p * Math.PI) * 0.9;
      f.m.rotation.y = e * Math.PI * 0.5;
      if (p >= 1) { this.scene.remove(f.m); f.m.geometry.dispose(); f.m.material.dispose(); return false; }
      return true;
    });
  }

  // ---- 待審閱數量 ----
  setPending(n) {
    this._lastPending = n;
    if (this.inboxSheets) this.inboxSheets.forEach((sh, i) => { sh.visible = i < Math.min(n, 10); });
    // 待審閱數量直接顯示在總經理的名牌上
    for (const name of this.layout?.gmIds || []) {
      const a = this.agents.get(name); if (!a) continue;
      let b = a.tag.querySelector('.review-badge');
      if (!b) { b = document.createElement('span'); b.className = 'review-badge'; a.tag.append(b); }
      b.textContent = `待審閱 ${n}`; b.style.display = n > 0 ? '' : 'none';
    }
  }

  // ---- 狀態 ----
  applyState(members) {
    this._lastMembers = members;
    let slot = 0;
    for (const m of members) {
      const a = this.agents.get(m.name); if (!a) continue;
      a.setData(m, m.status === 'done' ? slot++ : 0);
    }
  }

  // ---- 尺寸與鏡頭 ----
  resize(force = false) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight; if (!w || !h || !this.layout) return;
    if (!force && w === this._w && h === this._h) return; this._w = w; this._h = h;
    this.renderer.setSize(w, h, false);
    const portrait = h > w * 1.05;
    this.portrait = portrait;
    if (portrait !== this.layout.portrait && this._buildArgs) { this.build(...this._buildArgs); if (this._lastMembers) this.applyState(this._lastMembers); this.setPending(this._lastPending || 0); return; }
    this.root.updateMatrixWorld(true);
    this.camera.aspect = w / h;
    // 俯視角：從斜上方看，迭代調整距離讓整個辦公室剛好入鏡
    const BB = this.layout.bounds; const tilt = THREE.MathUtils.degToRad(portrait ? 32 : 40);
    const corners = []; for (const x of [BB.x0, BB.x1]) for (const z of [BB.z0, BB.z1]) for (const y of [0, 1.6]) corners.push(this.root.localToWorld(v3(x, z, y)));
    let dist = 40;
    for (let i = 0; i < 6; i++) {
      this.camera.position.set(0, Math.cos(tilt) * dist, Math.sin(tilt) * dist);
      this.camera.lookAt(0, 0, 0.6); this.camera.updateMatrixWorld(); this.camera.updateProjectionMatrix();
      let mx = 0; for (const c of corners) { const p = c.clone().project(this.camera); mx = Math.max(mx, Math.abs(p.x), Math.abs(p.y)); }
      dist *= mx / 0.92;
    }
    this.camera.position.set(0, Math.cos(tilt) * dist, Math.sin(tilt) * dist); this.camera.lookAt(0, 0, 0.6);
    this.camera.updateProjectionMatrix();
  }

  // ---- 互動 ----
  pick(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects([...this.agents.values()].map((a) => a.hit), false);
    return hits.length ? hits[0].object.userData.agent : null;
  }
  screenPos(agent, yOff = 2.3) {
    const p = agent.group.localToWorld(v3(0, 0, yOff)).project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * this._w, y: (-p.y * 0.5 + 0.5) * this._h };
  }

  // ---- 每幀 ----
  tick() {
    const dt = Math.min(0.1, this.clock.getDelta()); this._acc = (this._acc || 0) + dt;
    if (this._acc < this.minFrame * 0.95) return 0; const step = this._acc; this._acc = 0;
    const t = this.clock.elapsedTime;
    for (const a of this.agents.values()) a.update(step, t);
    this._updateFlyers(t);
    this.renderer.render(this.scene, this.camera);
    // HTML 標籤跟著 3D 位置走
    const tmp = new THREE.Vector3();
    for (const l of this.labels || []) {
      if (l.agent) { const hide = (l.agent.inCubicle && !this.portrait) || l.agent.handing; /* 直式畫面的名牌是側向的，改顯示浮動名字 */ if (hide !== l.hidden) { l.hidden = hide; l.el.style.display = hide ? 'none' : ''; } if (hide) continue; }
      const p = l.agent ? l.agent.group.localToWorld(tmp.set(0, 2.35, 0)) : this.root.localToWorld(tmp.copy(l.posFn()));
      p.project(this.camera);
      let x = (p.x * 0.5 + 0.5) * this._w;
      if (!l.agent) x = Math.max(4, Math.min(x, this._w - (l.w ||= l.el.offsetWidth) - 4)); // 部門名稱不要超出畫面
      l.el.style.left = `${x}px`; l.el.style.top = `${(-p.y * 0.5 + 0.5) * this._h}px`;
    }
    return step;
  }
}

// 名牌貼圖（名字＋代表色色條）
function nameTexture(name, color, title = '') {
  const c = document.createElement('canvas'); c.width = 512; c.height = 140; const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.strokeStyle = '#9aa3ad'; g.lineWidth = 6;
  g.beginPath(); g.roundRect(4, 4, 504, 132, 18); g.fill(); g.stroke();
  g.fillStyle = color; g.beginPath(); g.roundRect(4, 4, 26, 132, [18, 0, 0, 18]); g.fill();
  g.fillStyle = '#1f2328'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const F = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif';
  let size = title ? 54 : 64; g.font = `700 ${size}px ${F}`;
  while (g.measureText(name).width > 440 && size > 28) { size -= 4; g.font = `700 ${size}px ${F}`; }
  g.fillText(name, 272, title ? 52 : 72);
  if (title) { g.fillStyle = '#5b6570'; g.font = `500 34px ${F}`; g.fillText(title, 272, 106); } // 職稱
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

// ---------------- 小人 ----------------
let haloTex = null;
function getHalo() {
  if (haloTex) return haloTex;
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32); grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.35, 'rgba(255,255,255,.55)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64); haloTex = new THREE.CanvasTexture(c); return haloTex;
}

class Agent {
  constructor(office, m) {
    this.office = office; this.name = m.name; this.data = m;
    const seg = TIERS[office.tier].segments;
    const g = new THREE.Group(); this.group = g; g.scale.setScalar(1.3); office.root.add(g);
    const col = new THREE.Color(m.color);
    const dark = col.getHSL({ h: 0, s: 0, l: 0 }).l < 0.2;
    const bodyM = new THREE.MeshStandardMaterial({ color: col, roughness: 0.6 });
    this.body = new THREE.Group(); g.add(this.body);
    const skinM = new THREE.MeshStandardMaterial({ color: 0xf1d2b6, roughness: 0.7 });
    const pantsM = new THREE.MeshStandardMaterial({ color: dark ? 0x2b2f36 : 0x3d4654, roughness: 0.8 });
    const shoeM = new THREE.MeshStandardMaterial({ color: 0x1f2328, roughness: 0.6 });
    const part = (geo, mat, y, parent, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(0, y, z); m.castShadow = true; parent.add(m); return m; };
    // 身體與頭
    part(new THREE.CapsuleGeometry(0.26, 0.36, 4, seg), bodyM, 0.86, this.body);
    part(new THREE.SphereGeometry(0.25, seg, Math.max(6, seg * 0.75)), skinM, 1.5, this.body);
    const hair = part(new THREE.SphereGeometry(0.265, seg, 6, 0, Math.PI * 2, 0, Math.PI * 0.45), new THREE.MeshStandardMaterial({ color: dark ? 0x3a3a3a : col.clone().multiplyScalar(0.55), roughness: 0.8 }), 1.52, this.body);
    hair.castShadow = false;
    const eyeM = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
    for (const sx of [-0.085, 0.085]) { const e = new THREE.Mesh(new THREE.SphereGeometry(0.032, 6, 4), eyeM); e.position.set(sx, 1.52, 0.23); this.body.add(e); }
    if (col.getHSL({ h: 0, s: 0, l: 0 }).l > 0.85) { // 白色衣服加深色腰帶，避免跟地板糊在一起
      part(new THREE.CylinderGeometry(0.265, 0.265, 0.06, seg), new THREE.MeshStandardMaterial({ color: 0x7b8794 }), 0.62, this.body);
    }
    // 腿：髖關節 → 大腿 → 膝關節 → 小腿 → 鞋
    this.legs = [-1, 1].map((sd) => {
      const hip = new THREE.Group(); hip.position.set(sd * 0.12, 0.56, 0); this.body.add(hip);
      part(new THREE.CapsuleGeometry(0.085, 0.16, 3, seg), pantsM, -0.13, hip);
      const knee = new THREE.Group(); knee.position.y = -0.25; hip.add(knee);
      part(new THREE.CapsuleGeometry(0.075, 0.16, 3, seg), pantsM, -0.12, knee);
      part(new THREE.BoxGeometry(0.14, 0.07, 0.22), shoeM, -0.26, knee, 0.04);
      return { hip, knee };
    });
    // 手：肩關節 → 上臂 → 手肘 → 前臂 → 手掌
    this.arms = [-1, 1].map((sd) => {
      const sh = new THREE.Group(); sh.position.set(sd * 0.31, 1.12, 0); this.body.add(sh);
      part(new THREE.CapsuleGeometry(0.065, 0.16, 3, seg), bodyM, -0.12, sh);
      const el = new THREE.Group(); el.position.y = -0.24; sh.add(el);
      part(new THREE.CapsuleGeometry(0.06, 0.13, 3, seg), bodyM, -0.1, el);
      part(new THREE.SphereGeometry(0.07, 10, 8), skinM, -0.22, el);
      return { sh, el, sd };
    });
    // 要交給總經理的文件（資料夾＋紙），拿在右手
    this.doc = new THREE.Group();
    const light = col.getHSL({ h: 0, s: 0, l: 0 }).l > 0.8;
    const folder = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.03, 0.36), new THREE.MeshStandardMaterial({ color: light ? 0xd9a95b : col.clone().lerp(new THREE.Color(0xffffff), dark ? 0.35 : 0.15), roughness: 0.6 })); // 衣服太淺就用牛皮紙色
    const sheet = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.02, 0.32), new THREE.MeshStandardMaterial({ color: 0xfbfaf6, roughness: 0.9 }));
    sheet.position.set(0.012, 0.022, -0.01); this.doc.add(folder, sheet);
    this.doc.position.set(0, -0.27, 0.12); this.doc.rotation.x = 1.25; this.doc.visible = false;
    this.arms[1].el.add(this.doc);
    this.isGM = office.layout.gmIds.has(m.name);
    // 腳下狀態圈與假陰影
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.55, seg * 2), new THREE.MeshBasicMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.95 }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.03; g.add(this.ring);
    this.blob = new THREE.Mesh(new THREE.CircleGeometry(0.4, 16), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18, depthWrite: false }));
    this.blob.rotation.x = -Math.PI / 2; this.blob.position.y = 0.02; this.blob.visible = !TIERS[office.tier].shadows; g.add(this.blob);
    // 頭上燈
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffcc00 }));
    this.lamp.position.y = 2.08; g.add(this.lamp);
    this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: getHalo(), color: 0xffcc00, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.halo.scale.set(1.1, 1.1, 1); this.halo.position.y = 2.08; g.add(this.halo);
    this.lamp.visible = this.halo.visible = false;
    // 滑鼠偵測用的隱形圓柱
    this.hit = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 2.4, 8), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    this.hit.position.y = 1.1; this.hit.userData.agent = this; g.add(this.hit);

    this.tag = office.addLabel('name-tag', m.title ? `${m.name} · ${m.title}` : m.name, null);
    office.labels[office.labels.length - 1].agent = this;

    this.dest = { kind: 'seat', name: m.name };
    this.queue = []; this.path = []; this.waitUntil = 0; this.seated = false; this.status = null; this.facing = Math.PI;
    const p = office.destPoint(this.dest); g.position.copy(p);
  }

  setData(m, slot) {
    const prev = this.data; this.data = m;
    const first = this.status === null;
    const changed = m.status !== this.status || (m.status === 'done' && m.updatedAt !== prev.updatedAt);
    this.status = m.status;
    const meta = STATUS_META[m.status];
    this.ring.material.color.set(meta.color);
    this.tag.style.borderLeftColor = meta.color;
    if (!changed && !first) return;
    const want = { kind: 'seat', name: this.name }; // 每個人沒有工作時也坐在自己位子上（休息區只當擺設）
    if (first) { this.dest = want; this.group.position.copy(this.office.destPoint(want)); this.queue = []; this.arrive(); return; }
    const plan = [];
    if (m.status === 'done' && !this.office.layout.gmIds.has(this.name) && m.via !== 'hook') { // Claude Code 完成不交件
      plan.push({ go: { kind: 'report', name: this.name, slot }, carry: true }, { wait: 2.4, handover: true }, { go: want });
    } else if (m.status === 'done') {
      plan.push({ go: want }, { wait: 1.8, cheer: true });   // 總經理自己完成：原地開心一下
    } else plan.push({ go: want });
    this.queue = plan; // 新狀態覆蓋還沒執行的計畫；正在走的那段會走完
  }

  arrive() {
    const d = this.dest;
    this.seated = d.kind === 'seat';
    if (d.kind === 'seat') this.facing = (this.office.layout.seats[this.name]?.face || 1) < 0 ? 0 : Math.PI;
    else if (d.kind === 'report') { const gs = this.office.layout.seats[[...this.office.layout.gmIds][0]]; const p = this.group.position; this.facing = gs ? Math.atan2(gs.x - p.x, gs.z - p.z) : 0; }
    else { const T = this.office.layout.zones.lounge.table; const p = this.group.position; this.facing = Math.atan2(T.x - p.x, T.z - p.z); }
  }

  update(dt, t) {
    const g = this.group;
    // 執行計畫
    if (!this.path.length && t >= this.waitUntil && this.queue.length) {
      const step = this.queue.shift();
      if (step.go) {
        const same = step.go.kind === this.dest.kind && step.go.name === this.dest.name && step.go.kind !== 'report';
        this.carrying = !!step.carry;
        if (!same) { this.path = this.office.route(this.dest, step.go); this.dest = step.go; this.seated = false; }
      } else if (step.wait) {
        this.waitUntil = t + step.wait; this.cheerUntil = step.cheer ? t + step.wait : 0; this.seated = false;
        if (step.handover) { this.handStart = t; this.handUntil = t + step.wait; this.handedOff = false; }
      }
    }
    let walking = false;
    if (this.path.length) {
      const target = this.path[0]; const dx = target.x - g.position.x, dz = target.z - g.position.z; const d = Math.hypot(dx, dz);
      const stepLen = SPEED * dt;
      if (d <= stepLen) { g.position.x = target.x; g.position.z = target.z; this.path.shift(); if (!this.path.length) this.arrive(); }
      else { g.position.x += (dx / d) * stepLen; g.position.z += (dz / d) * stepLen; this.facing = Math.atan2(dx, dz); }
      walking = true;
    }
    // 轉向（平滑）
    let diff = this.facing - g.rotation.y; diff = Math.atan2(Math.sin(diff), Math.cos(diff)); g.rotation.y += diff * Math.min(1, dt * 10);
    // 姿勢（身體高度＋手腳關節角度，平滑過渡）
    const sit = this.seated && !walking;
    const cheer = this.cheerUntil > t;
    const ph = t * 10;
    let by = 0;
    const L = { hip: [0, 0], knee: [0, 0], sh: [0, 0], el: [0, 0], splay: 0.1 };
    if (walking) {
      by = Math.abs(Math.sin(ph)) * 0.04;
      L.hip = [Math.sin(ph) * 0.65, -Math.sin(ph) * 0.65];
      L.knee = [Math.max(0, -Math.sin(ph)) * 0.9, Math.max(0, Math.sin(ph)) * 0.9];
      L.sh = [-Math.sin(ph) * 0.55, Math.sin(ph) * 0.55]; L.el = [-0.35, -0.35];
      if (this.carrying) { L.sh[1] = -0.65; L.el[1] = -1.05; } // 右手拿著文件
    } else if (this.handUntil > t) {
      // 遞文件：雙手往前伸 → 文件飛到總經理桌上 → 手放下、點頭
      const pr = (t - this.handStart) / (this.handUntil - this.handStart);
      if (pr < 0.6) { L.sh = [-1.3, -1.3]; L.el = [-0.25, -0.25]; L.splay = 0.03; }
      else { L.sh = [0, 0]; L.el = [-0.15, -0.15]; by = pr < 0.8 ? -0.03 : 0; }
      if (pr >= 0.38 && !this.handedOff) {
        this.handedOff = true; this.carrying = false;
        this.office.flyPaper(this.doc.getWorldPosition(new THREE.Vector3()), this.doc.children[0].material.color);
      }
    } else if (cheer) {
      by = Math.abs(Math.sin(t * 7)) * 0.3;
      const w = Math.sin(t * 9) * 0.25;
      L.sh = [-2.85 + w, -2.85 - w]; L.el = [-0.25, -0.25]; L.splay = 0.4;
      L.knee = [by * 1.2, by * 1.2];
    } else if (sit) {
      by = -0.13;
      L.hip = [-1.5, -1.5]; L.knee = [1.45, 1.45];
      if (this.status === 'working') {          // 打字
        L.sh = [-0.55 + Math.sin(t * 14) * 0.07, -0.55 - Math.sin(t * 14) * 0.07]; L.el = [-1.05, -1.05]; L.splay = 0.05;
      } else if (this.status === 'error') {     // 雙手抱頭
        L.sh = [-2.6, -2.6]; L.el = [-2.0, -2.0]; L.splay = 0.55;
      } else { L.sh = [-0.35, -0.35]; L.el = [-0.9, -0.9]; L.splay = 0.08; }
    } else {
      by = Math.sin(t * 1.6 + this.name.length) * 0.015;
      L.sh = [Math.sin(t * 1.6) * 0.05, -Math.sin(t * 1.6) * 0.05]; L.el = [-0.15, -0.15];
    }
    const k = Math.min(1, dt * 12);
    const ease = (obj, key, target) => { obj[key] += (target - obj[key]) * k; };
    this.body.position.y += (by - this.body.position.y) * Math.min(1, dt * 14);
    this.body.rotation.z = walking ? Math.sin(ph) * 0.04 : 0;
    this.legs.forEach((lg, i) => { ease(lg.hip.rotation, 'x', L.hip[i]); ease(lg.knee.rotation, 'x', L.knee[i]); });
    this.arms.forEach((a, i) => { ease(a.sh.rotation, 'x', L.sh[i]); ease(a.el.rotation, 'x', L.el[i]); ease(a.sh.rotation, 'z', a.sd * L.splay); });
    this.doc.visible = !!this.carrying;
    this.handing = this.handUntil > t; // 遞文件時暫時隱藏浮動名字，避免擋住動作
    // 頭上燈
    let lamp = null, on = true;
    if (this.status === 'waiting') lamp = 0xffc400;
    else if (this.status === 'error') { lamp = 0xff2d2d; on = Math.sin(t * 12) > -0.1; }
    else if (this.status === 'done' && (this.cheerUntil > t || this.path.length)) lamp = 0x2bd47d;
    this.lamp.visible = this.halo.visible = !!lamp && on;
    if (lamp) { this.lamp.material.color.setHex(lamp); this.halo.material.color.setHex(lamp); const s = this.status === 'waiting' ? 1 + Math.sin(t * 3) * 0.12 : 1.15; this.halo.scale.set(s, s, 1); }
    this.ring.material.opacity = this.status === 'error' ? (on ? 1 : 0.35) : 0.95;
    // 坐在自己的隔間裡時，名字由隔間名牌顯示
    this.inCubicle = this.dest.kind === 'seat' && !walking && this.office.layout.seats[this.name]?.zone !== 'gm';
    // 螢幕
    const scr = this.office.screens.get(this.name);
    if (scr) {
      const atDesk = this.dest.kind === 'seat' && !walking;
      const c = !atDesk ? 0x000000 : this.status === 'working' ? 0x6fc3ff : this.status === 'error' ? (on ? 0xff3b3b : 0x400000) : this.status === 'waiting' ? 0x6a5200 : 0x000000;
      scr.material.emissive.setHex(c); scr.material.emissiveIntensity = this.status === 'working' ? 1.4 + Math.sin(t * 5) * 0.15 : 1;
    }
  }
}
