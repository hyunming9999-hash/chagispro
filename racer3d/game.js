/* ============================================================
   차기스 RACER 3D — 검은 차를 따돌려라 (FFX Runner 방식, 버티기 기록제)
   - Three.js r170. 차량·매장 3D 모델은 Higgsfield(Meshy)로 제작.
   - 밤의 도시 격자 맵을 자유 주행. 검은 추격차가 들이받으면 내구도↓,
     달리면 연료↓. 차기스 PRO 매장의 정비 구역에 들어가면 덴트 복원 + 주유.
   - 기록 = 버틴 시간.
   ============================================================ */
import * as THREE from 'three';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { MeshoptDecoder } from './vendor/meshopt_decoder.module.js';
import { Snd } from './audio.js?v=8';

const CFG = Object.assign({ rankEndpoint: '', game: '3d' }, window.CHAGIS_RACER3D || {});
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const IS_TOUCH = matchMedia('(pointer:coarse)').matches;
const TAU = Math.PI * 2;
const angNorm = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };

/* ---------------- 맵 상수 (FFX Runner식 열린 필드) ---------------- */
const ARENA = 280, HALF = ARENA / 2;          // 280m × 280m 필드, 가장자리 방호벽
const L = ARENA;                              // 미니맵 스케일용
const obstacles = [];                         // {x0,x1,z0,z1,h,kind}
/* ---- 지형(언덕): 타원형 부드러운 둔덕의 합 ---- */
const HILLS = [{ x: 58, z: 58, rx: 42, rz: 40, h: 6.5 }, { x: 92, z: 18, rx: 24, rz: 30, h: 4.2 }, { x: 95, z: -34, rx: 26, rz: 40, h: 4.6 }, { x: -120, z: -10, rx: 18, rz: 70, h: 4 }, { x: 30, z: 100, rx: 30, rz: 20, h: 3 }];
function terrainH(x, z) { let y = 0; for (const k of HILLS) { const dx = (x - k.x) / k.rx, dz = (z - k.z) / k.rz, d2 = dx * dx + dz * dz; if (d2 < 1) { const t = 1 - d2; y += k.h * t * t; } } return y; }
/* ---- 도로: 링 도로(둥근 사각형) + 남북 직선 도로 ---- */
const RING = { R: 92, C: 34, W: 10 }, NS_ROAD = { x: 0, W: 10 };
const ringPts = [];                            // 링 도로 중심선 샘플 (시계 방향)
(function sampleRing() { const R = RING.R, C = RING.C, a = R - C; const pts = []; const arc = (cx, cz, a0, a1) => { for (let i = 0; i <= 8; i++) { const t = a0 + (a1 - a0) * i / 8; pts.push([cx + Math.cos(t) * C, cz + Math.sin(t) * C]); } };
  arc(a, -a, -Math.PI / 2, 0); arc(a, a, 0, Math.PI / 2); arc(-a, a, Math.PI / 2, Math.PI); arc(-a, -a, Math.PI, Math.PI * 1.5);
  // 직선 구간도 촘촘히: 연속 점 사이를 8m 간격으로 보간
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; const d = Math.hypot(q[0] - p[0], q[1] - p[1]); const n = Math.max(1, Math.round(d / 8)); for (let k = 0; k < n; k++) ringPts.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]); } })();
/* 링 도로 중심선까지의 거리 (둥근 사각형의 SDF) */
function ringDist(x, z) { const a = RING.R - RING.C; const qx = Math.max(Math.abs(x) - a, 0), qz = Math.max(Math.abs(z) - a, 0); return Math.abs(Math.hypot(qx, qz) + Math.min(Math.max(Math.abs(x) - a, Math.abs(z) - a), 0) - RING.C); }
function onRoad(x, z) { return ringDist(x, z) < RING.W / 2 || (Math.abs(x - NS_ROAD.x) < NS_ROAD.W / 2 && Math.abs(z) < RING.R); }
/* 잔디 구역: 북서 공원, 남동 언덕, 동·서 바깥 띠 */
const GRASS = [{ x0: -84, x1: -8, z0: -84, z1: -8 }, { x0: 8, x1: 84, z0: 8, z1: 84 }, { x0: 99, x1: HALF, z0: -HALF, z1: HALF }, { x0: -HALF, x1: -99, z0: -HALF, z1: HALF }];
function onGrass(x, z) { if (onRoad(x, z)) return false; for (const g of GRASS) if (x > g.x0 && x < g.x1 && z > g.z0 && z < g.z1) return true; return false; }
function surfaceAt(x, z) { return onRoad(x, z) ? 'road' : onGrass(x, z) ? 'grass' : 'asphalt'; }
const VEH = {
  hero:    { file: 'assets/hero.glb',    len: 4.5, w: 1.95 },
  traffic: { file: 'assets/traffic.glb', len: 3.9, w: 1.85 },
  truck:   { file: 'assets/truck.glb',   len: 5.8, w: 2.15 },
  chaser:  { file: 'assets/chaser.glb',  len: 4.8, w: 2.05, optional: 'traffic' },
  shop:    { file: 'assets/shop.glb',    len: 16,  w: 16, forward: 'z+' },
  bldg:    { file: 'assets/bldg_a.glb',  len: 15,  w: 9, forward: 'z+', scaleAxisX: true, optional: true },   // 상가 건물 (없으면 절차 생성 건물)
};
const TINTS = [0xf2f2f2, 0xd7dde6, 0xff6a4a, 0xffd04a, 0x8fd16a, 0x6ec1ff, 0xc98cf5, 0x7a8597, 0xffa36b];

/* ---------------- 전역 ---------------- */
let renderer, scene, camera, moon, hemi, clock, skyDome;
let models = {};
let hero, heroLight, heroGlowL = [], heroGlowR = [];
const boxes = [];                 // 충돌용 AABB {x0,x1,z0,z1}
const chasers = [], civs = [], shops = [];
const particles = [];
let rng = Math.random, G, mini, miniBase;
const hud = {};

function newGame() {
  return {
    mode: 'idle', t: 0, level: 1, count: 3, lastBeep: 0, seed: (Math.random() * 4e9) >>> 0,
    car: { x: 0, z: 0, a: 0, v: 0, steer: 0, brake: false },
    dmg: 0, fuel: 100, immune: 0, shake: 0, pit: null, dead: 0, deadWhy: '',
    hits: 0, pits: 0, kmhMax: 0, dist: 0, warnBeep: 0, lastHitBy: new Map(), stuckT: 0, stuckHint: 0,
  };
}
function makeRng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/* 플레이어 최고 속도: 시간이 지날수록 조금씩 ↑ (m/s) */
const vmaxPlayer = () => Math.min(40, 27 + 0.035 * G.t);
/* 난이도 곡선 — 20초마다 레벨 ↑, 갈수록 가팔라짐 */
const LEVEL_SEC = 20;
/* 추격차 최고 속도 배율: LV1 = 플레이어와 동일, 레벨마다 +3.5% (최대 1.4배) */
const chaserFactor = () => Math.min(1.4, 1.0 + 0.035 * (G.level - 1));
/* 동시에 돌아다니는 검은 차 수: 2대로 시작, 20초마다 +1 (최대 8대) */
const chaserTarget = () => Math.min(8, 2 + Math.floor(G.t / LEVEL_SEC));
/* 피해 배율: 레벨마다 +5% (최대 1.8배) · 연료 소모 배율: 레벨마다 +3% (최대 1.6배) */
const dmgMul = () => Math.min(1.8, 1 + .05 * (G.level - 1));
const fuelMul = () => Math.min(1.6, 1 + .03 * (G.level - 1));
/* 받힌 뒤 멈칫하는 시간: 레벨이 오를수록 짧아짐 */
const stunTime = () => Math.max(.45, 1.0 - .04 * (G.level - 1));
/* 매장 순환: 3곳 중 한 곳만 OPEN. 이용하면 그곳은 닫히고 다음 매장(A→C→B→A)이 열림 */
let openShop = 0;
const SHOP_NEXT = (i) => (i + 2) % shops.length;
/* 체력 통을 2/3로: 모든 피해에 1.5배 */
const HP_SCALE = 1.5;
/* 연료 통을 2/3로: 주행 소모 1.5배 (가득 ≈ 47초 전속) */
const FUEL_SCALE = 1.5;
/* 부스터: 최고속 1.7배·가속 40, 누르는 동안 가득 찬 연료가 6초면 바닥 (레벨 무관) */
const BOOST_VMAX = 1.7, BOOST_ACCEL = 40, BOOST_SEC = 6;
const kmhOf = (v) => Math.round(Math.abs(v) * 3.6);

/* ============================================================
   렌더러 / 조명 / 하늘
   ============================================================ */
function setupRenderer() {
  renderer = new THREE.WebGLRenderer({ canvas: $('#gl'), antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, IS_TOUCH ? 1.6 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  scene = new THREE.Scene(); scene.fog = new THREE.Fog(0x120f26, 90, 330);
  camera = new THREE.PerspectiveCamera(62, 1, 0.3, 900);
  clock = new THREE.Clock();
  hemi = new THREE.HemisphereLight(0x6a7fcc, 0x241a2e, 0.95); scene.add(hemi);
  moon = new THREE.DirectionalLight(0xaebfff, 1.7); moon.castShadow = true; moon.shadow.mapSize.set(1536, 1536); moon.shadow.bias = -0.0006; moon.shadow.normalBias = 0.03;
  const sc = moon.shadow.camera; sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 1; sc.far = 140;
  scene.add(moon, moon.target);
  const skyTex = new THREE.TextureLoader().load('assets/sky.jpg'); skyTex.colorSpace = THREE.SRGBColorSpace; skyTex.wrapS = THREE.RepeatWrapping; skyTex.repeat.set(2, 1);
  skyDome = new THREE.Mesh(new THREE.CylinderGeometry(800, 800, 420, 48, 1, true), new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false, color: 0x8f8fb8 }));
  skyDome.position.y = 120; scene.add(skyDome); scene.background = new THREE.Color(0x0b0a1c);
  onResize(); addEventListener('resize', onResize);
}
function onResize() { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }

/* ============================================================
   텍스처 (캔버스)
   ============================================================ */
function canvasTex(w, h, draw, opt = {}) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = opt.wrap === false ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); return t; }
function asphalt(g, w, h) { g.fillStyle = '#282c35'; g.fillRect(0, 0, w, h); for (let i = 0; i < w * h / 90; i++) { const v = Math.random(); g.fillStyle = v < .5 ? `rgba(255,255,255,${Math.random() * .06})` : `rgba(0,0,0,${Math.random() * .22})`; g.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2); } }
/* 창문 타일: 12m × 12m, 4×4 창, 일부만 불 켜짐 */
function windowTexture(lit) { return canvasTex(1024, 1024, (g, w, h) => { g.fillStyle = lit ? '#000' : '#2a3042'; g.fillRect(0, 0, w, h); if (!lit) { for (let i = 0; i < 3000; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * .05})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); } }
  const cell = w / 4; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const on = Math.random() < .55; const x = i * cell + cell * .22, y = j * cell + cell * .2, ww = cell * .56, hh = cell * .5; if (lit) { g.fillStyle = on ? ['#d9a65a', '#e8c38a', '#8fb4d9', '#d9a86a'][(Math.random() * 4) | 0] : '#000000'; } else { g.fillStyle = on ? '#3d4760' : '#141a28'; } g.fillRect(x, y, ww, hh); if (lit && on) { g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(x, y + hh * .5, ww, 3); g.fillRect(x + ww * .5, y, 3, hh); } } }); }
function glowTexture() { if (glowTexture.t) return glowTexture.t; return glowTexture.t = canvasTex(128, 128, (g) => { const gr = g.createRadialGradient(64, 64, 2, 64, 64, 62); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.35, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }, { wrap: false }); }
function textTexture(lines, opt = {}) { return canvasTex(opt.w || 1024, opt.h || 384, (g, W, H) => { g.fillStyle = opt.bg || '#0a1b38'; roundRect(g, 0, 0, W, H, 40); g.fill(); if (opt.border) { g.lineWidth = 14; g.strokeStyle = opt.border; roundRect(g, 7, 7, W - 14, H - 14, 36); g.stroke(); } g.textAlign = 'center'; g.textBaseline = 'middle'; lines.forEach((ln) => { g.font = `${ln.weight || 'bold'} ${ln.size || 120}px "Black Han Sans","Noto Sans KR","Apple SD Gothic Neo","Malgun Gothic",sans-serif`; g.fillStyle = ln.color || '#fff'; g.fillText(ln.text, W / 2 + (ln.dx || 0), ln.y); }); }, { wrap: false }); }
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

/* ============================================================
   필드 생성 — 열린 아스팔트 광장 + 덩어리 장애물(건물·컨테이너·방호벽) + 차기스 PRO 매장 3곳
   ============================================================ */
