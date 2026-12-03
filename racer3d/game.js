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
import { Snd } from './audio.js';

const CFG = Object.assign({ rankEndpoint: '', game: '3d' }, window.CHAGIS_RACER3D || {});
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const IS_TOUCH = matchMedia('(pointer:coarse)').matches;
const TAU = Math.PI * 2;
const angNorm = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };

/* ---------------- 맵 상수 (FFX Runner식 열린 필드) ---------------- */
const ARENA = 250, HALF = ARENA / 2;          // 250m × 250m 사각 필드, 가장자리 방호벽
const L = ARENA;                              // 미니맵 스케일용
const obstacles = [];                         // {x0,x1,z0,z1,h,kind}
const VEH = {
  hero:    { file: 'assets/hero.glb',    len: 4.5, w: 1.95 },
  traffic: { file: 'assets/traffic.glb', len: 3.9, w: 1.85 },
  truck:   { file: 'assets/truck.glb',   len: 5.8, w: 2.15 },
  chaser:  { file: 'assets/chaser.glb',  len: 4.8, w: 2.05, optional: 'traffic' },
  shop:    { file: 'assets/shop.glb',    len: 16,  w: 16, forward: 'z+' },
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
/* 추격차 최고 속도 배율: LV1 = 플레이어와 동일, 레벨(25초)마다 +3% (최대 1.2배) */
const chaserFactor = () => Math.min(1.2, 1.0 + 0.03 * (G.level - 1));
/* 동시에 돌아다니는 검은 차 수: 2대로 시작, 25초마다 +1 (최대 7대) */
const chaserTarget = () => Math.min(7, 2 + Math.floor(G.t / 25));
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
const SHOP_SPOTS = [{ x: -78, z: -70, face: 'E' }, { x: 84, z: 44, face: 'W' }, { x: -40, z: 88, face: 'N' }];
/* ---- 건물 입체 요소 (인스턴스) ---- */
const INST = { ledge: [], fin: [], balc: [], rail: [], sign: [], roofBox: [], tank: [], ac: [], awn: [], pillar: [] };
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
  // 층 레지(수평 띠): 오피스는 2층마다 얇게, 주거는 층마다 두껍게
  for (let y = yb + 3; y < h - 1.2; y += office ? 6 : 3) addInst('ledge', cx, y, cz, w + (office ? .36 : .8), office ? .14 : .26, d + (office ? .36 : .8));
  if (office) { // 수직 핀(멀리언) — 4면
    const fh = h - yb - .2, fy = yb + fh / 2 + .1;
    for (let x = o.x0 + 1.5; x < o.x1 - .4; x += 3) { addInst('fin', x, fy, o.z0 - .17, .28, fh, .34); addInst('fin', x, fy, o.z1 + .17, .28, fh, .34); }
    for (let z = o.z0 + 1.5; z < o.z1 - .4; z += 3) { addInst('fin', o.x0 - .17, fy, z, .34, fh, .28); addInst('fin', o.x1 + .17, fy, z, .34, fh, .28); }
  } else { // 발코니 + 난간 — 4면, 3m 간격, 층마다
    for (let y = yb + 3; y < h - 1.5; y += 3) {
      for (let x = o.x0 + 1.5; x < o.x1 - 1.2; x += 3) { for (const [zf, dir] of [[o.z0, -1], [o.z1, 1]]) { addInst('balc', x, y + .06, zf + dir * .55, 2.3, .12, 1.1); addInst('rail', x, y + .58, zf + dir * 1.06, 2.3, .92, .06); } }
      for (let z = o.z0 + 1.5; z < o.z1 - 1.2; z += 3) { for (const [xf, dir] of [[o.x0, -1], [o.x1, 1]]) { addInst('balc', xf + dir * .55, y + .06, z, 1.1, .12, 2.3); addInst('rail', xf + dir * 1.06, y + .58, z, .06, .92, 2.3); } }
    }
  }
  // 돌출 간판 (벽에 수직으로 튀어나온 네온 보드) — 상가 띠 위, 면당 0~2개
  if (hasBand) for (const [face, n] of [['z0', 1 + (r() * 2 | 0)], ['z1', (r() * 2 | 0)], ['x0', (r() * 2 | 0)], ['x1', 1 + (r() * 2 | 0)]]) for (let i = 0; i < n; i++) {
    const col = SIGN_COLS[(r() * SIGN_COLS.length) | 0], sh = 2.2 + r() * 1.2, sy = 5.6 + r() * 1.2;
    if (face[0] === 'z') { const x = o.x0 + 2 + r() * Math.max(1, w - 4), z = face === 'z0' ? o.z0 - .5 : o.z1 + .5; addInst('sign', x, sy, z, .2, sh, .9, 0, col); }
    else { const z = o.z0 + 2 + r() * Math.max(1, d - 4), x = face === 'x0' ? o.x0 - .5 : o.x1 + .5; addInst('sign', x, sy, z, .9, sh, .2, 0, col); }
  }
  // 옥상: 계단실 + 물탱크 + 실외기
  addInst('roofBox', o.x0 + 2.4, h + 1.2, o.z0 + 2.4, 2.8, 2.4, 2.8);
  if (w > 10 && d > 10) addInst('tank', o.x1 - 2.4, h + .95, o.z1 - 2.4, 1.1, 1.9, 1.1);
  for (let k = 0; k < 3; k++) addInst('ac', o.x0 + 2 + r() * (w - 4), h + .3, o.z0 + 2 + r() * (d - 4), .9, .55, .9, r() * .6);
}
function buildInstances() {
  const unit = new THREE.BoxGeometry(1, 1, 1), cyl = new THREE.CylinderGeometry(1, 1, 1, 14);
  const spec = {
    ledge: [unit, new THREE.MeshStandardMaterial({ color: 0x6a7388, roughness: .85 })],
    fin: [unit, new THREE.MeshStandardMaterial({ color: 0x3b4356, roughness: .55, metalness: .35 })],
    balc: [unit, new THREE.MeshStandardMaterial({ color: 0x7a8296, roughness: .9 })],
    rail: [unit, new THREE.MeshStandardMaterial({ color: 0x242b3a, roughness: .5, metalness: .6 })],
    pillar: [unit, new THREE.MeshStandardMaterial({ color: 0x4f586c, roughness: .8 })],
    awn: [unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .7 })],
    sign: [unit, new THREE.MeshBasicMaterial({ color: 0xffffff })],
    roofBox: [unit, new THREE.MeshStandardMaterial({ color: 0x4a5368, roughness: .9 })],
    tank: [cyl, new THREE.MeshStandardMaterial({ color: 0x9aa3b5, roughness: .6, metalness: .3 })],
    ac: [unit, new THREE.MeshStandardMaterial({ color: 0xb8bfcc, roughness: .7, metalness: .2 })],
  };
  const col = new THREE.Color();
  for (const key in INST) { const list = INST[key]; if (!list.length) continue; const [geo, mat] = spec[key]; const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((it, i) => { im.setMatrixAt(i, it.m); if (it.c != null) im.setColorAt(i, col.setHex(it.c)); });
    im.castShadow = key !== 'sign'; im.receiveShadow = true; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; scene.add(im); }
  // 간판 발광 느낌: 간판 아래 은은한 글로우 스프라이트
  const glowMat = new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, opacity: .35, depthWrite: false, blending: THREE.AdditiveBlending });
  for (const it of INST.sign) { const sp = new THREE.Sprite(glowMat.clone()); sp.material.color.setHex(it.c); const pos = new THREE.Vector3().setFromMatrixPosition(it.m); sp.position.copy(pos); sp.scale.set(5, 5, 1); scene.add(sp); }
}
const overlaps = (a, b, gap) => !(a.x1 + gap < b.x0 || a.x0 - gap > b.x1 || a.z1 + gap < b.z0 || a.z0 - gap > b.z1);
function buildCity() {
  const r = makeRng(20261204);
  // ----- 바닥: 아스팔트 광장 -----
  const groundMat = new THREE.MeshStandardMaterial({ color: 0x9aa0b4, roughness: .92, metalness: .04 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(ARENA + 600, ARENA + 600), groundMat); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  new THREE.TextureLoader().load('assets/ground.jpg', (t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set((ARENA + 600) / 18, (ARENA + 600) / 18); t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); groundMat.map = t; groundMat.emissiveMap = t; groundMat.emissive.setHex(0x6f7fa6); groundMat.emissiveIntensity = .5; groundMat.color.setHex(0xffffff); groundMat.needsUpdate = true; },
    undefined, () => { const t = canvasTex(512, 512, asphalt); t.repeat.set((ARENA + 600) / 10, (ARENA + 600) / 10); groundMat.map = t; groundMat.color.setHex(0xffffff); groundMat.needsUpdate = true; });
  // 고전 게임풍 10m 격자 (은은하게)
  const gridTex = canvasTex(256, 256, (g, w, h) => { g.clearRect(0, 0, w, h); g.fillStyle = 'rgba(140,170,220,.9)'; g.fillRect(0, 0, w, 3); g.fillRect(0, 0, 3, h); }); gridTex.repeat.set(ARENA / 10, ARENA / 10);
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(ARENA, ARENA), new THREE.MeshBasicMaterial({ map: gridTex, transparent: true, opacity: .16, depthWrite: false })); grid.rotation.x = -Math.PI / 2; grid.position.y = .02; scene.add(grid);
  // 광장 바닥 페인트: 중앙 출발 원 + 외곽 라인
  const paintMat = new THREE.MeshBasicMaterial({ color: 0xdfe6ee, transparent: true, opacity: .35, depthWrite: false });
  const ringG = new THREE.Mesh(new THREE.RingGeometry(9.4, 10, 64), paintMat); ringG.rotation.x = -Math.PI / 2; ringG.position.y = .03; scene.add(ringG);
  for (const k of [-1, 1]) { const m1 = new THREE.Mesh(new THREE.PlaneGeometry(ARENA - 6, .5), paintMat); m1.rotation.x = -Math.PI / 2; m1.position.set(0, .03, k * (HALF - 3)); scene.add(m1); const m2 = new THREE.Mesh(new THREE.PlaneGeometry(.5, ARENA - 6), paintMat); m2.rotation.x = -Math.PI / 2; m2.position.set(k * (HALF - 3), .03, 0); scene.add(m2); }

  // ----- 경계: 보이지 않는 충돌 + 방호벽(경고 줄무늬 텍스처) -----
  const m4 = new THREE.Matrix4();
  const E = HALF; boxes.push({ x0: -E - 30, x1: -E, z0: -E - 30, z1: E + 30 }, { x0: E, x1: E + 30, z0: -E - 30, z1: E + 30 }, { x0: -E - 30, x1: E + 30, z0: -E - 30, z1: -E }, { x0: -E - 30, x1: E + 30, z0: E, z1: E + 30 });
  const WB = mkWallBuf(); const WH = 2.2;
  pushQuad(WB, -E, -E, E, -E, 0, 1, 0, WH, 0, ARENA / 6, 0, 1, 1); pushQuad(WB, E, -E, E, E, -1, 0, 0, WH, 0, ARENA / 6, 0, 1, .85); pushQuad(WB, E, E, -E, E, 0, -1, 0, WH, 0, ARENA / 6, 0, 1, .9); pushQuad(WB, -E, E, -E, -E, 1, 0, 0, WH, 0, ARENA / 6, 0, 1, .8);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x8e96a8, roughness: .9, vertexColors: true, side: THREE.DoubleSide });
  new THREE.TextureLoader().load('assets/barrier.jpg', (t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; wallMat.map = t; wallMat.color.setHex(0xffffff); wallMat.needsUpdate = true; });
  const wallMesh = new THREE.Mesh(bufToGeo(WB), wallMat); wallMesh.castShadow = true; wallMesh.receiveShadow = true; scene.add(wallMesh);
  // 벽 윗면(얇은 캡) + 25m마다 주황 경광등
  const topMat = new THREE.MeshStandardMaterial({ color: 0x3a4152, roughness: .7, metalness: .2 });
  for (const [x, z, w, d] of [[0, -E, ARENA, .4], [0, E, ARENA, .4], [-E, 0, .4, ARENA], [E, 0, .4, ARENA]]) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, .14, d), topMat); m.position.set(x, WH + .07, z); scene.add(m); }
  const lampW = new THREE.InstancedMesh(new THREE.BoxGeometry(.5, .3, .5), new THREE.MeshStandardMaterial({ color: 0xff9a3a, emissive: 0xff7a1a, emissiveIntensity: 1.8 }), 40); let li = 0;
  for (let k = -4; k <= 4; k++) { const t = k * 25; for (const [x, z] of [[t, -E], [t, E], [-E, t], [E, t]]) { if (li >= 40) break; m4.compose(new THREE.Vector3(x, WH + .3, z), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)); lampW.setMatrixAt(li++, m4); } }
  lampW.count = li; scene.add(lampW);

  // ----- 장애물 배치 (시드 고정, 간격 ≥ 10m, 중앙 출발 구역·매장 주변 비움) -----
  const placed = [];
  const reserved = [{ x0: -16, x1: 16, z0: -22, z1: 16 }];           // 출발 구역
  for (const sp of SHOP_SPOTS) reserved.push({ x0: sp.x - 22, x1: sp.x + 22, z0: sp.z - 22, z1: sp.z + 22 });
  const tryPlace = (w, d, h, kind, tries = 40) => {
    for (let t = 0; t < tries; t++) { const cx = (r() * 2 - 1) * (HALF - 10 - w / 2), cz = (r() * 2 - 1) * (HALF - 10 - d / 2);
      const o = { x0: cx - w / 2, x1: cx + w / 2, z0: cz - d / 2, z1: cz + d / 2, h, kind };
      if (reserved.some((q) => overlaps(o, q, 4)) || placed.some((q) => overlaps(o, q, 10))) continue;
      placed.push(o); obstacles.push(o); boxes.push({ x0: o.x0, x1: o.x1, z0: o.z0, z1: o.z1 }); return o; }
    return null;
  };
  for (let i = 0; i < 14; i++) { const w = 8 + r() * 14, d = 8 + r() * 14; tryPlace(w, d, 6 + r() * 9, r() < .5 ? 'a' : 'b'); }       // 저층 건물
  for (let i = 0; i < 5; i++) { const w = 10 + r() * 10, d = 10 + r() * 10; tryPlace(w, d, 14 + r() * 10, r() < .5 ? 'a' : 'b'); }    // 조금 높은 건물
  for (let i = 0; i < 9; i++) { const along = r() < .5; tryPlace(along ? 14 + r() * 12 : 2.4, along ? 2.4 : 14 + r() * 12, 1.4, 'barrier'); } // 방호벽
  for (let i = 0; i < 9; i++) { const along = r() < .5; tryPlace(along ? 6.1 : 2.5, along ? 2.5 : 6.1, 2.6, 'box'); }                 // 컨테이너
  // 건물: 상가 띠(0~8m) + 파사드 2종, 지붕 난간(코니스)로 윤곽 강조
  const BAND = 8, TILE = 12; const W = { band: mkWallBuf(), a: mkWallBuf(), b: mkWallBuf() }; const roofB = mkWallBuf(), trimB = mkWallBuf();
  const bar = mkWallBuf(), cont = mkWallBuf();
  for (const o of obstacles) {
    if (o.kind === 'a' || o.kind === 'b') {
      const faces = [[o.x0, o.z0, o.x1, o.z0, 0, -1, .78], [o.x1, o.z0, o.x1, o.z1, 1, 0, 1], [o.x1, o.z1, o.x0, o.z1, 0, 1, .66], [o.x0, o.z1, o.x0, o.z0, -1, 0, .88]];
      const hasBand = o.h > BAND + 2;
      for (const [ax, az, bx, bz, nx, nz, sh] of faces) { const len = Math.hypot(bx - ax, bz - az), u0 = ax * .37 + az * .61;
        if (hasBand) { pushQuad(W.band, ax, az, bx, bz, nx, nz, 0, BAND, u0 / TILE, (u0 + len) / TILE, 0, 1, sh); pushQuad(W[o.kind], ax, az, bx, bz, nx, nz, BAND, o.h, u0 / TILE, (u0 + len) / TILE, 0, (o.h - BAND) / TILE, sh); }
        else pushQuad(W[o.kind], ax, az, bx, bz, nx, nz, 0, o.h, u0 / TILE, (u0 + len) / TILE, 0, o.h / TILE, sh); }
      pushBoxTop(roofB, o.x0, o.z0, o.x1, o.z1, o.h, .9);
      // 코니스: 살짝 튀어나온 어두운 띠
      const g = .45; pushBox(trimB, o.x0 - g, o.z0 - g, o.x1 + g, o.z1 + g, .5, 6, 0); // 아래쪽
      const tb = trimB; const n0 = tb.pos.length; // 코니스를 지붕 높이로 올림
      for (let k = n0 - 48; k < n0; k += 3) tb.pos[k + 1] += o.h - .5;
      pushBoxTop(trimB, o.x0 - g, o.z0 - g, o.x1 + g, o.z1 + g, o.h + .001, .8);
      dressBuilding(o, r);
    } else if (o.kind === 'barrier') { pushBox(bar, o.x0, o.z0, o.x1, o.z1, o.h, 6); pushBoxTop(bar, o.x0, o.z0, o.x1, o.z1, o.h, 1); }
    else { pushBox(cont, o.x0, o.z0, o.x1, o.z1, o.h, 6.1); pushBoxTop(cont, o.x0, o.z0, o.x1, o.z1, o.h, .9); }
  }
  const winLit = windowTexture(true), winBase = windowTexture(false);
  for (const [key, file] of [['band', 'assets/shops.jpg'], ['a', 'assets/facade_a.jpg'], ['b', 'assets/facade_b.jpg']]) {
    const buf = W[key]; if (!buf.pos.length) continue;
    const mat = new THREE.MeshStandardMaterial({ map: winBase, emissiveMap: winLit, emissive: 0xffffff, emissiveIntensity: .7, roughness: .85, color: 0x4a5469, vertexColors: true });
    new THREE.TextureLoader().load(file, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); mat.map = t; mat.emissiveMap = t; mat.emissiveIntensity = key === 'band' ? .75 : .45; mat.color.setHex(0xc9cedb); mat.needsUpdate = true; });
    const walls = new THREE.Mesh(bufToGeo(buf), mat); walls.castShadow = true; walls.receiveShadow = true; scene.add(walls);
  }
  const roofMesh = new THREE.Mesh(bufToGeo(roofB), new THREE.MeshStandardMaterial({ color: 0x2a3142, roughness: 1, vertexColors: true })); roofMesh.receiveShadow = true; scene.add(roofMesh);
  const trimMesh = new THREE.Mesh(bufToGeo(trimB), new THREE.MeshStandardMaterial({ color: 0x59627a, roughness: .8, vertexColors: true })); trimMesh.castShadow = true; scene.add(trimMesh);
  const barMat = new THREE.MeshStandardMaterial({ color: 0xb8bfcc, roughness: .9, vertexColors: true });
  new THREE.TextureLoader().load('assets/barrier.jpg', (t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; barMat.map = t; barMat.color.setHex(0xffffff); barMat.needsUpdate = true; });
  const barMesh = new THREE.Mesh(bufToGeo(bar), barMat); barMesh.castShadow = true; barMesh.receiveShadow = true; scene.add(barMesh);
  const contMesh = new THREE.Mesh(bufToGeo(cont), new THREE.MeshStandardMaterial({ color: 0x3f77c9, roughness: .55, metalness: .35, vertexColors: true })); contMesh.castShadow = true; contMesh.receiveShadow = true; scene.add(contMesh);
  // 컨테이너 색 변주 (버텍스 컬러에 색조)
  { const col = contMesh.geometry.getAttribute('color'); const tints = [[1, .55, .3], [.35, .6, 1], [1, .85, .35], [.6, .95, .6]]; let bi = 0; for (let i = 0; i < col.count; i++) { const k = Math.floor(i / 20); const tn = tints[k % tints.length]; col.setXYZ(i, col.getX(i) * tn[0], col.getY(i) * tn[1], col.getZ(i) * tn[2]); } col.needsUpdate = true; }

  buildInstances();
  // ----- 가로등: 격자로 흩어 배치 -----
  const poleGeo = new THREE.CylinderGeometry(.09, .13, 7, 8), armGeo = new THREE.BoxGeometry(2.2, .12, .12), lampGeo = new THREE.BoxGeometry(.8, .16, .4);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x4a5566, roughness: .6, metalness: .4 }), lampMat = new THREE.MeshStandardMaterial({ color: 0xfff1c0, emissive: 0xffe0a0, emissiveIntensity: 2.4 });
  const lampPos = []; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const x = i * 50 + (r() - .5) * 10, z = j * 50 + (r() - .5) * 10; if (obstacles.some((o) => x > o.x0 - 2 && x < o.x1 + 2 && z > o.z0 - 2 && z < o.z1 + 2)) continue; if (Math.hypot(x, z) < 14) continue; lampPos.push([x, z]); }
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampPos.length), arms = new THREE.InstancedMesh(armGeo, poleMat, lampPos.length), lamps = new THREE.InstancedMesh(lampGeo, lampMat, lampPos.length);
  const glowMat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffd9a0, transparent: true, opacity: .5, depthWrite: false }); const one = new THREE.Vector3(1, 1, 1), q0 = new THREE.Quaternion();
  lampPos.forEach(([x, z], i) => { m4.compose(new THREE.Vector3(x, 3.5, z), q0, one); poles.setMatrixAt(i, m4); m4.compose(new THREE.Vector3(x - 1.0, 6.9, z), q0, one); arms.setMatrixAt(i, m4); m4.compose(new THREE.Vector3(x - 2.0, 6.82, z), q0, one); lamps.setMatrixAt(i, m4); const gl = new THREE.Sprite(glowMat); gl.scale.set(6, 6, 1); gl.position.set(x - 2, 6.6, z); scene.add(gl); boxes.push({ x0: x - .35, x1: x + .35, z0: z - .35, z1: z + .35 }); });
  scene.add(poles, arms, lamps);

  // ----- 차기스 PRO 매장 3곳 -----
  for (const sp of SHOP_SPOTS) buildShop(sp);
  buildMinimapBase();
}
function buildShop(sp) {
  const half = VEH.shop.w / 2, grp = new THREE.Group(); const cx = sp.x, cz = sp.z; let rotY, nx = 0, nz = 0;
  if (sp.face === 'E') { rotY = Math.PI / 2; nx = 1; } else if (sp.face === 'W') { rotY = -Math.PI / 2; nx = -1; } else if (sp.face === 'N') { rotY = Math.PI; nz = -1; } else { rotY = 0; nz = 1; }
  const b = cloneTinted('shop', null); b.rotation.y = rotY; b.position.set(cx, 0, cz); grp.add(b);
  boxes.push({ x0: cx - half, x1: cx + half, z0: cz - half, z1: cz + half }); obstacles.push({ x0: cx - half, x1: cx + half, z0: cz - half, z1: cz + half, h: 9, kind: 'shop' });
  // 정비 구역(파란 패드): 매장 정면 앞 광장
  const padCX = cx + nx * (half + 9), padCZ = cz + nz * (half + 9), padW = nx ? 12 : 16, padD = nx ? 16 : 12;
  const padTex = textTexture([{ text: '정비 구역', size: 150, y: 150, color: '#ffffff' }, { text: '차기스 PRO · 덴트 복원 + 주유', size: 72, y: 290, color: '#b8e9ff' }], { w: 1024, h: 420, bg: 'rgba(20,117,203,.78)', border: '#5cb7f9' });
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(padW, padD), new THREE.MeshBasicMaterial({ map: padTex, transparent: true, depthWrite: false })); pad.rotation.x = -Math.PI / 2; pad.rotation.z = nx ? -Math.PI / 2 * nx : (nz > 0 ? Math.PI : 0); pad.position.set(padCX, .04, padCZ); grp.add(pad);
  const ring = new THREE.Mesh(new THREE.RingGeometry(8.2, 9, 48), new THREE.MeshBasicMaterial({ color: 0x5cb7f9, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false })); ring.rotation.x = -Math.PI / 2; ring.position.set(padCX, .05, padCZ); grp.add(ring);
  const light = new THREE.PointLight(0xbfe6ff, 160, 40, 2); light.position.set(cx + nx * (half + 1), 6, cz + nz * (half + 1)); grp.add(light);
  const beacon = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0x5cb7f9, transparent: true, opacity: .9, depthWrite: false })); beacon.scale.set(5, 5, 1); beacon.position.set(padCX, 7, padCZ); grp.add(beacon);
  const labOpen = textTexture([{ text: '🔧 차기스 PRO', size: 120, y: 110, color: '#ffffff' }, { text: 'OPEN · 복원+주유', size: 104, y: 262, color: '#ffd34a' }], { w: 1024, h: 380, bg: 'rgba(10,27,56,.85)', border: '#18a8f1' });
  const labCool = textTexture([{ text: '🔧 차기스 PRO', size: 120, y: 110, color: '#c9d2e0' }, { text: '준비 중…', size: 104, y: 262, color: '#8fa3bd' }], { w: 1024, h: 380, bg: 'rgba(30,34,46,.85)', border: '#55606f' });
  const lab = new THREE.Sprite(new THREE.SpriteMaterial({ map: labOpen, transparent: true, depthWrite: false })); lab.scale.set(10, 3.7, 1); lab.position.set(padCX, 10.5, padCZ); grp.add(lab);
  scene.add(grp);
  shops.push({ x: padCX, z: padCZ, w: padW, d: padD, cool: 0, ring, beacon, lab, labOpen, labCool, pad, grp, bx: cx, bz: cz });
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
  if (fwd === 'x-') inner.rotation.y = -Math.PI / 2; else along = size.z;   // 'z+'(매장): 회전 없음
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
function spawnCiv() {
  const type = rng() < .25 ? 'truck' : 'traffic'; let x = 0, z = 0; for (let k = 0; k < 100; k++) { x = (rng() * 2 - 1) * (HALF - 8); z = (rng() * 2 - 1) * (HALF - 8); if (freeSpot(x, z, 4) && Math.hypot(x - G.car.x, z - G.car.z) > 25) break; }
  const c = { kind: 'civ', type, x, z, a: rng() * TAU, v: 0, steer: 0, stuck: 0, rev: 0, vmax: 8 + rng() * 4, tx: x, tz: z, retarget: 0, mesh: makeCar(type, type === 'traffic' ? TINTS[(rng() * TINTS.length) | 0] : 0xf4f4f4), len: VEH[type].len, w: VEH[type].w };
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
      c.stun -= dt; if (c.stun > .6) integrate(c, dt, 0, 0, true, 0); else { c.v = Math.max(-7, c.v - 12 * dt); const [fx, fz] = fwdOf(c.a); c.x += fx * c.v * dt; c.z += fz * c.v * dt; }
      collideBoxes(c, c.len); if (c.stun <= 0) { c.circle = 1.6 + rng() * .8; c.cside = rng() < .5 ? -1 : 1; } return; }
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
  } else { // 시민차: 빈 지점으로 느긋하게 이동
    vmax = c.vmax; c.retarget -= dt;
    if (c.retarget <= 0 || Math.hypot(c.tx - c.x, c.tz - c.z) < 8) { c.retarget = 6 + rng() * 6; for (let k = 0; k < 30; k++) { const x = (rng() * 2 - 1) * (HALF - 10), z = (rng() * 2 - 1) * (HALF - 10); if (freeSpot(x, z, 4)) { c.tx = x; c.tz = z; break; } } }
    tx = c.tx; tz = c.tz;
  }
  const st = aiSteer(c, tx, tz);
  const turnSlow = isChaser ? (1 - .3 * clamp(Math.abs(st.diff) / 1.4, 0, 1)) : (1 - .55 * clamp(Math.abs(st.diff) / 1.2, 0, 1));
  integrate(c, dt, accel, vmax * turnSlow * st.slow, false, st.steer);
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
  g.strokeStyle = '#ff9a4a'; g.lineWidth = 2; g.strokeRect(1, 1, 234, 234);
  for (const o of obstacles) { const x = (o.x0 + HALF) * s, y = (o.z0 + HALF) * s, w = (o.x1 - o.x0) * s, h = (o.z1 - o.z0) * s; g.fillStyle = o.kind === 'shop' ? '#1f4f85' : o.kind === 'barrier' ? '#6b6f7c' : o.kind === 'box' ? '#4f6a9c' : '#3a4661'; g.fillRect(x, y, Math.max(2, w), Math.max(2, h)); }
  miniBase = c;
}
function drawMinimap() {
  const g = mini, s = 236 / L; g.clearRect(0, 0, 236, 236); g.drawImage(miniBase, 0, 0);
  const P = (x, z) => [(x + HALF) * s, (z + HALF) * s];
  for (const sh of shops) { const [x, y] = P(sh.x, sh.z); g.fillStyle = sh.cool > 0 ? '#5a6478' : '#5cb7f9'; g.beginPath(); g.arc(x, y, 7, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.font = 'bold 10px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('🔧', x, y + 1); }
  for (const c of civs) { const [x, y] = P(c.x, c.z); g.fillStyle = '#8891a6'; g.beginPath(); g.arc(x, y, 2.2, 0, TAU); g.fill(); }
  for (const c of chasers) { const [x, y] = P(c.x, c.z); g.fillStyle = '#ff3b2a'; g.beginPath(); g.arc(x, y, 4, 0, TAU); g.fill(); }
  const [px, py] = P(G.car.x, G.car.z); g.save(); g.translate(px, py); g.rotate(-G.car.a); g.fillStyle = '#5cb7f9'; g.beginPath(); g.moveTo(0, -8); g.lineTo(6, 6); g.lineTo(0, 3); g.lineTo(-6, 6); g.closePath(); g.fill(); g.restore();
}
const _v3 = new THREE.Vector3();
function updateShopArrow() {
  if (G.mode !== 'run' || G.pit) { hud.shopArrow.hidden = true; return; }
  let best = null, bd = 1e9; for (const sh of shops) { const d = Math.hypot(sh.x - G.car.x, sh.z - G.car.z); if (d < bd) { bd = d; best = sh; } }
  if (!best) return; hud.shopArrow.hidden = false; hud.shopDist.textContent = Math.round(bd) + 'm'; hud.shopArrowIn.classList.toggle('cool', best.cool > 0);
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
  G.car.x = 0; G.car.z = 0; G.car.a = 0; G.car.v = 0;
  for (const sh of shops) { sh.cool = 0; paintShop(sh); }
  for (let i = 0; i < 5; i++) spawnCiv();
  hud.pit.hidden = true; hud.warn.hidden = true; hud.shopArrow.hidden = true; input.left = input.right = input.brake = false;
}
function paintShop(sh) { const open = sh.cool <= 0; sh.ring.material.color.setHex(open ? 0x5cb7f9 : 0x55606f); sh.beacon.material.color.setHex(open ? 0x5cb7f9 : 0x55606f); sh.pad.material.opacity = open ? 1 : .35; sh.lab.material.map = open ? sh.labOpen : sh.labCool; sh.lab.material.needsUpdate = true; }
const input = { left: false, right: false, brake: false };
let camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), heroYaw = 0, lastDanger = 0;

function step(dt) {
  if (!(G.mode === 'run' || G.mode === 'count' || G.mode === 'dead')) return;
  const car = G.car;
  // ----- 플레이어 -----
  const steer = (input.left ? -1 : 0) + (input.right ? 1 : 0);
  if (G.mode === 'run' && !G.pit) {
    integrate(car, dt, 11, vmaxPlayer(), input.brake, steer);
    G.fuel -= dt * (0.32 + 1.1 * clamp(Math.abs(car.v) / vmaxPlayer(), 0, 1));   // 가득 ≈ 70초
    G.t += dt; G.dist += Math.abs(car.v) * dt; G.kmhMax = Math.max(G.kmhMax, kmhOf(car.v));
    // 벽/차에 막혀 멈춰 있으면 후진 힌트
    if (Math.abs(car.v) < 1.5 && !input.brake) { G.stuckT += dt; if (G.stuckT > 2 && G.t - G.stuckHint > 10) { G.stuckHint = G.t; toast(IS_TOUCH ? '🔄 막혔나요? BRAKE를 길게 누르면 후진!' : '🔄 막혔나요? Space(↓)를 길게 누르면 후진!', '#ffd34a'); } } else G.stuckT = 0;
    const Lv = 1 + Math.floor(G.t / 25); if (Lv > G.level) { G.level = Lv; Snd.level(); banner('LEVEL ' + Lv, '검은 차들이 더 빨라집니다'); }
    if (chasers.length < chaserTarget()) { spawnChaser(); toast('🚨 검은 차 +1', '#ff8a70'); }
  } else if (G.mode === 'count') { car.v = 0; }
  else if (G.mode === 'dead') { integrate(car, dt, 0, 0, true, 0); G.dead += dt; if (G.dead > 1.9) gameOver(); }
  // 벽/장애물: 법선 속도 11m/s↑로 박으면 2~7% 손상 — 긁히는 건 속도만 깎임
  if (G.pit) updatePit(dt); else collideBoxes(car, VEH.hero.len, (impact, px, pz) => { if (G.mode !== 'run') return; if (impact > 11) { G.dmg = Math.min(100, G.dmg + clamp((impact - 9) * .5, 2, 7)); if (window.__racerLog) window.__racerLog.push({ t: +G.t.toFixed(1), who: 'wall', imp: +impact.toFixed(1) }); G.shake = Math.max(G.shake, .25); Snd.hit(false); burst(px, .6, pz, 10, 0xffd34a, 4); if (navigator.vibrate) try { navigator.vibrate(30); } catch (e) {} } else if (impact > 5) { G.shake = Math.max(G.shake, .12); burst(px, .5, pz, 4, 0xffd34a, 2.5); } });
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
        const dmg = isCh ? clamp(4 + imp * .9, 8, 26) : clamp(1 + imp * .4, 2, 8);
        G.dmg = Math.min(100, G.dmg + dmg); G.hits++; G.shake = Math.max(G.shake, isCh ? .55 : .3); G.immune = isCh ? .7 : .5; if (isCh) { c.hitCool = 1.2; c.stun = 1.0; }
        if (window.__racerLog) window.__racerLog.push({ t: +G.t.toFixed(1), who: isCh ? 'chaser' : 'civ', dmg: +dmg.toFixed(1), imp: +imp.toFixed(1), v: +car.v.toFixed(1), cv: +c.v.toFixed(1) });
        Snd.hit(isCh); burst(hx, .8, hz, isCh ? 26 : 10, 0xffd34a, 7); burst(hx, .9, hz, 10, 0xff5a2a, 5);
        if (navigator.vibrate) try { navigator.vibrate(isCh ? 90 : 40); } catch (e) {}
        toast(isCh ? `💥 쾅! 검은 차 −${Math.round(dmg)}%` : `💥 접촉 −${Math.round(dmg)}%`, '#ff8a70');
      });
      car.x = me.x; car.z = me.z; car.v = me.v;
    }
  }
  // 수리 매장 진입 판정
  if (G.mode === 'run' && !G.pit) for (const sh of shops) { if (Math.abs(car.x - sh.x) < sh.w / 2 && Math.abs(car.z - sh.z) < sh.d / 2) { if (sh.cool <= 0) enterPit(sh); } }
  for (const sh of shops) if (sh.cool > 0) { sh.cool -= dt; if (sh.cool <= 0) { sh.cool = 0; paintShop(sh); } }
  // 고장 / 연료 소진
  if (G.mode === 'run' && !G.pit) {
    if (G.dmg >= 100) { G.mode = 'dead'; G.dead = 0; G.deadWhy = 'dmg'; Snd.breakdown(); banner('💥 고장!', '내구도 0% — 차가 멈췄습니다'); }
    else if (G.fuel <= 0) { G.fuel = 0; G.mode = 'dead'; G.dead = 0; G.deadWhy = 'fuel'; Snd.breakdown(); banner('⛽ 연료 소진!', '차기스 PRO에서 주유했어야…'); }
  }
  // 연기
  const hp = 100 - G.dmg, smoke = G.mode === 'dead' ? 1.4 : (hp <= 55 ? (55 - hp) / 55 : 0);
  if (smoke > 0 && Math.random() < smoke * .9) { const [fx, fz] = fwdOf(car.a); spawnParticle(car.x + fx * 1.6, 1.05, car.z + fz * 1.6, (Math.random() - .5) * 1.2, 1.5 + Math.random() * 2, (Math.random() - .5) * 1.2, .9 + Math.random() * .6, hp <= 15 || G.mode === 'dead' ? 0x3a3a3a : 0x8a8a8a, .5); }
  updateParticles(dt);
  // 경고음
  if (G.mode === 'run' && !G.pit && (hp <= 33 || G.fuel <= 25)) { G.warnBeep -= dt; if (G.warnBeep <= 0) { G.warnBeep = 1.6; Snd.warn(); } }
  // 카운트다운
  if (G.mode === 'count') { G.count -= dt * 1.1; const n = Math.ceil(G.count); if (n !== G.lastBeep && n > 0) { G.lastBeep = n; Snd.beep(false); const el = $('#count'); el.textContent = n; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
    if (G.count <= 0) { G.mode = 'run'; Snd.beep(true); Snd.runStart(); const el = $('#count'); el.textContent = 'GO!'; el.classList.add('go'); setTimeout(() => { el.hidden = true; el.classList.remove('go'); }, 700); hud.hint.classList.add('fade'); } }

  // ----- 메시 갱신 -----
  hero.position.set(car.x, 0, car.z); hero.rotation.y = car.a; hero.rotation.z = lerp(hero.rotation.z, -steer * clamp(Math.abs(car.v) / 30, 0, 1) * .05, Math.min(1, dt * 8));
  for (const c of all) { c.mesh.position.set(c.x, 0, c.z); c.mesh.rotation.y = c.a; }
  for (const sh of shops) { sh.beacon.material.opacity = sh.cool > 0 ? .4 : .6 + .4 * Math.sin(performance.now() / 180); }
  // ----- 카메라 -----
  const [fx, fz] = fwdOf(car.a); const sp = clamp(Math.abs(car.v) / 36, 0, 1);
  const back = 9.4 + sp * 1.6, up = 4.3 + sp * .5;
  let bk = back, upp = up; for (let it = 0; it < 6; it++) { const cx = car.x - fx * bk, cz = car.z - fz * bk; let inside = false; for (const b of boxes) { if (cx > b.x0 - .6 && cx < b.x1 + .6 && cz > b.z0 - .6 && cz < b.z1 + .6) { inside = true; break; } } if (!inside) break; bk *= .72; upp += .5; }
  const tgt = _v3.set(car.x - fx * bk, upp, car.z - fz * bk);
  const k = 1 - Math.pow(.0025, dt); camPos.lerp(tgt, k);
  const look = new THREE.Vector3(car.x + fx * 7, 1.0, car.z + fz * 7); camLook.lerp(look, Math.min(1, dt * 6));
  const shake = G.shake > 0 ? G.shake : 0; if (G.shake > 0) G.shake -= dt;
  camera.position.set(camPos.x + (Math.random() - .5) * shake * .5, camPos.y + (Math.random() - .5) * shake * .35, camPos.z + (Math.random() - .5) * shake * .5);
  camera.lookAt(camLook); camera.fov += ((60 + sp * 16) - camera.fov) * Math.min(1, dt * 3); camera.updateProjectionMatrix();
  skyDome.position.x = camera.position.x; skyDome.position.z = camera.position.z;
  moon.position.set(car.x - 25, 40, car.z + 18); moon.target.position.set(car.x, 0, car.z);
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
    if (k >= 1) { p.phase = 'go'; p.t = 0; G.dmg = 0; G.fuel = 100; p.sh.cool = 35; paintShop(p.sh); Snd.pitDone(); hud.pitTitle.textContent = '✨ 새 차처럼! 출발!'; toast('✨ 복원 + 주유 완료!', '#ffd34a'); } }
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
    if (!window.__racerFreeCam) { camera.position.set(car.x + Math.sin(a) * r, 3.2 + Math.sin(a * .7) * .4, car.z + Math.cos(a) * r); camera.lookAt(car.x, .9, car.z); camera.fov += (50 - camera.fov) * .05; camera.updateProjectionMatrix(); }
    for (const c of civs) driveAI(c, dt, false); for (const c of civs) { c.mesh.position.set(c.x, 0, c.z); c.mesh.rotation.y = c.a; }
    updateParticles(dt); skyDome.position.x = camera.position.x; skyDome.position.z = camera.position.z; moon.position.set(car.x - 25, 40, car.z + 18); moon.target.position.set(car.x, 0, car.z);
  } else if (G.mode === 'paused') { /* 정지 */ }
  else { const sub = window.__racerSub || 1; for (let i = 0; i < sub; i++) step(dt); }
  renderer.render(scene, camera);
}