function mkWallBuf() { return { pos: [], uv: [], n: [], idx: [], col: [] }; }
/* 수직 사각형 벽면: (ax,az)->(bx,bz), 높이 y0~y1, uv u0~u1 / v0~v1. shade: 면별 밝기(입체감) */
function pushQuad(B, ax, az, bx, bz, nx, nz, y0, y1, u0, u1, v0, v1, shade = 1) {
  const base = B.pos.length / 3;
  B.pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az); for (let k = 0; k < 4; k++) B.n.push(nx, 0, nz);
  B.uv.push(u0, v0, u1, v0, u1, v1, u0, v1); B.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  const lo = shade * .55, hi = shade;        // 아래쪽은 어둡게(바닥 그늘), 위는 밝게
  B.col.push(lo, lo, lo, lo, lo, lo, hi, hi, hi, hi, hi, hi);
}
function pushBoxTop(B, x0, z0, x1, z1, y, shade = 1) {
  const b = B.pos.length / 3; B.pos.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1); for (let k = 0; k < 4; k++) { B.n.push(0, 1, 0); B.col.push(shade, shade, shade); }
  B.uv.push(0, 0, (x1 - x0) / 6, 0, (x1 - x0) / 6, (z1 - z0) / 6, 0, (z1 - z0) / 6); B.idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
}
function bufToGeo(B) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(B.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(B.n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(B.uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(B.col, 3)); g.setIndex(B.idx); return g; }
/* 상자 하나(4면 + 지붕)를 버퍼에 추가. 면마다 밝기를 달리해 플랫하지 않게 */
function pushBox(B, x0, z0, x1, z1, h, tile, bandTop) {
  const faces = [[x0, z0, x1, z0, 0, -1, .78], [x1, z0, x1, z1, 1, 0, 1], [x1, z1, x0, z1, 0, 1, .66], [x0, z1, x0, z0, -1, 0, .88]];
  for (const [ax, az, bx, bz, nx, nz, sh] of faces) { const len = Math.hypot(bx - ax, bz - az), u0 = (ax * .37 + az * .61);
    pushQuad(B, ax, az, bx, bz, nx, nz, 0, h, u0 / tile, (u0 + len) / tile, 0, h / tile, sh); }
}
const SHOP_SPOTS = [{ x: 0, z: -121, face: 'S', name: '북쪽' }, { x: 121, z: 40, face: 'W', name: '동쪽' }, { x: -52, z: 121, face: 'N', name: '남쪽' }];
/* ---- 건물 입체 요소 (인스턴스) ---- */
const INST = { ledge: [], fin: [], balc: [], rail: [], sign: [], roofBox: [], tank: [], ac: [], awn: [], pillar: [], trunk: [], crown: [], crown2: [], hedge: [], win: [], frame: [], parapet: [], corner: [], pipe: [], lobby: [], dish: [], band: [] };
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
function addInst(key, x, y, z, sx, sy, sz, ry = 0, color = null) { _e.set(0, ry, 0); _q.setFromEuler(_e); INST[key].push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q, new THREE.Vector3(sx, sy, sz)), c: color }); }
const AWN_COLS = [0xd84a3a, 0x2f7fd6, 0xf0a030, 0x2f9e6a, 0x8a4fd1], SIGN_COLS = [0x3ef2ff, 0xff4fd8, 0xffd23a, 0x7cff6a, 0xff7a3a, 0xffffff];
function dressBuilding(o, r) {
  const w = o.x1 - o.x0, d = o.z1 - o.z0, cx = (o.x0 + o.x1) / 2, cz = (o.z0 + o.z1) / 2, h = o.h, BAND = 8, hasBand = h > BAND + 2, office = o.kind === 'a';
  const yb = hasBand ? BAND : 0;
  if (hasBand) { // 1층 상가: 캐노피(차양) + 기둥 + 상가 띠 윗선 코니스
    addInst('awn', cx, 3.7, cz, w + 2.4, .16, d + 2.4, 0, AWN_COLS[(r() * AWN_COLS.length) | 0]);
    for (const [px, pz] of [[o.x0 - .9, o.z0 - .9], [o.x1 + .9, o.z0 - .9], [o.x0 - .9, o.z1 + .9], [o.x1 + .9, o.z1 + .9]]) addInst('pillar', px, 1.85, pz, .28, 3.7, .28);
    addInst('ledge', cx, BAND, cz, w + 1.1, .34, d + 1.1);
  }
  for (let y = yb + 3; y < h - 1.2; y += office ? 6 : 3) addInst('ledge', cx, y, cz, w + (office ? .36 : .8), office ? .14 : .26, d + (office ? .36 : .8));
  if (office) { const fh = h - yb - .2, fy = yb + fh / 2 + .1;
    for (let x = o.x0 + 1.5; x < o.x1 - .4; x += 3) { addInst('fin', x, fy, o.z0 - .17, .28, fh, .34); addInst('fin', x, fy, o.z1 + .17, .28, fh, .34); }
    for (let z = o.z0 + 1.5; z < o.z1 - .4; z += 3) { addInst('fin', o.x0 - .17, fy, z, .34, fh, .28); addInst('fin', o.x1 + .17, fy, z, .34, fh, .28); }
  } else { for (let y = yb + 3; y < h - 1.5; y += 3) {
      for (let x = o.x0 + 1.5; x < o.x1 - 1.2; x += 3) { for (const [zf, dir] of [[o.z0, -1], [o.z1, 1]]) { addInst('balc', x, y + .06, zf + dir * .55, 2.3, .12, 1.1); addInst('rail', x, y + .58, zf + dir * 1.06, 2.3, .92, .06); } }
      for (let z = o.z0 + 1.5; z < o.z1 - 1.2; z += 3) { for (const [xf, dir] of [[o.x0, -1], [o.x1, 1]]) { addInst('balc', xf + dir * .55, y + .06, z, 1.1, .12, 2.3); addInst('rail', xf + dir * 1.06, y + .58, z, .06, .92, 2.3); } } } }
  if (hasBand) for (const [face, n] of [['z0', 1 + (r() * 2 | 0)], ['z1', (r() * 2 | 0)], ['x0', (r() * 2 | 0)], ['x1', 1 + (r() * 2 | 0)]]) for (let i = 0; i < n; i++) {
    const col = SIGN_COLS[(r() * SIGN_COLS.length) | 0], sh = 2.2 + r() * 1.2, sy = 5.6 + r() * 1.2;
    if (face[0] === 'z') { const x = o.x0 + 2 + r() * Math.max(1, w - 4), z = face === 'z0' ? o.z0 - .5 : o.z1 + .5; addInst('sign', x, sy, z, .2, sh, .9, 0, col); }
    else { const z = o.z0 + 2 + r() * Math.max(1, d - 4), x = face === 'x0' ? o.x0 - .5 : o.x1 + .5; addInst('sign', x, sy, z, .9, sh, .2, 0, col); } }
  addInst('roofBox', o.x0 + 2.4, h + 1.2, o.z0 + 2.4, 2.8, 2.4, 2.8);
  if (w > 10 && d > 10) addInst('tank', o.x1 - 2.4, h + .95, o.z1 - 2.4, 1.1, 1.9, 1.1);
  for (let k = 0; k < 3; k++) addInst('ac', o.x0 + 2 + r() * (w - 4), h + .3, o.z0 + 2 + r() * (d - 4), .9, .55, .9, r() * .6);
}
/* 벽돌 벽 텍스처 (4m × 4m 타일) */
function brickTexture() { return canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#7a3a2c'; g.fillRect(0, 0, w, h); const bh = 16, bw = 48; for (let y = 0; y < h; y += bh) { const off = ((y / bh) % 2) * bw / 2; for (let x = -bw; x < w + bw; x += bw) { const k = .85 + Math.random() * .3; g.fillStyle = `rgb(${Math.round(138 * k)},${Math.round(66 * k)},${Math.round(50 * k)})`; g.fillRect(x + off + 1, y + 1, bw - 2, bh - 2); } } g.fillStyle = 'rgba(255,230,200,.12)'; for (let y = 0; y < h; y += bh) g.fillRect(0, y, w, 1); }); }
/* 주거(빌라) 건물: 벽돌 몸체 + 진짜 3D 창문·발코니·난간·실외기·층 띠·모서리 기둥·로비·옥상 난간/물탱크/배관 */
function buildResidential(o, r, B) {
  const w = o.x1 - o.x0, d = o.z1 - o.z0, cx = (o.x0 + o.x1) / 2, cz = (o.z0 + o.z1) / 2, h = o.h, FL = 3;
  const faces = [[o.x0, o.z0, o.x1, o.z0, 0, -1, .78], [o.x1, o.z0, o.x1, o.z1, 1, 0, 1], [o.x1, o.z1, o.x0, o.z1, 0, 1, .66], [o.x0, o.z1, o.x0, o.z0, -1, 0, .88]];
  for (const [ax, az, bx, bz, nx, nz, sh] of faces) { const len = Math.hypot(bx - ax, bz - az), u0 = ax * .37 + az * .61; pushQuad(B, ax, az, bx, bz, nx, nz, -1, h, u0 / 4, (u0 + len) / 4, -1 / 4, h / 4, sh); }
  const front = r() < .5 ? 0 : 2;                      // 발코니가 있는 정면/후면 쌍
  // 층 띠(베이지 콘크리트) + 모서리 기둥 + 기단
  for (let y = FL; y < h - 1; y += FL) addInst('ledge', cx, y, cz, w + .5, .32, d + .5);
  addInst('band', cx, .5, cz, w + .6, 1.0, d + .6);
  for (const [px, pz] of [[o.x0, o.z0], [o.x1, o.z0], [o.x0, o.z1], [o.x1, o.z1]]) addInst('corner', px, h / 2, pz, .7, h, .7);
  // 창문/발코니: 면마다 3m 간격 베이(bay)
  faces.forEach(([ax, az, bx, bz, nx, nz], fi) => {
    const len = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / len, uz = (bz - az) / len, horiz = nz !== 0; const hasBalc = fi === front || fi === (front + 2) % 4;
    for (let t = 1.5; t < len - 1.2; t += FL) for (let y = FL; y < h - 1.2; y += FL) {
      const px = ax + ux * t, pz = az + uz * t;
      const lit = r() < .55, col = lit ? (r() < .5 ? 0xffd69a : 0xfff1cf) : 0x1a2436;
      if (hasBalc) { // 발코니: 유리문(창) + 슬래브 + 난간 + 실외기
        addInst('frame', px + nx * .03, y + 1.25, pz + nz * .03, horiz ? 2.3 : .12, 2.2, horiz ? .12 : 2.3); addInst('win', px + nx * .07, y + 1.25, pz + nz * .07, horiz ? 2.0 : .1, 1.95, horiz ? .1 : 2.0, 0, col);
        addInst('balc', px + nx * .6, y + .06, pz + nz * .6, horiz ? 2.5 : 1.2, .14, horiz ? 1.2 : 2.5); addInst('rail', px + nx * 1.14, y + .6, pz + nz * 1.14, horiz ? 2.5 : .06, .95, horiz ? .06 : 2.5);
        if (r() < .5) addInst('ac', px + nx * .75 + (horiz ? .8 : 0), y + .4, pz + nz * .75 + (horiz ? 0 : .8), horiz ? .7 : .45, .5, horiz ? .45 : .7);
      } else { // 측면: 작은 창
        addInst('frame', px + nx * .03, y + 1.5, pz + nz * .03, horiz ? 1.4 : .12, 1.3, horiz ? .12 : 1.4); addInst('win', px + nx * .07, y + 1.5, pz + nz * .07, horiz ? 1.15 : .1, 1.05, horiz ? .1 : 1.15, 0, col);
        if (r() < .3) addInst('ac', px + nx * .35 + (horiz ? .9 : 0), y + .5, pz + nz * .35 + (horiz ? 0 : .9), horiz ? .6 : .4, .45, horiz ? .4 : .6);
      }
    }
    // 1층: 정면은 유리 로비 + 차양, 나머지는 작은 창·출입문
    if (fi === front) { addInst('lobby', ax + ux * len / 2 + nx * .06, 1.5, az + uz * len / 2 + nz * .06, horiz ? len - 1.6 : .12, 2.6, horiz ? .12 : len - 1.6); addInst('awn', ax + ux * len / 2 + nx * .9, 3.0, az + uz * len / 2 + nz * .9, horiz ? len - .4 : 1.9, .14, horiz ? 1.9 : len - .4, 0, AWN_COLS[(r() * AWN_COLS.length) | 0]); }
    else if (fi === (front + 2) % 4) { addInst('pipe', ax + ux * 1.0 + nx * .25, h / 2, az + uz * 1.0 + nz * .25, .16, h, .16); addInst('pipe', ax + ux * (len - 1.0) + nx * .25, h / 2, az + uz * (len - 1.0) + nz * .25, .16, h, .16); }
  });
  // 옥상: 난간 벽 4변 + 계단실 + 물탱크 2 + 접시 안테나
  const pw = .3, ph = 1.0; addInst('parapet', cx, h + ph / 2, o.z0 + pw / 2, w, ph, pw); addInst('parapet', cx, h + ph / 2, o.z1 - pw / 2, w, ph, pw); addInst('parapet', o.x0 + pw / 2, h + ph / 2, cz, pw, ph, d); addInst('parapet', o.x1 - pw / 2, h + ph / 2, cz, pw, ph, d);
  addInst('roofBox', o.x0 + 2.2, h + 1.3, o.z0 + 2.2, 3, 2.6, 3); addInst('tank', o.x1 - 2.2, h + 1.1, o.z1 - 2.2, 1.1, 2.2, 1.1); addInst('tank', o.x1 - 4.8, h + 1.0, o.z1 - 2.2, 1.0, 2.0, 1.0); addInst('dish', o.x0 + 2.0, h + 1.2, o.z1 - 2.0, 1.2, .25, 1.2, 0);
  for (let k = 0; k < 2; k++) addInst('ac', o.x0 + 3 + r() * (w - 6), h + .3, o.z0 + 3 + r() * (d - 6), .9, .55, .9, r() * .6);
}
function addTree(x, z, r) { const y = terrainH(x, z), s = .8 + r() * .6; addInst('trunk', x, y + 1.3 * s, z, .34 * s, 2.6 * s, .34 * s); addInst('crown', x, y + 3.4 * s, z, 2.6 * s, 2.4 * s, 2.6 * s, r() * 3); addInst('crown2', x + .4 * s, y + 4.3 * s, z - .3 * s, 1.7 * s, 1.6 * s, 1.7 * s, r() * 3); boxes.push({ x0: x - .45, x1: x + .45, z0: z - .45, z1: z + .45 }); obstacles.push({ x0: x - .6, x1: x + .6, z0: z - .6, z1: z + .6, h: 4, kind: 'tree' }); }
function buildInstances() {
  const unit = new THREE.BoxGeometry(1, 1, 1), cyl = new THREE.CylinderGeometry(1, 1, 1, 14), ico = new THREE.IcosahedronGeometry(.5, 1), trunkG = new THREE.CylinderGeometry(.9, 1.1, 1, 7);
  const spec = {
    ledge: [unit, new THREE.MeshStandardMaterial({ color: 0xb9b2a4, roughness: .85, emissive: 0x3a362f, emissiveIntensity: .5 })],
    fin: [unit, new THREE.MeshStandardMaterial({ color: 0x3b4356, roughness: .55, metalness: .35 })],
    balc: [unit, new THREE.MeshStandardMaterial({ color: 0xb8b0a2, roughness: .9, emissive: 0x3a362f, emissiveIntensity: .5 })],
    rail: [unit, new THREE.MeshStandardMaterial({ color: 0x242b3a, roughness: .5, metalness: .6 })],
    pillar: [unit, new THREE.MeshStandardMaterial({ color: 0x4f586c, roughness: .8 })],
    awn: [unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .7 })],
    sign: [unit, new THREE.MeshBasicMaterial({ color: 0xffffff })],
    roofBox: [unit, new THREE.MeshStandardMaterial({ color: 0x8e8778, roughness: .9, emissive: 0x2e2b26, emissiveIntensity: .5 })],
    tank: [cyl, new THREE.MeshStandardMaterial({ color: 0x9aa3b5, roughness: .6, metalness: .3 })],
    ac: [unit, new THREE.MeshStandardMaterial({ color: 0xb8bfcc, roughness: .7, metalness: .2 })],
    trunk: [trunkG, new THREE.MeshStandardMaterial({ color: 0x4b3a2a, roughness: .95 })],
    crown: [ico, new THREE.MeshStandardMaterial({ color: 0x2f7a46, roughness: .95, flatShading: true })],
    crown2: [ico, new THREE.MeshStandardMaterial({ color: 0x3f9a58, roughness: .95, flatShading: true })],
    hedge: [unit, new THREE.MeshStandardMaterial({ color: 0x2e6b3c, roughness: 1 })],
    win: [unit, new THREE.MeshBasicMaterial({ color: 0xffffff })],
    frame: [unit, new THREE.MeshStandardMaterial({ color: 0xd9d4c8, roughness: .6, emissive: 0x3c3a36, emissiveIntensity: .5 })],
    parapet: [unit, new THREE.MeshStandardMaterial({ color: 0xcfc6b4, roughness: .9, emissive: 0x40392f, emissiveIntensity: .5 })],
    corner: [unit, new THREE.MeshStandardMaterial({ color: 0xd8cfbc, roughness: .9, emissive: 0x443c31, emissiveIntensity: .5 })],
    pipe: [cyl, new THREE.MeshStandardMaterial({ color: 0x8c8c8c, roughness: .5, metalness: .5 })],
    lobby: [unit, new THREE.MeshBasicMaterial({ color: 0x9fe8ff })],
    dish: [cyl, new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: .5 })],
    band: [unit, new THREE.MeshStandardMaterial({ color: 0x8a857c, roughness: .95, emissive: 0x2a2825, emissiveIntensity: .5 })],
  };
  const col = new THREE.Color();
  for (const key in INST) { const list = INST[key]; if (!list.length) continue; const [geo, mat] = spec[key]; const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((it, i) => { im.setMatrixAt(i, it.m); if (it.c != null) im.setColorAt(i, col.setHex(it.c)); });
    im.castShadow = key !== 'sign' && key !== 'win' && key !== 'lobby'; im.receiveShadow = true; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; scene.add(im); }
  const glowMat = new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, opacity: .35, depthWrite: false, blending: THREE.AdditiveBlending });
  for (const it of INST.sign) { const sp = new THREE.Sprite(glowMat.clone()); sp.material.color.setHex(it.c); const pos = new THREE.Vector3().setFromMatrixPosition(it.m); sp.position.copy(pos); sp.scale.set(5, 5, 1); scene.add(sp); }
}
const overlaps = (a, b, gap) => !(a.x1 + gap < b.x0 || a.x0 - gap > b.x1 || a.z1 + gap < b.z0 || a.z0 - gap > b.z1);
/* 지형을 따라 변위된 평면 메시 (x0..x1, z0..z1), lift: 바닥 위로 띄우는 높이 */
function terrainPatch(x0, z0, x1, z1, seg, lift, mat, uvScale) {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0, Math.max(1, Math.round((x1 - x0) / seg)), Math.max(1, Math.round((z1 - z0) / seg))); g.rotateX(-Math.PI / 2);
  const pos = g.getAttribute('position'), uv = g.getAttribute('uv'); const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  for (let i = 0; i < pos.count; i++) { const x = pos.getX(i) + cx, z = pos.getZ(i) + cz; pos.setY(i, terrainH(x, z) + lift); if (uvScale) uv.setXY(i, x / uvScale, z / uvScale); }
  g.computeVertexNormals(); const m = new THREE.Mesh(g, mat); m.position.set(cx, 0, cz); m.receiveShadow = true; return m;
}
/* 도로 리본: 중심선 점열을 따라 폭 W의 띠, 지형 위 lift */
function roadRibbon(pts, W, lift, mat, closed) {
  const n = pts.length, P = [], UV = [], IDX = []; let vlen = 0;
  for (let i = 0; i < n + (closed ? 1 : 0); i++) { const p = pts[i % n], prev = pts[(i - 1 + n) % n], next = pts[(i + 1) % n];
    let tx = next[0] - prev[0], tz = next[1] - prev[1]; if (!closed) { if (i === 0) { tx = next[0] - p[0]; tz = next[1] - p[1]; } if (i === n - 1) { tx = p[0] - prev[0]; tz = p[1] - prev[1]; } }
    const tl = Math.hypot(tx, tz) || 1; const nx = -tz / tl, nz = tx / tl; if (i > 0) { const q = pts[(i - 1) % n]; vlen += Math.hypot(p[0] - q[0], p[1] - q[1]); }
    for (const sgn of [-1, 1]) { const x = p[0] + nx * sgn * W / 2, z = p[1] + nz * sgn * W / 2; P.push(x, terrainH(x, z) + lift, z); UV.push(sgn < 0 ? 0 : 1, vlen / 12); }
    if (i > 0) { const b = (i - 1) * 2; IDX.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2)); g.setIndex(IDX); g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat); m.receiveShadow = true; return m;
}
/* 2차선 도로 텍스처: 아스팔트 + 노란 중앙 점선 + 흰 가장자리 */
function roadTexture() { return canvasTex(256, 512, (g, w, h) => { g.fillStyle = '#2a2e38'; g.fillRect(0, 0, w, h); for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${150 + Math.random() * 60},${155 + Math.random() * 60},${175 + Math.random() * 60},${.05 + Math.random() * .12})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
  g.fillStyle = '#e8ecf2'; g.fillRect(8, 0, 6, h); g.fillRect(w - 14, 0, 6, h); g.fillStyle = '#f2c230'; g.fillRect(w / 2 - 4, 0, 8, h * .5); }); }
function buildCity() {
  const r = makeRng(20261204);
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const loadTex = (file, onLoad) => new THREE.TextureLoader().load(file, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; onLoad(t); });
  // ----- 바닥: 지형을 따라가는 아스팔트 (필드) + 바깥 평지 -----
  const groundMat = new THREE.MeshStandardMaterial({ color: 0x9aa0b4, roughness: .92, metalness: .04 });
  const skirt = new THREE.Mesh(new THREE.PlaneGeometry(ARENA + 700, ARENA + 700), groundMat); skirt.rotation.x = -Math.PI / 2; skirt.position.y = -.05; scene.add(skirt);
  const base = terrainPatch(-HALF, -HALF, HALF, HALF, 2.5, 0, groundMat, 18); scene.add(base);
  loadTex('assets/ground.jpg', (t) => { groundMat.map = t; groundMat.emissiveMap = t; groundMat.emissive.setHex(0x6f7fa6); groundMat.emissiveIntensity = .5; groundMat.color.setHex(0xffffff); groundMat.needsUpdate = true; t.repeat.set(1, 1); });
  // ----- 잔디 구역 (지형 위 3cm) -----
  const grassMat = new THREE.MeshStandardMaterial({ color: 0x3f8a4e, roughness: 1 });
  loadTex('assets/grass.jpg', (t) => { grassMat.map = t; grassMat.emissiveMap = t; grassMat.emissive.setHex(0x3a5a3a); grassMat.emissiveIntensity = .35; grassMat.color.setHex(0xffffff); grassMat.needsUpdate = true; });
  for (const gz of GRASS) scene.add(terrainPatch(gz.x0, gz.z0, gz.x1, gz.z1, 2.5, .04, grassMat, 9));
  // ----- 도로: 링(2차선) + 남북 직선 -----
  const roadMat = new THREE.MeshStandardMaterial({ map: roadTexture(), roughness: .9, emissive: 0x505a70, emissiveIntensity: .4, side: THREE.DoubleSide }); roadMat.emissiveMap = roadMat.map;
  scene.add(roadRibbon(ringPts, RING.W, .1, roadMat, true));
  const nsPts = []; for (let z = -RING.R; z <= RING.R; z += 4) nsPts.push([NS_ROAD.x, z]); scene.add(roadRibbon(nsPts, NS_ROAD.W, .11, roadMat, false));
  // 출발 원
  const paintMat = new THREE.MeshBasicMaterial({ color: 0xdfe6ee, transparent: true, opacity: .35, depthWrite: false });
  const ringG = new THREE.Mesh(new THREE.RingGeometry(5.4, 6, 48), paintMat); ringG.rotation.x = -Math.PI / 2; ringG.position.set(0, .1, 20); scene.add(ringG);

  // ----- 경계: 보이지 않는 충돌 + 방호벽 -----
  const m4 = new THREE.Matrix4();
  const E = HALF; boxes.push({ x0: -E - 30, x1: -E, z0: -E - 30, z1: E + 30 }, { x0: E, x1: E + 30, z0: -E - 30, z1: E + 30 }, { x0: -E - 30, x1: E + 30, z0: -E - 30, z1: -E }, { x0: -E - 30, x1: E + 30, z0: E, z1: E + 30 });
  const WB = mkWallBuf(); const WH = 2.2;
  pushQuad(WB, -E, -E, E, -E, 0, 1, 0, WH, 0, ARENA / 6, 0, 1, 1); pushQuad(WB, E, -E, E, E, -1, 0, 0, WH, 0, ARENA / 6, 0, 1, .85); pushQuad(WB, E, E, -E, E, 0, -1, 0, WH, 0, ARENA / 6, 0, 1, .9); pushQuad(WB, -E, E, -E, -E, 1, 0, 0, WH, 0, ARENA / 6, 0, 1, .8);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x8e96a8, roughness: .9, vertexColors: true, side: THREE.DoubleSide });
  loadTex('assets/barrier.jpg', (t) => { wallMat.map = t; wallMat.color.setHex(0xffffff); wallMat.needsUpdate = true; });
  const wallMesh = new THREE.Mesh(bufToGeo(WB), wallMat); wallMesh.castShadow = true; wallMesh.receiveShadow = true; scene.add(wallMesh);
  const topMat = new THREE.MeshStandardMaterial({ color: 0x3a4152, roughness: .7, metalness: .2 });
  for (const [x, z, w, d] of [[0, -E, ARENA, .4], [0, E, ARENA, .4], [-E, 0, .4, ARENA], [E, 0, .4, ARENA]]) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, .14, d), topMat); m.position.set(x, WH + .07, z); scene.add(m); }
  const lampW = new THREE.InstancedMesh(new THREE.BoxGeometry(.5, .3, .5), new THREE.MeshStandardMaterial({ color: 0xff9a3a, emissive: 0xff7a1a, emissiveIntensity: 1.8 }), 48); let li = 0;
  for (let k = -5; k <= 5; k++) { const t = k * 25; for (const [x, z] of [[t, -E], [t, E], [-E, t], [E, t]]) { if (li >= 48) break; m4.compose(new THREE.Vector3(x, WH + .3, z), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)); lampW.setMatrixAt(li++, m4); } }
  lampW.count = li; scene.add(lampW);

  // ----- 장애물 배치: 도심 블록 2곳(북동·남서) + 바깥 남쪽 컨테이너 야드 -----
  const placed = [];
  const reserved = [{ x0: -14, x1: 14, z0: -40, z1: 40 }];                 // 출발 구역 + 남북 도로
  for (const sp of SHOP_SPOTS) reserved.push({ x0: sp.x - 24, x1: sp.x + 24, z0: sp.z - 24, z1: sp.z + 24 });
  const flat = (o) => [[o.x0, o.z0], [o.x1, o.z0], [o.x0, o.z1], [o.x1, o.z1], [(o.x0 + o.x1) / 2, (o.z0 + o.z1) / 2]].every(([x, z]) => terrainH(x, z) < .25);
  const clearOfRoad = (o, m) => { for (let x = o.x0 - m; x <= o.x1 + m; x += 3) for (let z = o.z0 - m; z <= o.z1 + m; z += 3) if (onRoad(x, z)) return false; return true; };
  const tryPlaceIn = (zone, w, d, h, kind, tries = 60) => {
    for (let t = 0; t < tries; t++) { const cx = zone.x0 + w / 2 + r() * (zone.x1 - zone.x0 - w), cz = zone.z0 + d / 2 + r() * (zone.z1 - zone.z0 - d);
      const o = { x0: cx - w / 2, x1: cx + w / 2, z0: cz - d / 2, z1: cz + d / 2, h, kind };
      if (reserved.some((q) => overlaps(o, q, 3)) || placed.some((q) => overlaps(o, q, 9)) || !flat(o) || !clearOfRoad(o, 4)) continue;
      placed.push(o); obstacles.push(o); boxes.push({ x0: o.x0, x1: o.x1, z0: o.z0, z1: o.z1 }); return o; }
    return null;
  };
  const NE = { x0: 10, x1: 84, z0: -84, z1: -10 }, SW = { x0: -84, x1: -10, z0: 10, z1: 84 }, SOUTH = { x0: -HALF + 8, x1: HALF - 8, z0: 100, z1: HALF - 8 }, NORTH = { x0: -HALF + 8, x1: HALF - 8, z0: -HALF + 8, z1: -100 };
  // 상가 건물(힉스필드 Meshy 모델): 크기·방향을 바꿔 배치. 모델이 없으면 절차 생성 오피스로 대체
  const BM = models.bldg ? new THREE.Box3().setFromObject(models.bldg).getSize(new THREE.Vector3()) : null;
  const placeC = (zone) => { if (!BM) { const w = 9 + r() * 12, d = 9 + r() * 12; return tryPlaceIn(zone, w, d, 7 + r() * 9, 'a'); }
    const sc = .9 + r() * .35, rot = (r() * 4 | 0); const fw = (rot % 2 ? BM.z : BM.x) * sc, fd = (rot % 2 ? BM.x : BM.z) * sc; const o = tryPlaceIn(zone, fw + .3, fd + .3, BM.y * sc, 'c'); if (o) { o.sc = sc; o.rot = rot * Math.PI / 2; } return o; };
  for (let i = 0; i < 4; i++) placeC(NE);
  for (let i = 0; i < 2; i++) { const w = 11 + r() * 7, d = 11 + r() * 7; tryPlaceIn(NE, w, d, 15 + r() * 7, 'b'); }
  for (let i = 0; i < 1; i++) { const w = 12 + r() * 8, d = 12 + r() * 8; tryPlaceIn(NE, w, d, 18 + r() * 8, 'a'); }
  for (let i = 0; i < 4; i++) placeC(SW);
  for (let i = 0; i < 2; i++) { const w = 11 + r() * 7, d = 11 + r() * 7; tryPlaceIn(SW, w, d, 15 + r() * 7, 'b'); }
  for (let i = 0; i < 1; i++) { const w = 12 + r() * 8, d = 12 + r() * 8; tryPlaceIn(SW, w, d, 18 + r() * 8, 'a'); }
  for (let i = 0; i < 3; i++) placeC(NORTH);
  for (let i = 0; i < 1; i++) { const w = 11 + r() * 7, d = 11 + r() * 7; tryPlaceIn(NORTH, w, d, 12 + r() * 6, 'b'); }
  for (const o of obstacles) if (o.kind === 'c') { const m = cloneTinted('bldg', null); m.scale.multiplyScalar(o.sc); m.rotation.y = o.rot; m.position.set((o.x0 + o.x1) / 2, 0, (o.z0 + o.z1) / 2); const ei = .3 + r() * .2; m.traverse((q) => { if (q.isMesh && q.material) { if (!q.material.emissiveMap && q.material.map) { q.material.emissiveMap = q.material.map; q.material.emissive.setHex(0xffffff); } q.material.emissiveIntensity = ei; q.material.needsUpdate = true; } }); scene.add(m); }
  for (let i = 0; i < 4; i++) { const along = r() < .5; tryPlaceIn(NE, along ? 12 + r() * 10 : 2.4, along ? 2.4 : 12 + r() * 10, 1.4, 'barrier'); }
  for (let i = 0; i < 4; i++) { const along = r() < .5; tryPlaceIn(SW, along ? 12 + r() * 10 : 2.4, along ? 2.4 : 12 + r() * 10, 1.4, 'barrier'); }
  for (let i = 0; i < 10; i++) { const along = r() < .5; tryPlaceIn(SOUTH, along ? 6.1 : 2.5, along ? 2.5 : 6.1, 2.6, 'box'); }
  for (let i = 0; i < 4; i++) { const along = r() < .5; tryPlaceIn(NE, along ? 6.1 : 2.5, along ? 2.5 : 6.1, 2.6, 'box'); }
  for (let i = 0; i < 4; i++) { const along = r() < .5; tryPlaceIn(SW, along ? 6.1 : 2.5, along ? 2.5 : 6.1, 2.6, 'box'); }
  // 건물 지오메트리
  const BAND = 8, TILE = 12; const W = { band: mkWallBuf(), a: mkWallBuf(), b: mkWallBuf() }; const roofB = mkWallBuf(), trimB = mkWallBuf();
  const bar = mkWallBuf(), cont = mkWallBuf(), brick = mkWallBuf();
  for (const o of obstacles) {
    if (o.kind === 'b') { buildResidential(o, r, brick); continue; }
    if (o.kind === 'a') {
      const faces = [[o.x0, o.z0, o.x1, o.z0, 0, -1, .78], [o.x1, o.z0, o.x1, o.z1, 1, 0, 1], [o.x1, o.z1, o.x0, o.z1, 0, 1, .66], [o.x0, o.z1, o.x0, o.z0, -1, 0, .88]];
      const hasBand = o.h > BAND + 2;
      for (const [ax, az, bx, bz, nx, nz, sh] of faces) { const len = Math.hypot(bx - ax, bz - az), u0 = ax * .37 + az * .61;
        if (hasBand) { pushQuad(W.band, ax, az, bx, bz, nx, nz, -1, BAND, u0 / TILE, (u0 + len) / TILE, -1 / 8, 1, sh); pushQuad(W[o.kind], ax, az, bx, bz, nx, nz, BAND, o.h, u0 / TILE, (u0 + len) / TILE, 0, (o.h - BAND) / TILE, sh); }
        else pushQuad(W[o.kind], ax, az, bx, bz, nx, nz, -1, o.h, u0 / TILE, (u0 + len) / TILE, -1 / TILE, o.h / TILE, sh); }
      pushBoxTop(roofB, o.x0, o.z0, o.x1, o.z1, o.h, .9);
      const g = .45; pushBox(trimB, o.x0 - g, o.z0 - g, o.x1 + g, o.z1 + g, .5, 6, 0);
      const tb = trimB; const n0 = tb.pos.length; for (let k = n0 - 48; k < n0; k += 3) tb.pos[k + 1] += o.h - .5;
      pushBoxTop(trimB, o.x0 - g, o.z0 - g, o.x1 + g, o.z1 + g, o.h + .001, .8);
      dressBuilding(o, r);
      const pw = .3, ph = .9, cx = (o.x0 + o.x1) / 2, cz = (o.z0 + o.z1) / 2, w = o.x1 - o.x0, d = o.z1 - o.z0;   // 옥상 난간 벽
      addInst('parapet', cx, o.h + ph / 2, o.z0 + pw / 2, w, ph, pw); addInst('parapet', cx, o.h + ph / 2, o.z1 - pw / 2, w, ph, pw); addInst('parapet', o.x0 + pw / 2, o.h + ph / 2, cz, pw, ph, d); addInst('parapet', o.x1 - pw / 2, o.h + ph / 2, cz, pw, ph, d);
    } else if (o.kind === 'barrier') { pushBox(bar, o.x0, o.z0, o.x1, o.z1, o.h, 6); pushBoxTop(bar, o.x0, o.z0, o.x1, o.z1, o.h, 1); }
    else if (o.kind === 'box') { pushBox(cont, o.x0, o.z0, o.x1, o.z1, o.h, 6.1); pushBoxTop(cont, o.x0, o.z0, o.x1, o.z1, o.h, .9); }
  }
  const winLit = windowTexture(true), winBase = windowTexture(false);
  for (const [key, file] of [['band', 'assets/shops.jpg'], ['a', 'assets/facade_a.jpg'], ['b', 'assets/facade_b.jpg']]) {
    const buf = W[key]; if (!buf.pos.length) continue;
    const mat = new THREE.MeshStandardMaterial({ map: winBase, emissiveMap: winLit, emissive: 0xffffff, emissiveIntensity: .7, roughness: .85, color: 0x4a5469, vertexColors: true });
    loadTex(file, (t) => { mat.map = t; mat.emissiveMap = t; mat.emissiveIntensity = key === 'band' ? .75 : .45; mat.color.setHex(0xc9cedb); mat.needsUpdate = true; });
    const walls = new THREE.Mesh(bufToGeo(buf), mat); walls.castShadow = true; walls.receiveShadow = true; scene.add(walls);
  }
  for (const o of obstacles) if (o.kind === 'b') pushBoxTop(roofB, o.x0, o.z0, o.x1, o.z1, o.h, .9);
  const roofMesh = new THREE.Mesh(bufToGeo(roofB), new THREE.MeshStandardMaterial({ color: 0x2a3142, roughness: 1, vertexColors: true })); roofMesh.receiveShadow = true; scene.add(roofMesh);
  if (brick.pos.length) { const brickMesh = new THREE.Mesh(bufToGeo(brick), new THREE.MeshStandardMaterial({ map: brickTexture(), roughness: .95, vertexColors: true, emissive: 0x6a3a2c, emissiveIntensity: .45 })); brickMesh.castShadow = true; brickMesh.receiveShadow = true; scene.add(brickMesh); }
  const trimMesh = new THREE.Mesh(bufToGeo(trimB), new THREE.MeshStandardMaterial({ color: 0x59627a, roughness: .8, vertexColors: true })); trimMesh.castShadow = true; scene.add(trimMesh);
  const barMat = new THREE.MeshStandardMaterial({ color: 0xb8bfcc, roughness: .9, vertexColors: true });
  loadTex('assets/barrier.jpg', (t) => { barMat.map = t; barMat.color.setHex(0xffffff); barMat.needsUpdate = true; });
  const barMesh = new THREE.Mesh(bufToGeo(bar), barMat); barMesh.castShadow = true; barMesh.receiveShadow = true; scene.add(barMesh);
  const contMesh = new THREE.Mesh(bufToGeo(cont), new THREE.MeshStandardMaterial({ color: 0x3f77c9, roughness: .55, metalness: .35, vertexColors: true })); contMesh.castShadow = true; contMesh.receiveShadow = true; scene.add(contMesh);
  { const col = contMesh.geometry.getAttribute('color'); const tints = [[1, .55, .3], [.35, .6, 1], [1, .85, .35], [.6, .95, .6]]; for (let i = 0; i < col.count; i++) { const k = Math.floor(i / 20); const tn = tints[k % tints.length]; col.setXYZ(i, col.getX(i) * tn[0], col.getY(i) * tn[1], col.getZ(i) * tn[2]); } col.needsUpdate = true; }

  // ----- 나무 (공원·언덕·바깥 잔디) + 공원 산울타리 -----
  const treeZones = [GRASS[0], GRASS[1], GRASS[2], GRASS[3]];
  let trees = 0; for (let k = 0; k < 900 && trees < 95; k++) { const gz = treeZones[k % 4]; const x = gz.x0 + 3 + r() * (gz.x1 - gz.x0 - 6), z = gz.z0 + 3 + r() * (gz.z1 - gz.z0 - 6);
    if (onRoad(x, z) || terrainH(x, z) > 2.2) continue; if (reserved.some((q) => x > q.x0 - 2 && x < q.x1 + 2 && z > q.z0 - 2 && z < q.z1 + 2)) continue;
    if (obstacles.some((o) => x > o.x0 - 5 && x < o.x1 + 5 && z > o.z0 - 5 && z < o.z1 + 5)) continue; addTree(x, z, r); trees++; }
  for (const [x0, z0, x1, z1] of [[-80, -14, -14, -14], [-14, -80, -14, -14]]) { // 공원 두 변에 낮은 산울타리 (군데군데 틈)
    const len = Math.max(x1 - x0, z1 - z0); for (let t = 0; t < len; t += 8) { if ((t / 8) % 3 === 2) continue; const x = x0 + (x1 - x0) * t / len, z = z0 + (z1 - z0) * t / len; const horiz = x1 !== x0; addInst('hedge', x + (horiz ? 3 : 0), terrainH(x, z) + .5, z + (horiz ? 0 : 3), horiz ? 6 : 1, 1, horiz ? 1 : 6); const o = horiz ? { x0: x, x1: x + 6, z0: z - .5, z1: z + .5 } : { x0: x - .5, x1: x + .5, z0: z, z1: z + 6 }; boxes.push(o); obstacles.push({ ...o, h: 1, kind: 'hedge' }); } }
  buildInstances();

  // ----- 가로등: 링 도로 바깥쪽 따라 + 도심 -----
  const poleGeo = new THREE.CylinderGeometry(.09, .13, 7, 8), armGeo = new THREE.BoxGeometry(2.2, .12, .12), lampGeo = new THREE.BoxGeometry(.8, .16, .4);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x4a5566, roughness: .6, metalness: .4 }), lampMat = new THREE.MeshStandardMaterial({ color: 0xfff1c0, emissive: 0xffe0a0, emissiveIntensity: 2.4 });
  const lampPos = []; for (let i = 0; i < ringPts.length; i += 5) { const p = ringPts[i], q = ringPts[(i + 1) % ringPts.length]; const tx = q[0] - p[0], tz = q[1] - p[1], tl = Math.hypot(tx, tz) || 1; const nx = -tz / tl, nz = tx / tl; // 바깥쪽(링 중심 반대)
    const out = (p[0] * nx + p[1] * nz) > 0 ? 1 : -1; lampPos.push([p[0] + nx * out * (RING.W / 2 + 1.2), p[1] + nz * out * (RING.W / 2 + 1.2), Math.atan2(nx * out, nz * out)]); }
  for (let z = -80; z <= 80; z += 32) lampPos.push([NS_ROAD.x + NS_ROAD.W / 2 + 1.2, z, Math.PI / 2]);
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampPos.length), arms = new THREE.InstancedMesh(armGeo, poleMat, lampPos.length), lamps = new THREE.InstancedMesh(lampGeo, lampMat, lampPos.length);
  const glowMat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffd9a0, transparent: true, opacity: .5, depthWrite: false }); const one = new THREE.Vector3(1, 1, 1), qy = new THREE.Quaternion();
  lampPos.forEach(([x, z, ang], i) => { const y = terrainH(x, z); qy.setFromEuler(new THREE.Euler(0, ang, 0)); const ax = Math.sin(ang), az = Math.cos(ang); // 팔은 도로 쪽(-법선)으로
    m4.compose(new THREE.Vector3(x, y + 3.5, z), qy, one); poles.setMatrixAt(i, m4); m4.compose(new THREE.Vector3(x - ax * 1.0, y + 6.9, z - az * 1.0), qy, one); arms.setMatrixAt(i, m4); m4.compose(new THREE.Vector3(x - ax * 2.0, y + 6.82, z - az * 2.0), qy, one); lamps.setMatrixAt(i, m4);
    const gl = new THREE.Sprite(glowMat); gl.scale.set(6, 6, 1); gl.position.set(x - ax * 2, y + 6.6, z - az * 2); scene.add(gl); boxes.push({ x0: x - .35, x1: x + .35, z0: z - .35, z1: z + .35 }); });
  scene.add(poles, arms, lamps);

  // ----- 차기스 PRO 매장 3곳 (링 도로 바깥, 도로를 향함) -----
  for (const sp of SHOP_SPOTS) buildShop(sp);
  buildMinimapBase();
}
function buildShop(sp) {
  const half = VEH.shop.w / 2, grp = new THREE.Group(); const cx = sp.x, cz = sp.z; let rotY, nx = 0, nz = 0;
  if (sp.face === 'E') { rotY = Math.PI / 2; nx = 1; } else if (sp.face === 'W') { rotY = -Math.PI / 2; nx = -1; } else if (sp.face === 'N') { rotY = Math.PI; nz = -1; } else { rotY = 0; nz = 1; }
  const b = cloneTinted('shop', null); b.rotation.y = rotY; b.position.set(cx, 0, cz); grp.add(b);
  boxes.push({ x0: cx - half, x1: cx + half, z0: cz - half, z1: cz + half }); obstacles.push({ x0: cx - half, x1: cx + half, z0: cz - half, z1: cz + half, h: 9, kind: 'shop' });
  // 정비 구역(파란 패드): 매장 정면 앞 광장
  const padCX = cx + nx * (half + 9), padCZ = cz + nz * (half + 9), padW = nx ? 12 : 18, padD = nx ? 18 : 12;
  const padTex = textTexture([{ text: '정비 구역', size: 150, y: 150, color: '#ffffff' }, { text: '차기스 PRO · 덴트 복원 + 주유', size: 72, y: 290, color: '#b8e9ff' }], { w: 1024, h: 420, bg: 'rgba(20,117,203,.78)', border: '#5cb7f9' });
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(padW, padD), new THREE.MeshBasicMaterial({ map: padTex, transparent: true, depthWrite: false })); pad.rotation.x = -Math.PI / 2; pad.rotation.z = nx ? -Math.PI / 2 * nx : (nz > 0 ? Math.PI : 0); pad.position.set(padCX, .04, padCZ); grp.add(pad);
  const ring = new THREE.Mesh(new THREE.RingGeometry(8.2, 9, 48), new THREE.MeshBasicMaterial({ color: 0x5cb7f9, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false })); ring.rotation.x = -Math.PI / 2; ring.position.set(padCX, .05, padCZ); grp.add(ring);
  const light = new THREE.PointLight(0xbfe6ff, 160, 40, 2); light.position.set(cx + nx * (half + 1), 6, cz + nz * (half + 1)); grp.add(light);
  const beacon = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x5cb7f9, transparent: true, opacity: .9, depthWrite: false })); beacon.scale.set(5, 5, 1); beacon.position.set(padCX, 7, padCZ); grp.add(beacon);
  const labOpen = textTexture([{ text: '🔧 차기스 PRO', size: 120, y: 110, color: '#ffffff' }, { text: 'OPEN · 복원+주유', size: 104, y: 262, color: '#ffd34a' }], { w: 1024, h: 380, bg: 'rgba(10,27,56,.85)', border: '#18a8f1' });
  const labCool = textTexture([{ text: '🔧 차기스 PRO', size: 120, y: 110, color: '#c9d2e0' }, { text: 'CLOSED · 다른 매장으로', size: 96, y: 262, color: '#8fa3bd' }], { w: 1024, h: 380, bg: 'rgba(30,34,46,.85)', border: '#55606f' });
  const lab = new THREE.Sprite(new THREE.SpriteMaterial({ map: labOpen, transparent: true, depthWrite: false })); lab.scale.set(10, 3.7, 1); lab.position.set(padCX, 10.5, padCZ); grp.add(lab);
  scene.add(grp);
  shops.push({ x: padCX, z: padCZ, w: padW, d: padD, open: false, name: sp.name, ring, beacon, lab, labOpen, labCool, pad, grp, bx: cx, bz: cz });
}