/* ============================================================
   입력
   ============================================================ */
function bindControls() {
  const keys = { ArrowLeft: 'left', a: 'left', A: 'left', ArrowRight: 'right', d: 'right', D: 'right', ArrowDown: 'brake', s: 'brake', S: 'brake', ' ': 'brake' };
  addEventListener('keydown', (e) => { if (keys[e.key]) { input[keys[e.key]] = true; e.preventDefault(); } else if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') { if (G.mode === 'run' || G.mode === 'count') pause(); else if (G.mode === 'paused') resume(); } else if (e.key === 'Enter' && (G.mode === 'idle' || G.mode === 'over') && !$('#start').hidden) startRun(); });
  addEventListener('keyup', (e) => { if (keys[e.key]) input[keys[e.key]] = false; });
  const hold = (id, k) => { const b = $(id); const on = (e) => { e.preventDefault(); input[k] = true; b.classList.add('on'); }; const off = () => { input[k] = false; b.classList.remove('on'); }; b.addEventListener('pointerdown', on); ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'].forEach((ev) => b.addEventListener(ev, off)); b.addEventListener('contextmenu', (e) => e.preventDefault()); };
  hold('#padL', 'left'); hold('#padR', 'right'); hold('#padB', 'brake');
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
  $('#ruleCtl').textContent = IS_TOUCH ? '◀ ▶ 버튼(또는 화면 좌⁠·⁠우 누르기)으로 조향, 가속은 자동, BRAKE로 감속·후진' : '← → 로 조향, 가속은 자동. ↓ 또는 Space 브레이크(멈춘 뒤 계속 누르면 후진)';
  hud.hint.textContent = IS_TOUCH ? '화면 좌⁠·⁠우를 누르고 있으면 조향 · 파란 정비 구역에 들어가면 복원+주유' : '← → 조향 · Space 브레이크 · 파란 정비 구역에 들어가면 복원+주유';
  $('#loading').classList.add('done'); setTimeout(() => $('#loading').remove(), 600);
  show('#start'); paintBest(); Hall.load(); loop();
  document.addEventListener('pointerdown', function once() { if (G.mode === 'idle') Snd.menu(); document.removeEventListener('pointerdown', once); });
}
window.__racer = { get camera() { return camera; }, get scene() { return scene; }, get renderer() { return renderer; }, get G() { return G; }, get chasers() { return chasers; }, get civs() { return civs; }, get shops() { return shops; }, get obstacles() { return obstacles; }, input, startRun: () => startRun(), spawnChaser: () => spawnChaser(), aiSteer, blockedAt, freeSpot, HALF, L };
boot();