/* ============================================================
   모델 로드
   ============================================================ */
function loadModels(onProgress) {
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  const names = Object.keys(VEH); let done = 0;
  return Promise.all(names.map((n) => new Promise((res) => loader.load(VEH[n].file, (g) => { models[n] = normalize(g.scene, VEH[n]); done++; onProgress(done / names.length); res(); }, undefined, (e) => { if (VEH[n].optional) { models[n] = null; done++; onProgress(done / names.length); res(); } else { res(e); } }))));
}
/* 앞 방향을 -Z로, 바닥 y=0, 길이를 len(m)으로 */
function normalize(root, spec) {
  const box = new THREE.Box3().setFromObject(root), size = new THREE.Vector3(), ctr = new THREE.Vector3(); box.getSize(size); box.getCenter(ctr);
  const wrap = new THREE.Group(), inner = new THREE.Group(); wrap.add(inner); inner.add(root);
  root.position.set(-ctr.x, -box.min.y, -ctr.z);
  const fwd = spec.forward || 'x-'; let along = size.x;
  if (fwd === 'x-') inner.rotation.y = -Math.PI / 2; else if (!spec.scaleAxisX) along = size.z;   // 'z+'(매장): 회전 없음, scaleAxisX: 가로폭 기준
  wrap.scale.setScalar(spec.len / along);
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; if (o.material) o.material.side = THREE.FrontSide; } });
  return wrap;
}
function cloneTinted(name, tint) {
  let src = models[name]; if (!src && VEH[name].optional) src = models[VEH[name].optional];
  const m = src.clone(true); m.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); if (tint != null) o.material.color.setHex(tint); } }); return m;
}

/* ============================================================
   차량 (플레이어 · 추격차 · 시민차)
   ============================================================ */
function makeCar(type, tint) {
  const grp = new THREE.Group(), body = cloneTinted(type, tint); grp.add(body);
  const spec = VEH[type]; const blob = new THREE.Mesh(new THREE.CircleGeometry(1, 16), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: .4, depthWrite: false })); blob.rotation.x = -Math.PI / 2; blob.position.y = .02; blob.scale.set(spec.w * .6, spec.len * .52, 1); grp.add(blob);
  if (type === 'chaser') { // 검은 차: 라이트 발광 강화 + 붉은 언더글로우
    body.traverse((o) => { if (o.isMesh && o.material) { if (o.material.emissiveMap) o.material.emissiveIntensity = 2.2; o.material.roughness = Math.min(o.material.roughness ?? .5, .35); } });
    const ug = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0xff2a1a, transparent: true, opacity: .7, depthWrite: false, blending: THREE.AdditiveBlending })); ug.rotation.x = -Math.PI / 2; ug.position.y = .05; ug.scale.set(spec.w * 2.2, spec.len * 1.6, 1); grp.add(ug);
  }
  scene.add(grp); return grp;
}
function addHeadlights(grp, len, w, color, tail) {
  for (const sx of [-w * .32, w * .32]) { const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity: .9, depthWrite: false })); gl.scale.set(1.0, .5, 1); gl.position.set(sx, .62, -len / 2 - .02); grp.add(gl); }
  if (tail) for (const sx of [-w * .34, w * .34]) { const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: tail, transparent: true, opacity: .8, depthWrite: false })); gl.scale.set(.7, .35, 1); gl.position.set(sx, .66, len / 2 + .02); grp.add(gl); }
}
function buildHero() {
  hero = makeCar('hero', null); addHeadlights(hero, VEH.hero.len, VEH.hero.w, 0xfff6dc, 0xff3b2a);
  heroLight = new THREE.SpotLight(0xfff2d0, 320, 70, Math.PI / 6.5, .5, 1.5); heroLight.position.set(0, 1.0, -1.5); heroLight.target.position.set(0, .2, -40); hero.add(heroLight, heroLight.target);
}
/* 장애물 밖의 빈 자리인지 */
function freeSpot(x, z, pad = 3) { if (Math.abs(x) > HALF - pad || Math.abs(z) > HALF - pad) return false; for (const b of boxes) if (x > b.x0 - pad && x < b.x1 + pad && z > b.z0 - pad && z < b.z1 + pad) return false; return true; }
function spawnChaser() {
  // 플레이어 뒤쪽 80~150m 빈 자리에서 등장 (뒤가 벽이면 옆/앞)
  const [pfx, pfz] = fwdOf(G.car.a); let best = null, bs = -1e9;
  for (let k = 0; k < 60; k++) { const ang = rng() * TAU, d = 80 + rng() * 70; const x = G.car.x + Math.cos(ang) * d, z = G.car.z + Math.sin(ang) * d; if (!freeSpot(x, z, 4)) continue;
    const behind = -((x - G.car.x) * pfx + (z - G.car.z) * pfz) / d; const sc = behind * 50 + rng() * 20 - Math.abs(d - 110) * .2; if (sc > bs) { bs = sc; best = [x, z]; } }
  if (!best) { for (let k = 0; k < 200 && !best; k++) { const x = (rng() * 2 - 1) * (HALF - 8), z = (rng() * 2 - 1) * (HALF - 8); if (freeSpot(x, z, 4) && Math.hypot(x - G.car.x, z - G.car.z) > 60) best = [x, z]; } }
  if (!best) best = [G.car.x, G.car.z + 90];
  const a = Math.atan2(-(G.car.x - best[0]), -(G.car.z - best[1]));
  const c = { kind: 'chaser', x: best[0], z: best[1], a, v: 6, steer: 0, stuck: 0, rev: 0, hitCool: 0, stun: 0, circle: 0, cside: 1, wobble: rng() * TAU, mesh: makeCar('chaser', models.chaser ? null : 0x111318), len: VEH.chaser.len, w: VEH.chaser.w };
  addHeadlights(c.mesh, c.len, c.w, 0xff5a4a, 0xff2a1a); chasers.push(c); return c;
}
/* 링 도로 i번째 점의 차선 위치 (dir=+1 시계, -1 반시계; 각 방향 우측 차선) */
function lanePoint(i, dir) { const n = ringPts.length; const p = ringPts[((i % n) + n) % n], q = ringPts[(((i + dir) % n) + n) % n]; const tx = q[0] - p[0], tz = q[1] - p[1], tl = Math.hypot(tx, tz) || 1; const rx = tz / tl, rz = -tx / tl; // 진행 방향 기준 오른쪽
  return [p[0] + rx * 2.6, p[1] + rz * 2.6]; }
function spawnCiv() {
  const type = rng() < .25 ? 'truck' : 'traffic', dir = civs.length % 2 ? -1 : 1; let idx = (rng() * ringPts.length) | 0, x, z;
  for (let k = 0; k < 40; k++) { [x, z] = lanePoint(idx, dir); if (Math.hypot(x - G.car.x, z - G.car.z) > 30 && !civs.some((o) => Math.hypot(o.x - x, o.z - z) < 12)) break; idx = (idx + 7) % ringPts.length; }
  const [nx, nz] = lanePoint(idx + dir, dir); const a = Math.atan2(-(nx - x), -(nz - z));
  const c = { kind: 'civ', type, x, z, a, v: 6, steer: 0, stuck: 0, rev: 0, vmax: 9 + rng() * 5, dir, idx, mesh: makeCar(type, type === 'traffic' ? TINTS[(rng() * TINTS.length) | 0] : 0xf4f4f4), len: VEH[type].len, w: VEH[type].w };
  addHeadlights(c.mesh, c.len, c.w, 0xfff0c8, 0xff3b2a); civs.push(c); return c;
}

/* ---------------- 아케이드 차량 물리 ---------------- */
const fwdOf = (a) => [-Math.sin(a), -Math.cos(a)];     // heading a=0 → -Z
function steerRate(v) { const s = Math.abs(v); return s < 8 ? 2.7 : lerp(2.7, 1.6, clamp((s - 8) / 30, 0, 1)); }
function integrate(c, dt, accel, vmax, brake, steer) {
  // 가감속
  if (brake) { if (c.v > .5) c.v = Math.max(0, c.v - 20 * dt); else c.v = Math.max(-8, c.v - 6 * dt); }
  else if (c.v < 0) { c.v = Math.min(0, c.v + 14 * dt); }
  else if (c.v < vmax) { c.v = Math.min(vmax, c.v + accel * dt * Math.max(.15, 1 - c.v / vmax)); }
  else { c.v = Math.max(vmax, c.v - 6 * dt); }
  // 조향 (후진 시 반대)
  const sr = steerRate(c.v) * (brake && Math.abs(c.v) > 6 ? 1.45 : 1);
  c.a -= steer * sr * dt * Math.sign(c.v || 1) * clamp(Math.abs(c.v) / 4, 0, 1);
  const [fx, fz] = fwdOf(c.a); c.x += fx * c.v * dt; c.z += fz * c.v * dt;
  // 경사: 오르막이면 느려지고 내리막이면 빨라짐
  const sl = (terrainH(c.x + fx * 2, c.z + fz * 2) - terrainH(c.x - fx * 2, c.z - fz * 2)) / 4; c.v -= 9.8 * sl * .8 * dt; c.slope = sl;
  c.y = terrainH(c.x, c.z);
}
/* 노면 속도 계수: 잔디는 느림 */
function surfaceMul(c) { return onGrass(c.x, c.z) ? .78 : 1; }
/* 차체 기울기: 진행 방향 경사(피치)와 좌우 경사(롤) */
function poseMesh(mesh, c, extraRoll = 0) {
  const [fx, fz] = fwdOf(c.a); const rx = Math.cos(c.a), rz = -Math.sin(c.a);
  const sl = (terrainH(c.x + fx * 1.6, c.z + fz * 1.6) - terrainH(c.x - fx * 1.6, c.z - fz * 1.6)) / 3.2, lat = (terrainH(c.x + rx * .9, c.z + rz * .9) - terrainH(c.x - rx * .9, c.z - rz * .9)) / 1.8;
  mesh.position.set(c.x, c.y || terrainH(c.x, c.z), c.z); mesh.rotation.set(Math.atan(sl), c.a, Math.atan(lat) + extraRoll, 'YXZ');
}
/* 충돌: 앞/뒤 두 원 vs 건물 AABB */
function collideBoxes(c, len, onHit) {
  const [fx, fz] = fwdOf(c.a), r = 1.0, offs = [len * .3, -len * .3]; let hitN = 0; if (c.wallCool > 0) c.wallCool -= 1 / 60;
  for (const o of offs) { const px = c.x + fx * o, pz = c.z + fz * o;
    for (const b of boxes) { if (px + r < b.x0 || px - r > b.x1 || pz + r < b.z0 || pz - r > b.z1) continue;
      const qx = clamp(px, b.x0, b.x1), qz = clamp(pz, b.z0, b.z1); let dx = px - qx, dz = pz - qz, d = Math.hypot(dx, dz);
      if (d === 0) { // 중심이 박스 안: 가장 가까운 면으로
        const cand = [[px - b.x0, -1, 0], [b.x1 - px, 1, 0], [pz - b.z0, 0, -1], [b.z1 - pz, 0, 1]].sort((p, q) => p[0] - q[0])[0]; dx = cand[1]; dz = cand[2]; d = -cand[0]; }
      else { dx /= d; dz /= d; }
      const pen = r - d; c.x += dx * pen; c.z += dz * pen;
      const vn = (fx * c.v) * dx + (fz * c.v) * dz;   // 속도의 법선 성분
      if (vn < -1.0 && !(c.wallCool > 0)) { const impact = -vn, frac = Math.min(1, impact / Math.max(.1, Math.abs(c.v))); c.v *= 1 - .7 * frac; c.wallCool = .4; if (onHit) onHit(impact, px, pz); hitN++; }
      else if (vn < 0) { hitN++; }
    } }
  return hitN;
}
function collideCars(a, b, onHit) {
  const [afx, afz] = fwdOf(a.a), [bfx, bfz] = fwdOf(b.a); const ra = 1.05, rb = 1.05; let hit = false;
  for (const oa of [a.len * .3, -a.len * .3]) for (const ob of [b.len * .3, -b.len * .3]) {
    const ax = a.x + afx * oa, az = a.z + afz * oa, bx = b.x + bfx * ob, bz = b.z + bfz * ob; let dx = ax - bx, dz = az - bz; const d = Math.hypot(dx, dz);
    if (d < ra + rb && d > 1e-4) { dx /= d; dz /= d; const pen = ra + rb - d; a.x += dx * pen * .5; a.z += dz * pen * .5; b.x -= dx * pen * .5; b.z -= dz * pen * .5;
      const rel = (afx * a.v - bfx * b.v) * dx + (afz * a.v - bfz * b.v) * dz; // 접근 속도 (음수면 서로 접근)
      if (rel < 0 && !hit) { hit = true; const imp = -rel; a.v *= .75; b.v *= .75; if (onHit) onHit(imp, (ax + bx) / 2, (az + bz) / 2, dx, dz); } }
  }
  return hit;
}

/* ---------------- AI: 열린 필드 추적 + 더듬이(feeler) 장애물 회피 ---------------- */
/* 점 (x,z) 주변 반경 rad 안에 장애물/벽이 있으면 true */
function blockedAt(x, z, rad) { if (Math.abs(x) > HALF - rad || Math.abs(z) > HALF - rad) return true; for (const b of boxes) if (x + rad > b.x0 && x - rad < b.x1 && z + rad > b.z0 && z - rad < b.z1) return true; return false; }
/* 목표 방향 + 회피를 합친 조향값(-1~1)과 감속 계수 */
function aiSteer(c, tx, tz) {
  const want = Math.atan2(-(tx - c.x), -(tz - c.z)); let diff = angNorm(want - c.a);
  const sp = Math.max(6, Math.abs(c.v)), look = clamp(sp * .9, 8, 26), rad = 1.6;
  const probe = (da, dist) => { const [fx, fz] = fwdOf(c.a + da); return blockedAt(c.x + fx * dist, c.z + fz * dist, rad); };
  const fr = probe(0, look) || probe(0, look * .55), lf = probe(.5, look * .8), rt = probe(-.5, look * .8), lf2 = probe(1.0, look * .6), rt2 = probe(-1.0, look * .6);
  let slow = 1;
  if (fr) { slow = .55; if (!lf && rt) diff = .9; else if (!rt && lf) diff = -.9; else if (!lf && !rt) diff = (diff >= 0 ? .9 : -.9); else if (!lf2) diff = 1.2; else if (!rt2) diff = -1.2; else { diff = 1.2; slow = .35; } }
  else if (lf && !rt) diff = Math.min(diff, -.35); else if (rt && !lf) diff = Math.max(diff, .35);
  return { steer: clamp(-diff * 2.2, -1, 1), slow, diff };
}
function driveAI(c, dt, isChaser) {
  if (c.rev > 0) { // 끼었을 때 후진
    c.rev -= dt; integrate(c, dt, 10, 0, true, -c.steer || 1); collideBoxes(c, c.len); return; }
  let tx, tz, vmax, accel = 7;
  if (isChaser) {
    if (c.stun > 0) { // 들이받은 직후: 0.4초 급제동 후 잠깐 후진 (플레이어가 빠져나갈 틈)
      c.stun -= dt; if (c.stun > stunTime() * .6) integrate(c, dt, 0, 0, true, 0); else { c.v = Math.max(-7, c.v - 12 * dt); const [fx, fz] = fwdOf(c.a); c.x += fx * c.v * dt; c.z += fz * c.v * dt; }
      collideBoxes(c, c.len); if (c.stun <= 0) { c.circle = (1.2 + rng() * .8) * stunTime(); c.cside = rng() < .5 ? -1 : 1; } return; }
    const d = Math.hypot(G.car.x - c.x, G.car.z - c.z); accel = 13;
    vmax = vmaxPlayer() * chaserFactor() * (d > 120 ? 1.7 : d > 70 ? 1.3 : 1);
    if (G.pit) { // 플레이어 정비 중: 매장에서 60m 밖에서 빙빙 돎
      const ang = Math.atan2(c.z - G.car.z, c.x - G.car.x) + .6; tx = G.car.x + Math.cos(ang) * 70; tz = G.car.z + Math.sin(ang) * 70; vmax *= .7;
    } else if (c.circle > 0) { // 들이받은 뒤 크게 돌아 다시 진입
      c.circle -= dt; const [pfx, pfz] = fwdOf(G.car.a); const sx = -pfz * c.cside, sz = pfx * c.cside; tx = G.car.x + pfx * 20 + sx * 35; tz = G.car.z + pfz * 20 + sz * 35; vmax *= .9;
    } else { // 추적: 플레이어 예측 위치를 향해 돌진 (멀면 살짝 옆으로 벌려 다각도 진입)
      const [pfx, pfz] = fwdOf(G.car.a); const lead = clamp(d / 28, 0, 1.1); c.wobble += dt * .7; const side = d > 40 ? Math.sin(c.wobble) * 10 : 0;
      tx = G.car.x + pfx * G.car.v * lead - pfz * side; tz = G.car.z + pfz * G.car.v * lead + pfx * side;
    }
  } else { // 시민차: 링 도로의 자기 차선을 따라 순환, 앞차가 가까우면 감속
    vmax = c.vmax; let [wx, wz] = lanePoint(c.idx, c.dir); if (Math.hypot(wx - c.x, wz - c.z) < 7) { c.idx += c.dir; [wx, wz] = lanePoint(c.idx, c.dir); }
    const [ax, az] = lanePoint(c.idx + c.dir * 2, c.dir); tx = (wx + ax) / 2; tz = (wz + az) / 2;   // 한 점 앞을 보고 부드럽게
    const [fx, fz] = fwdOf(c.a); for (const o of civs) { if (o === c) continue; const dx = o.x - c.x, dz = o.z - c.z; const ahead = dx * fx + dz * fz; if (ahead > 0 && ahead < 14 && Math.abs(-dx * fz + dz * fx) < 2.5) vmax = Math.min(vmax, Math.max(0, o.v - 1)); }
    if (Math.hypot(G.car.x - c.x, G.car.z - c.z) < 10 && Math.abs(G.car.v) < 4) vmax = Math.min(vmax, 3);   // 플레이어가 길을 막고 있으면 서행
  }
  const st = aiSteer(c, tx, tz);
  const turnSlow = isChaser ? (1 - .3 * clamp(Math.abs(st.diff) / 1.4, 0, 1)) : (1 - .55 * clamp(Math.abs(st.diff) / 1.2, 0, 1));
  integrate(c, dt, accel, vmax * turnSlow * st.slow * (isChaser ? surfaceMul(c) : 1), false, st.steer);
  c.steer = st.steer;
  const hits = collideBoxes(c, c.len);
  if (Math.abs(c.v) < 1.5 && (hits || isChaser)) { c.stuck += dt; if (c.stuck > 1.0) { c.stuck = 0; c.rev = .8 + rng() * .5; } } else c.stuck = Math.max(0, c.stuck - dt);
}

/* ============================================================
   파티클
   ============================================================ */
function spawnParticle(x, y, z, vx, vy, vz, life, color, size) {
  let p = particles.find((q) => !q.alive);
  if (!p) { if (particles.length > 180) return; p = { s: new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false })), alive: false }; scene.add(p.s); particles.push(p); }
  p.alive = true; p.life = p.L = life; p.vx = vx; p.vy = vy; p.vz = vz; p.size = size; p.s.position.set(x, y, z); p.s.material.color.setHex(color); p.s.material.opacity = 1; p.s.scale.set(size, size, 1); p.s.visible = true;
}
function burst(x, y, z, n, color, sp) { for (let i = 0; i < n; i++) { const a = Math.random() * TAU, v = sp * (.3 + Math.random()); spawnParticle(x, y, z, Math.cos(a) * v, 2 + Math.random() * 4, Math.sin(a) * v, .4 + Math.random() * .5, color, .25 + Math.random() * .3); } }
function updateParticles(dt) { for (const p of particles) { if (!p.alive) continue; p.life -= dt; if (p.life <= 0) { p.alive = false; p.s.visible = false; continue; } p.vy -= 6 * dt; p.s.position.x += p.vx * dt; p.s.position.y += p.vy * dt; p.s.position.z += p.vz * dt; const k = p.life / p.L; p.s.material.opacity = k; p.s.scale.setScalar(p.size * (1 + (1 - k) * 1.6)); } }

/* ============================================================
   HUD · 미니맵
   ============================================================ */
function cacheHud() { ['time', 'kmh', 'level', 'chasers', 'dmgBar', 'dmgTxt', 'dmgWrap', 'fuelBar', 'fuelTxt', 'fuelWrap', 'warn', 'shopArrow', 'shopArrowIn', 'shopDist', 'toast', 'near', 'banner', 'bannerSub', 'pit', 'pitTitle', 'pitBar', 'hint'].forEach((k) => hud[k] = document.getElementById('h-' + k)); mini = $('#minimap').getContext('2d'); }
const fmtTime = (s) => { const m = Math.floor(s / 60), r = s - m * 60; return (m ? m + ':' + String(Math.floor(r)).padStart(2, '0') : String(Math.floor(r))) + '.' + Math.floor((r % 1) * 10); };
let toastT = 0;
function toast(msg, color) { hud.toast.textContent = msg; hud.toast.style.color = color || '#fff'; hud.toast.classList.remove('show'); void hud.toast.offsetWidth; hud.toast.classList.add('show'); toastT = 1.6; }
function banner(main, sub) { hud.banner.textContent = main; hud.bannerSub.textContent = sub || ''; const w = hud.banner.parentElement; w.classList.remove('show'); void w.offsetWidth; w.classList.add('show'); }
function buildMinimapBase() {
  const c = document.createElement('canvas'); c.width = c.height = 236; const g = c.getContext('2d'); const s = 236 / L; g.fillStyle = '#121a2c'; g.fillRect(0, 0, 236, 236);
  for (const gz of GRASS) { g.fillStyle = '#1b3a28'; g.fillRect((gz.x0 + HALF) * s, (gz.z0 + HALF) * s, (gz.x1 - gz.x0) * s, (gz.z1 - gz.z0) * s); }
  for (const k of HILLS) { const gr = g.createRadialGradient((k.x + HALF) * s, (k.z + HALF) * s, 0, (k.x + HALF) * s, (k.z + HALF) * s, Math.max(k.rx, k.rz) * s); gr.addColorStop(0, 'rgba(120,170,110,.55)'); gr.addColorStop(1, 'rgba(120,170,110,0)'); g.fillStyle = gr; g.beginPath(); g.ellipse((k.x + HALF) * s, (k.z + HALF) * s, k.rx * s, k.rz * s, 0, 0, TAU); g.fill(); }
  g.strokeStyle = '#3d4a66'; g.lineWidth = RING.W * s; g.lineJoin = 'round'; g.beginPath(); ringPts.forEach(([x, z], i) => { const px = (x + HALF) * s, pz = (z + HALF) * s; i ? g.lineTo(px, pz) : g.moveTo(px, pz); }); g.closePath(); g.stroke();
  g.beginPath(); g.moveTo((NS_ROAD.x + HALF) * s, (-RING.R + HALF) * s); g.lineTo((NS_ROAD.x + HALF) * s, (RING.R + HALF) * s); g.stroke();
  g.strokeStyle = '#ff9a4a'; g.lineWidth = 2; g.strokeRect(1, 1, 234, 234);
  for (const o of obstacles) { const x = (o.x0 + HALF) * s, y = (o.z0 + HALF) * s, w = (o.x1 - o.x0) * s, h = (o.z1 - o.z0) * s; if (o.kind === 'tree' || o.kind === 'hedge') continue; g.fillStyle = o.kind === 'shop' ? '#1f4f85' : o.kind === 'barrier' ? '#6b6f7c' : o.kind === 'box' ? '#4f6a9c' : o.kind === 'c' ? '#4a4a6e' : '#3a4661'; g.fillRect(x, y, Math.max(2, w), Math.max(2, h)); }
  miniBase = c;
}
function drawMinimap() {
  const g = mini, s = 236 / L; g.clearRect(0, 0, 236, 236); g.drawImage(miniBase, 0, 0);
  const P = (x, z) => [(x + HALF) * s, (z + HALF) * s];
  for (const sh of shops) { const [x, y] = P(sh.x, sh.z); g.fillStyle = sh.open ? '#5cb7f9' : '#5a6478'; g.beginPath(); g.arc(x, y, sh.open ? 8 : 6, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.font = 'bold 10px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('🔧', x, y + 1); }
  for (const c of civs) { const [x, y] = P(c.x, c.z); g.fillStyle = '#8891a6'; g.beginPath(); g.arc(x, y, 2.2, 0, TAU); g.fill(); }
  for (const c of chasers) { const [x, y] = P(c.x, c.z); g.fillStyle = '#ff3b2a'; g.beginPath(); g.arc(x, y, 4, 0, TAU); g.fill(); }
  const [px, py] = P(G.car.x, G.car.z); g.save(); g.translate(px, py); g.rotate(-G.car.a); g.fillStyle = '#5cb7f9'; g.beginPath(); g.moveTo(0, -8); g.lineTo(6, 6); g.lineTo(0, 3); g.lineTo(-6, 6); g.closePath(); g.fill(); g.restore();
}
const _v3 = new THREE.Vector3();
function updateShopArrow() {
  if (G.mode !== 'run' || G.pit) { hud.shopArrow.hidden = true; return; }
  const best = shops.find((sh) => sh.open); if (!best) { hud.shopArrow.hidden = true; return; } const bd = Math.hypot(best.x - G.car.x, best.z - G.car.z);
  hud.shopArrow.hidden = false; hud.shopDist.textContent = best.name + ' ' + Math.round(bd) + 'm'; hud.shopArrowIn.classList.remove('cool');
  _v3.set(best.x, 8, best.z).project(camera); const w = innerWidth, h = innerHeight; let sx = (_v3.x * .5 + .5) * w, sy = (-_v3.y * .5 + .5) * h; const behind = _v3.z > 1;
  if (behind) { sx = w - sx; sy = h * .78; }
  sx = clamp(sx, 76, w - 76); sy = clamp(sy, 150, h - 150);
  hud.shopArrowIn.style.transform = `translate(${sx - w / 2}px,${sy - h / 2}px) translate(-50%,-50%)`;
}
function updateHud() {
  hud.time.textContent = fmtTime(G.t); hud.kmh.textContent = kmhOf(G.car.v); hud.level.textContent = 'LV ' + G.level; hud.chasers.textContent = chasers.length;
  const hp = clamp(100 - G.dmg, 0, 100); hud.dmgBar.style.width = hp + '%'; hud.dmgTxt.textContent = Math.round(hp) + '%'; hud.dmgWrap.classList.toggle('low', hp <= 33); hud.dmgWrap.classList.toggle('mid', hp > 33 && hp <= 66);
  const f = clamp(G.fuel, 0, 100); hud.fuelBar.style.width = f + '%'; hud.fuelTxt.textContent = Math.round(f) + '%'; hud.fuelWrap.classList.toggle('low', f <= 25);
  hud.warn.hidden = !(G.mode === 'run' && !G.pit && (hp <= 33 || f <= 25)); if (!hud.warn.hidden) hud.warn.textContent = f <= 25 && hp > 33 ? '⛽ 연료 부족! 차기스 PRO 매장으로!' : '⚠️ 차기스 PRO 매장으로!';
  drawMinimap(); updateShopArrow();
}

/* ============================================================
   게임 흐름
   ============================================================ */
function resetWorld() {
  for (const c of chasers) scene.remove(c.mesh); chasers.length = 0;
  for (const c of civs) scene.remove(c.mesh); civs.length = 0;
  for (const p of particles) { p.alive = false; p.s.visible = false; }
  G = newGame(); rng = makeRng(G.seed);
  G.car.x = 0; G.car.z = 20; G.car.a = 0; G.car.v = 0; G.car.y = 0;
  setOpenShop(Math.floor(rng() * shops.length));
  for (let i = 0; i < 12; i++) spawnCiv();
  hud.pit.hidden = true; hud.warn.hidden = true; hud.shopArrow.hidden = true; input.left = input.right = input.brake = input.boost = false; boostOn = false; boostT = 0; hud.fuelWrap.classList.remove('boost'); $('#padBoost').classList.remove('fire');
}
function setOpenShop(i) { openShop = i; shops.forEach((sh, k) => { sh.open = k === i; paintShop(sh); }); }
function paintShop(sh) { const open = sh.open; sh.ring.material.color.setHex(open ? 0x5cb7f9 : 0x55606f); sh.beacon.material.color.setHex(open ? 0x5cb7f9 : 0x55606f); sh.pad.material.opacity = open ? 1 : .35; sh.lab.material.map = open ? sh.labOpen : sh.labCool; sh.lab.material.needsUpdate = true; }
const input = { left: false, right: false, brake: false, boost: false };
let boostOn = false, boostT = 0;
let camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), heroYaw = 0, heroLean = 0, lastDanger = 0;

function step(dt) {
  if (!(G.mode === 'run' || G.mode === 'count' || G.mode === 'dead')) return;
  const car = G.car;
  // ----- 플레이어 -----
  const steer = (input.left ? -1 : 0) + (input.right ? 1 : 0);
  if (G.mode === 'run' && !G.pit) {
    const wantBoost = input.boost && !input.brake && G.fuel > 0.5 && car.v > 1;
    if (wantBoost && !boostOn) { boostOn = true; Snd.lane(); hud.fuelWrap.classList.add('boost'); $('#padBoost').classList.add('fire'); }
    else if (!wantBoost && boostOn) { boostOn = false; hud.fuelWrap.classList.remove('boost'); $('#padBoost').classList.remove('fire'); }
    boostT = boostOn ? Math.min(1, boostT + dt * 3) : Math.max(0, boostT - dt * 2);
    integrate(car, dt, boostOn ? BOOST_ACCEL : 11, vmaxPlayer() * surfaceMul(car) * (boostOn ? BOOST_VMAX : 1), input.brake, steer);
    G.fuel -= dt * (boostOn ? 100 / BOOST_SEC : (0.32 + 1.1 * clamp(Math.abs(car.v) / vmaxPlayer(), 0, 1)) * fuelMul() * FUEL_SCALE);   // 주행 가득 ≈ 47초(레벨↑ 더 빨리), 부스트 중 6초
    if (boostOn) { const [bx, bz] = fwdOf(car.a); for (let k = 0; k < 3; k++) { const side = (k % 2 ? 1 : -1) * .52; const hot = Math.random() < .35; spawnParticle(car.x - bx * 2.25 - bz * side + (Math.random() - .5) * .25, (car.y || 0) + .42, car.z - bz * 2.25 + bx * side + (Math.random() - .5) * .25, -bx * 7 + (Math.random() - .5) * 1.5, .3 + Math.random() * .6, -bz * 7 + (Math.random() - .5) * 1.5, .1 + Math.random() * .14, hot ? 0xfff2b0 : (Math.random() < .5 ? 0xff7a1a : 0xffc23a), hot ? .2 : .26 + Math.random() * .14); } }
    G.t += dt; G.dist += Math.abs(car.v) * dt; G.kmhMax = Math.max(G.kmhMax, kmhOf(car.v));
    // 벽/차에 막혀 멈춰 있으면 후진 힌트
    if (Math.abs(car.v) < 1.5 && !input.brake) { G.stuckT += dt; if (G.stuckT > 2 && G.t - G.stuckHint > 10) { G.stuckHint = G.t; toast(IS_TOUCH ? '🔄 막혔나요? BRAKE를 길게 누르면 후진!' : '🔄 막혔나요? Space(↓)를 길게 누르면 후진!', '#ffd34a'); } } else G.stuckT = 0;
    const Lv = 1 + Math.floor(G.t / LEVEL_SEC); if (Lv > G.level) { G.level = Lv; Snd.level(); banner('LEVEL ' + Lv, Lv % 3 === 0 ? '검은 차가 더 빠르고 더 세게 받습니다' : '검은 차들이 더 빨라집니다'); }
    if (chasers.length < chaserTarget()) { spawnChaser(); toast('🚨 검은 차 +1', '#ff8a70'); }
  } else if (G.mode === 'count') { car.v = 0; }
  else if (G.mode === 'dead') { integrate(car, dt, 0, 0, true, 0); G.dead += dt; if (G.dead > 1.9) gameOver(); if (boostOn) { boostOn = false; hud.fuelWrap.classList.remove('boost'); $('#padBoost').classList.remove('fire'); } }
  // 벽/장애물: 법선 속도 11m/s↑로 박으면 2~7% 손상 — 긁히는 건 속도만 깎임
  if (G.pit) updatePit(dt); else collideBoxes(car, VEH.hero.len, (impact, px, pz) => { if (G.mode !== 'run') return; if (impact > 11) { G.dmg = Math.min(100, G.dmg + clamp((impact - 9) * .5, 2, 7) * dmgMul() * HP_SCALE); if (window.__racerLog) window.__racerLog.push({ t: +G.t.toFixed(1), who: 'wall', imp: +impact.toFixed(1) }); G.shake = Math.max(G.shake, .25); Snd.hit(false); burst(px, (car.y || 0) + .6, pz, 10, 0xffd34a, 4); if (navigator.vibrate) try { navigator.vibrate(30); } catch (e) {} } else if (impact > 5) { G.shake = Math.max(G.shake, .12); burst(px, (car.y || 0) + .5, pz, 4, 0xffd34a, 2.5); } });
  if (G.immune > 0) G.immune -= dt;
  // ----- 추격차 / 시민차 -----
  for (const c of chasers) { c.hitCool -= dt; if (G.mode === 'count') { c.v = 0; continue; } driveAI(c, dt, true); }   // 카운트다운 중엔 대기
  for (const c of civs) driveAI(c, dt, false);
  // 차끼리 충돌
  const all = [...chasers, ...civs];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (Math.abs(all[i].x - all[j].x) < 8 && Math.abs(all[i].z - all[j].z) < 8) collideCars(all[i], all[j]);
  if (G.mode === 'run' && !G.pit) {
    const me = { x: car.x, z: car.z, a: car.a, v: car.v, len: VEH.hero.len };
    for (const c of all) { if (Math.abs(c.x - car.x) > 9 || Math.abs(c.z - car.z) > 9) continue;
      const isCh = c.kind === 'chaser';
      // 아슬아슬 (추격차가 2.6m 이내로 스쳐감)
      const d = Math.hypot(c.x - car.x, c.z - car.z); if (isCh && d < 4.2 && d > 2.6 && performance.now() - lastDanger > 1500) { lastDanger = performance.now(); Snd.near(); hud.near.textContent = '아슬아슬!'; hud.near.classList.remove('show'); void hud.near.offsetWidth; hud.near.classList.add('show'); }
      collideCars(me, c, (imp, hx, hz, nx, nz) => {
        car.x = me.x; car.z = me.z; car.v = me.v;
        if (G.immune > 0 || (isCh && (c.hitCool > 0 || c.stun > 0)) || imp < 2.5) return;   // 살짝 밀리는 접촉은 무손상
        const dmg = (isCh ? clamp(4 + imp * .9, 8, 26) : clamp(1 + imp * .4, 2, 8)) * dmgMul() * HP_SCALE;
        G.dmg = Math.min(100, G.dmg + dmg); G.hits++; G.shake = Math.max(G.shake, isCh ? .55 : .3); G.immune = isCh ? .7 : .5; if (isCh) { c.hitCool = 1.2; c.stun = stunTime(); }
        if (window.__racerLog) window.__racerLog.push({ t: +G.t.toFixed(1), who: isCh ? 'chaser' : 'civ', dmg: +dmg.toFixed(1), imp: +imp.toFixed(1), v: +car.v.toFixed(1), cv: +c.v.toFixed(1) });
        Snd.hit(isCh); burst(hx, (car.y || 0) + .8, hz, isCh ? 26 : 10, 0xffd34a, 7); burst(hx, (car.y || 0) + .9, hz, 10, 0xff5a2a, 5);
        if (navigator.vibrate) try { navigator.vibrate(isCh ? 90 : 40); } catch (e) {}
        toast(isCh ? `💥 쾅! 검은 차 −${Math.round(dmg)}%` : `💥 접촉 −${Math.round(dmg)}%`, '#ff8a70');
      });
      car.x = me.x; car.z = me.z; car.v = me.v;
    }
  }
  // 수리 매장 진입 판정
  if (G.mode === 'run' && !G.pit) for (const sh of shops) { if (Math.abs(car.x - sh.x) < sh.w / 2 && Math.abs(car.z - sh.z) < sh.d / 2) { if (sh.open) enterPit(sh); else if (G.t - (sh.lastClosedHint || -9) > 6) { sh.lastClosedHint = G.t; const o = shops[openShop]; toast('🚫 이 매장은 CLOSED · ' + o.name + ' 매장이 열려 있어요', '#ffb3a0'); } } }
  // 고장 / 연료 소진
  if (G.mode === 'run' && !G.pit) {
    if (G.dmg >= 100) { G.mode = 'dead'; G.dead = 0; G.deadWhy = 'dmg'; Snd.breakdown(); banner('💥 고장!', '내구도 0% — 차가 멈췄습니다'); }
    else if (G.fuel <= 0) { G.fuel = 0; G.mode = 'dead'; G.dead = 0; G.deadWhy = 'fuel'; Snd.breakdown(); banner('⛽ 연료 소진!', '차기스 PRO에서 주유했어야…'); }
  }
  // 연기
  const hp = 100 - G.dmg, smoke = G.mode === 'dead' ? 1.4 : (hp <= 55 ? (55 - hp) / 55 : 0);
  if (smoke > 0 && Math.random() < smoke * .9) { const [fx, fz] = fwdOf(car.a); spawnParticle(car.x + fx * 1.6, (car.y || 0) + 1.05, car.z + fz * 1.6, (Math.random() - .5) * 1.2, 1.5 + Math.random() * 2, (Math.random() - .5) * 1.2, .9 + Math.random() * .6, hp <= 15 || G.mode === 'dead' ? 0x3a3a3a : 0x8a8a8a, .5); }
  updateParticles(dt);
  // 경고음
  if (G.mode === 'run' && !G.pit && (hp <= 33 || G.fuel <= 25)) { G.warnBeep -= dt; if (G.warnBeep <= 0) { G.warnBeep = 1.6; Snd.warn(); } }
  // 카운트다운
  if (G.mode === 'count') { G.count -= dt * 1.1; const n = Math.ceil(G.count); if (n !== G.lastBeep && n > 0) { G.lastBeep = n; Snd.beep(false); const el = $('#count'); el.textContent = n; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
    if (G.count <= 0) { G.mode = 'run'; Snd.beep(true); Snd.runStart(); const el = $('#count'); el.textContent = 'GO!'; el.classList.add('go'); setTimeout(() => { el.hidden = true; el.classList.remove('go'); }, 700); hud.hint.classList.add('fade'); } }

  // ----- 메시 갱신 -----
  heroLean = lerp(heroLean, -steer * clamp(Math.abs(car.v) / 30, 0, 1) * .05, Math.min(1, dt * 8)); poseMesh(hero, car, heroLean);
  for (const c of all) poseMesh(c.mesh, c);
  for (const sh of shops) { sh.beacon.material.opacity = sh.open ? .6 + .4 * Math.sin(performance.now() / 180) : .3; }
  // ----- 카메라 -----
  const [fx, fz] = fwdOf(car.a); const sp = clamp(Math.abs(car.v) / 36, 0, 1);
  const back = 9.4 + sp * 1.6, up = 4.3 + sp * .5;
  let bk = back, upp = up; for (let it = 0; it < 6; it++) { const cx = car.x - fx * bk, cz = car.z - fz * bk; let inside = false; for (const b of boxes) { if (cx > b.x0 - .6 && cx < b.x1 + .6 && cz > b.z0 - .6 && cz < b.z1 + .6) { inside = true; break; } } if (!inside) break; bk *= .72; upp += .5; }
  const cy = car.y || 0; const tgt = _v3.set(car.x - fx * bk, cy + upp, car.z - fz * bk); tgt.y = Math.max(tgt.y, terrainH(tgt.x, tgt.z) + 1.6);
  const k = 1 - Math.pow(.0025, dt); camPos.lerp(tgt, k); camPos.y = Math.max(camPos.y, terrainH(camPos.x, camPos.z) + 1.4);
  const look = new THREE.Vector3(car.x + fx * 7, cy + 1.0 + (car.slope || 0) * 7, car.z + fz * 7); camLook.lerp(look, Math.min(1, dt * 6));
  const shake = (G.shake > 0 ? G.shake : 0) + boostT * .12; if (G.shake > 0) G.shake -= dt;
  camera.position.set(camPos.x + (Math.random() - .5) * shake * .5, camPos.y + (Math.random() - .5) * shake * .35, camPos.z + (Math.random() - .5) * shake * .5);
  camera.lookAt(camLook); camera.fov += ((60 + sp * 16 + boostT * 9) - camera.fov) * Math.min(1, dt * 3); camera.updateProjectionMatrix();
  skyDome.position.x = camera.position.x; skyDome.position.z = camera.position.z;
  moon.position.set(car.x - 25, 40 + (car.y || 0), car.z + 18); moon.target.position.set(car.x, car.y || 0, car.z);
  Snd.speed(kmhOf(car.v), G.level, G.pit ? (G.pit.phase === 'work' ? 0 : .5) : 1);
  updateHud();
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) hud.toast.classList.remove('show'); }
}
/* ---------------- 정비(피트스톱) ---------------- */
function enterPit(sh) {
  G.pit = { phase: 'stop', t: 0, sh, d0: G.dmg, f0: G.fuel }; G.pits++; G.immune = 99;
  Snd.pitIn(); toast('🔧 차기스 PRO 진입!', '#5cb7f9'); hud.pit.hidden = false; hud.pitTitle.textContent = '🔧 정차 중…'; hud.pitBar.style.width = '0%';
}
function updatePit(dt) {
  const p = G.pit, car = G.car; p.t += dt;
  if (p.phase === 'stop') { car.v = Math.max(0, car.v - 26 * dt); const [fx, fz] = fwdOf(car.a); car.x += fx * car.v * dt; car.z += fz * car.v * dt; collideBoxes(car, VEH.hero.len);
    if (car.v <= 0.05 || p.t > 1.2) { car.v = 0; p.phase = 'work'; p.t = 0; Snd.pitWork(); hud.pitTitle.textContent = '🔧 덴트 복원 + ⛽ 주유 중…'; } }
  else if (p.phase === 'work') { const k = clamp(p.t / 2.2, 0, 1); G.dmg = p.d0 * (1 - k); G.fuel = lerp(p.f0, 100, k); hud.pitBar.style.width = (k * 100) + '%';
    if (Math.random() < .6) { const [fx, fz] = fwdOf(car.a); spawnParticle(car.x + (Math.random() - .5) * 1.6 + fx * (Math.random() - .5) * 3, .6 + Math.random() * .8, car.z + (Math.random() - .5) * 1.6 + fz * (Math.random() - .5) * 3, (Math.random() - .5) * 3, 2 + Math.random() * 3, (Math.random() - .5) * 3, .3 + Math.random() * .3, 0xffe9a0, .18); }
    if (k >= 1) { p.phase = 'go'; p.t = 0; G.dmg = 0; G.fuel = 100; setOpenShop(SHOP_NEXT(openShop)); Snd.pitDone(); hud.pitTitle.textContent = '✨ 새 차처럼! 출발!'; toast('✨ 복원 + 주유 완료! 다음 매장 → ' + shops[openShop].name + ' 🔧', '#ffd34a'); } }
  else { // 출발 부스트
    const steer = (input.left ? -1 : 0) + (input.right ? 1 : 0); integrate(car, dt, 16, vmaxPlayer() * 1.05, false, steer); collideBoxes(car, VEH.hero.len);
    if (p.t > .7) hud.pit.hidden = true; if (p.t > 1.6) { G.pit = null; G.immune = 1.2; } }
}
/* ---------------- 루프 ---------------- */
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(.05, clock.getDelta());
  if (G.mode === 'idle' || G.mode === 'over') { // 대기: 차 주변을 천천히 도는 카메라
    const a = performance.now() / 1000 * .22, car = G.car; const r = 9;
    if (!window.__racerFreeCam) { camera.position.set(car.x + Math.sin(a) * r, (car.y || 0) + 3.2 + Math.sin(a * .7) * .4, car.z + Math.cos(a) * r); camera.lookAt(car.x, (car.y || 0) + .9, car.z); camera.fov += (50 - camera.fov) * .05; camera.updateProjectionMatrix(); }
    for (const c of civs) driveAI(c, dt, false); for (const c of civs) poseMesh(c.mesh, c);
    updateParticles(dt); skyDome.position.x = camera.position.x; skyDome.position.z = camera.position.z; moon.position.set(car.x - 25, 40, car.z + 18); moon.target.position.set(car.x, 0, car.z);
  } else if (G.mode === 'paused') { /* 정지 */ }
  else { const sub = window.__racerSub || 1; for (let i = 0; i < sub; i++) step(dt); }
  renderer.render(scene, camera);
}

/* ============================================================
   입력
   ============================================================ */
function bindControls() {
  const keys = { ArrowLeft: 'left', a: 'left', A: 'left', ArrowRight: 'right', d: 'right', D: 'right', ArrowDown: 'brake', s: 'brake', S: 'brake', ' ': 'brake', Shift: 'boost', ArrowUp: 'boost', w: 'boost', W: 'boost', z: 'boost', Z: 'boost' };
  addEventListener('keydown', (e) => { if (keys[e.key]) { input[keys[e.key]] = true; e.preventDefault(); } else if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') { if (G.mode === 'run' || G.mode === 'count') pause(); else if (G.mode === 'paused') resume(); } else if (e.key === 'Enter' && (G.mode === 'idle' || G.mode === 'over') && !$('#start').hidden) startRun(); });
  addEventListener('keyup', (e) => { if (keys[e.key]) input[keys[e.key]] = false; });
  const hold = (id, k) => { const b = $(id); const on = (e) => { e.preventDefault(); input[k] = true; b.classList.add('on'); }; const off = () => { input[k] = false; b.classList.remove('on'); }; b.addEventListener('pointerdown', on); ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'].forEach((ev) => b.addEventListener(ev, off)); b.addEventListener('contextmenu', (e) => e.preventDefault()); };
  hold('#padL', 'left'); hold('#padR', 'right'); hold('#padB', 'brake'); hold('#padBoost', 'boost');
  // 화면 좌/우 절반 누르고 있기 = 조향 (패드 밖 영역)
  const stage = $('#stage'); const touches = new Map();
  stage.addEventListener('pointerdown', (e) => { if (e.target.closest('button,a,input,.screen,#pads')) return; if (G.mode !== 'run' && G.mode !== 'count') return; const k = e.clientX < innerWidth / 2 ? 'left' : 'right'; touches.set(e.pointerId, k); input[k] = true; });
  const endT = (e) => { const k = touches.get(e.pointerId); if (k) { touches.delete(e.pointerId); if (![...touches.values()].includes(k)) input[k] = false; } };
  stage.addEventListener('pointerup', endT); stage.addEventListener('pointercancel', endT);
  $('#btnStart').addEventListener('click', startRun); $('#btnAgain').addEventListener('click', startRun);
  $('#btnResume').addEventListener('click', resume); $('#btnPause').addEventListener('click', () => { if (G.mode === 'run' || G.mode === 'count') pause(); });
  $('#btnQuit').addEventListener('click', () => { G.mode = 'idle'; $('#pause').hidden = true; resetWorld(); show('#start'); Snd.stop(); Snd.menu(); });
  $('#btnSound').addEventListener('click', () => { Snd.unlock(); Snd.toggle(); paintSound(); if (!Snd.muted && (G.mode === 'idle' || G.mode === 'over')) Snd.menu(); }); paintSound();
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (G.mode === 'run' || G.mode === 'count') pause(); Snd.suspend(); } });
}
function paintSound() { const b = $('#btnSound'); b.setAttribute('aria-pressed', Snd.muted ? 'true' : 'false'); b.setAttribute('aria-label', Snd.muted ? '소리 켜기' : '소리 끄기'); }

/* ============================================================
   화면 전환
   ============================================================ */
function show(id) { ['#start', '#over', '#pause'].forEach((s) => $(s).hidden = (s !== id)); $('#hud').classList.toggle('on', id == null); $('#pads').classList.toggle('hide', id != null); }
function startRun() {
  Snd.unlock(); Snd.stop(); resetWorld(); show(null);
  G.mode = 'count'; G.count = 3.2; $('#count').hidden = false; $('#count').textContent = '3'; hud.hint.classList.remove('fade'); Snd.menu();
  spawnChaser(); spawnChaser();
  const [fx, fz] = fwdOf(G.car.a); camPos.set(G.car.x - fx * 8.2, 3.4, G.car.z - fz * 8.2); camLook.set(G.car.x + fx * 7, 1, G.car.z + fz * 7); camera.fov = 60;
}
function pause() { if (G.mode !== 'run' && G.mode !== 'count') return; G.pausedFrom = G.mode; G.mode = 'paused'; Snd.suspend(); $('#pause').hidden = false; }
function resume() { if (G.mode !== 'paused') return; $('#pause').hidden = true; G.mode = G.pausedFrom; Snd.unlock(); if (G.mode === 'run') Snd.runStart(); clock.getDelta(); }
let best = 0; try { best = parseFloat(localStorage.getItem('chagisRacer3dBest')) || 0; } catch (e) {}
function paintBest() { const b = $('#startBest'); if (best > 0) { b.hidden = false; b.querySelector('b').textContent = fmtTime(best) + '초'; } }
function gameOver() {
  G.mode = 'over'; Snd.stop();
  const secs = Math.round(G.t * 10) / 10, rec = secs > best;
  if (rec) { best = secs; try { localStorage.setItem('chagisRacer3dBest', String(best)); } catch (e) {} }
  $('#ovTag').textContent = (rec ? '🏆 내 신기록! · ' : '') + (G.deadWhy === 'fuel' ? '⛽ 연료 소진' : '💥 고장 (내구도 0%)');
  $('#ovTime').innerHTML = fmtTime(secs) + '<small>초</small>';
  $('#ovStats').innerHTML = `LEVEL ${G.level} · ${Math.round(G.dist).toLocaleString('ko-KR')}m 주행 · 최고 ${G.kmhMax}km/h<br>충돌 ${G.hits}회 · 차기스 PRO 방문 ${G.pits}회`;
  $('#ovBest').textContent = '내 최고 기록 ' + fmtTime(best) + '초';
  show('#over'); paintBest(); Hall.afterRun(secs);
  setTimeout(() => { if (G.mode === 'over' && !document.hidden) Snd.menu(); }, 1500);
}

/* ============================================================
   명예의 전당 (2D 게임과 같은 서버, game=3d)
   ============================================================ */
const Hall = (() => {
  const RANK = CFG.rankEndpoint; let hall = [], loaded = false, supported = false, myNick = '';
  try { myNick = localStorage.getItem('chagisRacerNick') || ''; } catch (e) {}
  const BAD = ['시발', '씨발', '시바', '씨바', 'ㅅㅂ', '병신', '븅신', 'ㅂㅅ', '개새', '새끼', '좆', '좇', '지랄', '존나', 'ㅈㄴ', '썅', '씹', '보지', '자지', 'ㅂㅈ', 'ㅈㅈ', '꼬추', '성기', '야동', '창녀', '걸레', '강간', '섹스', '섹', 'sex', 'porn', 'fuck', 'shit', 'bitch', 'dick', 'pussy', 'cock', 'rape', 'whore', 'slut', '니애미', '느금', '엿먹'];
  const clean = (v) => String(v || '').replace(/\s+/g, '').replace(/[<>"'`&\\]/g, '').slice(0, 8);
  const norm = (n) => n.toLowerCase().replace(/[\s._\-]/g, '');
  function err(n) { if (n.length < 2) return '닉네임은 2~8자로 입력해 주세요.'; if (!/^[0-9A-Za-z가-힣ㄱ-ㅎ_.\-]+$/.test(n)) return '한글·영문·숫자만 쓸 수 있어요.'; const l = norm(n); for (const b of BAD) if (l.includes(b)) return '사용할 수 없는 닉네임이에요. 음란·비속어 닉네임은 삭제·제재 대상입니다.'; return ''; }
  const local = () => { try { return JSON.parse(localStorage.getItem('chagisRacer3dHall') || '[]') || []; } catch (e) { return []; } };
  const allTop = (list, nick, score) => { const a = list.slice(); if (nick) a.push({ nick, score }); return a.sort((x, y) => y.score - x.score).slice(0, 5); };
  function tfetch(url, opt, ms) { return new Promise((res, rej) => { let done = false; const t = setTimeout(() => { if (!done) { done = true; rej(new Error('timeout')); } }, ms); fetch(url, opt).then((r) => { if (!done) { done = true; clearTimeout(t); res(r); } }, (e) => { if (!done) { done = true; clearTimeout(t); rej(e); } }); }); }
  async function load() {
    if (!RANK) { hall = local(); loaded = true; paint(); return; }
    try { const r = await tfetch(RANK + (RANK.includes('?') ? '&' : '?') + 'action=top&game=3d', { method: 'GET' }, 8000); const j = await r.json();
      if (j && j.ok && j.game === '3d' && Array.isArray(j.top)) { hall = j.top; supported = true; } else { hall = local(); supported = false; }
      loaded = true; paint(supported ? null : '서버 업데이트 전 · 이 기기 기록'); }
    catch (e) { hall = local(); loaded = true; supported = false; paint('순위를 불러오지 못했어요'); }
  }
  async function submit(nick, secs) {
    const score = Math.round(secs * 10);
    if (!RANK || !supported) { const t = allTop(local(), nick, score); try { localStorage.setItem('chagisRacer3dHall', JSON.stringify(t)); } catch (e) {} hall = t; return { ok: true, top: t }; }
    const r = await tfetch(RANK, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'submit', game: '3d', nick, score, secs: Math.round(secs * 10) / 10 }) }, 10000);
    const j = await r.json(); if (j && Array.isArray(j.top)) hall = j.top; return j;
  }
  const qualifies = (score) => score > 0 && (hall.length < 5 || score > Number(hall[hall.length - 1].score));
  const rankOf = (score) => { let r = 1; hall.forEach((h) => { if (Number(h.score) >= score) r++; }); return r; };
  const rankIn = (nick, score) => { for (let i = 0; i < hall.length; i++) if (hall[i].nick === nick && Number(hall[i].score) === score) return i + 1; return rankOf(score); };
  function paint(msg, me) {
    const medal = ['🥇', '🥈', '🥉', '4', '5'];
    document.querySelectorAll('.hall ol').forEach((ol) => { ol.innerHTML = ''; let marked = false;
      for (let i = 0; i < 5; i++) { const li = document.createElement('li'), h = hall[i]; const r = document.createElement('span'); r.className = 'r'; r.textContent = medal[i]; const n = document.createElement('span'); n.className = 'n'; const s = document.createElement('span'); s.className = 's';
        if (h) { n.textContent = h.nick; s.textContent = fmtTime(Number(h.score) / 10) + '초'; if (me && !marked && h.nick === me.nick && Number(h.score) === me.score) { li.className = 'me'; marked = true; } } else { li.className = 'empty'; n.textContent = '— 도전자를 기다립니다 —'; }
        li.append(r, n, s); ol.appendChild(li); } });
    document.querySelectorAll('.hall small').forEach((el) => el.textContent = msg || (RANK && supported ? '전체 방문자 TOP 5' : '이 기기 기록'));
  }
  const enter = $('#enter'), posted = $('#posted'), postedTxt = $('#postedTxt'), nickIn = $('#nick'), nickErr = $('#nickErr'), nickBtn = $('#nickBtn');
  let entryMode = 'new', lastSecs = 0;
  function showEntry(mode) { entryMode = mode; $('#enterLabel').textContent = mode === 'rename' ? '다음 판부터 쓸 닉네임을 입력해 주세요' : '🏆 명예의 전당 ' + rankOf(Math.round(lastSecs * 10)) + '위 진입! 닉네임을 남겨주세요'; nickBtn.textContent = mode === 'rename' ? '저장' : '등록'; nickIn.value = myNick; nickBtn.disabled = false; enter.hidden = false; posted.hidden = true; }
  function postMsg(parts) { postedTxt.textContent = ''; parts.forEach((p) => { if (p.b) { const b = document.createElement('b'); b.textContent = p.b; postedTxt.appendChild(b); } else postedTxt.appendChild(document.createTextNode(p)); }); posted.hidden = false; }
  async function auto(secs) { const score = Math.round(secs * 10); postMsg(['⏳ ', { b: myNick }, ' 이름으로 등록 중…']);
    try { const j = await submit(myNick, secs); if (j && j.ok) { postMsg(['🏆 ', { b: myNick }, ' 이름으로 명예의 전당 ', { b: rankIn(myNick, score) + '위' }, '에 올랐어요!']); paint(null, { nick: myNick, score }); } else { showEntry('new'); nickErr.textContent = (j && j.error) || '등록하지 못했어요. 다시 눌러주세요.'; } }
    catch (e) { showEntry('new'); nickErr.textContent = '인터넷 연결을 확인하고 등록을 다시 눌러주세요.'; } }
  async function afterRun(secs) { lastSecs = secs; enter.hidden = true; posted.hidden = true; nickErr.textContent = ''; if (RANK) await load(); else paint();
    const q = loaded && qualifies(Math.round(secs * 10)); if (q && myNick) auto(secs); else if (q) { showEntry('new'); setTimeout(() => nickIn.focus({ preventScroll: true }), 400); } }
  $('#changeNick').addEventListener('click', () => { showEntry('rename'); nickIn.focus({ preventScroll: true }); });
  enter.addEventListener('submit', async (e) => { e.preventDefault(); const n = clean(nickIn.value), er = err(n); if (er) { nickErr.textContent = er; return; } nickBtn.disabled = true; nickErr.textContent = ''; myNick = n; try { localStorage.setItem('chagisRacerNick', n); } catch (x) {}
    if (entryMode === 'rename') { enter.hidden = true; postMsg(['✅ 다음 판부터 ', { b: n }, ' 이름으로 올라가요.']); return; }
    try { const j = await submit(n, lastSecs); if (j && j.ok) { enter.hidden = true; postMsg(['🏆 ', { b: n }, ' 이름으로 명예의 전당 ', { b: rankIn(n, Math.round(lastSecs * 10)) + '위' }, '에 올랐어요!']); paint(null, { nick: n, score: Math.round(lastSecs * 10) }); } else { nickBtn.disabled = false; nickErr.textContent = (j && j.error) || '등록하지 못했어요. 다시 시도해 주세요.'; } }
    catch (x) { nickBtn.disabled = false; nickErr.textContent = '인터넷 연결을 확인하고 다시 눌러주세요.'; } });
  return { load, afterRun, paint };
})();

/* ============================================================
   시작
   ============================================================ */
async function boot() {
  cacheHud(); setupRenderer();
  const bar = $('#loadBar'), txt = $('#loadTxt'); const msgs = ['주인공 차 꺼내는 중…', '교통 차량 준비 중…', '검은 차 시동 거는 중…', '차기스 PRO 매장 짓는 중…', '출발 준비 완료!'];
  const errs = await loadModels((p) => { bar.style.width = Math.round(p * 100) + '%'; txt.textContent = msgs[Math.min(msgs.length - 1, Math.floor(p * msgs.length))]; });
  if (errs.some((e) => e)) { txt.textContent = '3D 모델을 불러오지 못했어요. 새로고침해 주세요.'; console.error(errs); return; }
  buildCity(); buildHero(); G = newGame(); resetWorld(); bindControls();
  $('#ruleCtl').textContent = IS_TOUCH ? '◀ ▶ 버튼(또는 화면 좌⁠·⁠우 누르기)으로 조향, 가속은 자동, BRAKE로 감속·후진, 🔥BOOST를 누르는 동안 급가속(연료 가득 기준 6초면 바닥)' : '← → 조향, 가속은 자동. ↓/Space 브레이크(멈춘 뒤 계속 누르면 후진), Shift 또는 ↑ 부스터(급가속, 연료 가득 기준 6초면 바닥)';
  hud.hint.textContent = IS_TOUCH ? '좌⁠·⁠우 조향 · 🔥BOOST 급가속(연료 확 줄어듦) · 파란 정비 구역에서 복원+주유' : '← → 조향 · Space 브레이크 · Shift 부스터(연료 확 줄어듦) · 파란 정비 구역에서 복원+주유';
  $('#loading').classList.add('done'); setTimeout(() => $('#loading').remove(), 600);
  show('#start'); paintBest(); Hall.load(); loop();
  document.addEventListener('pointerdown', function once() { if (G.mode === 'idle') Snd.menu(); document.removeEventListener('pointerdown', once); });
}
window.__racer = { get camera() { return camera; }, get scene() { return scene; }, get renderer() { return renderer; }, get G() { return G; }, get chasers() { return chasers; }, get civs() { return civs; }, get shops() { return shops; }, get obstacles() { return obstacles; }, input, startRun: () => startRun(), spawnChaser: () => spawnChaser(), aiSteer, blockedAt, freeSpot, terrainH, onRoad, onGrass, ringPts, HALF, L };
boot();
