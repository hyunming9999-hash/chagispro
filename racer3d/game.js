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

/* ---------------- 맵 상수 ---------------- */
const N = 7, BLOCK = 46, ROAD = 14, SIDEWALK = 2.6;
const PITCH = BLOCK + ROAD, L = N * BLOCK + (N + 1) * ROAD;      // 434m
const nodeX = (i) => -L / 2 + ROAD / 2 + i * PITCH;              // 교차로 중심 좌표 (i=0..N)
const blockMin = (b) => nodeX(b) + ROAD / 2, blockMax = (b) => nodeX(b + 1) - ROAD / 2;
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
/* 추격차 최고 속도 배율: LV1 = 플레이어의 95%, 레벨마다 조금씩 ↑ (최대 1.15배) */
const chaserFactor = () => Math.min(1.15, 0.95 + 0.03 * (G.level - 1));
/* 동시에 돌아다니는 검은 차 수: 1대로 시작, 20초에 2대, 이후 35초마다 +1 (최대 6대) */
const chaserTarget = () => Math.min(6, 1 + Math.floor((G.t + 15) / 35));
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
  scene = new THREE.Scene(); scene.fog = new THREE.Fog(0x120f26, 70, 260);
  camera = new THREE.PerspectiveCamera(62, 1, 0.3, 900);
  clock = new THREE.Clock();
  hemi = new THREE.HemisphereLight(0x6a7fcc, 0x241a2e, 0.95); scene.add(hemi);
  moon = new THREE.DirectionalLight(0xaebfff, 1.1); moon.castShadow = true; moon.shadow.mapSize.set(1536, 1536); moon.shadow.bias = -0.0006; moon.shadow.normalBias = 0.03;
  const sc = moon.shadow.camera; sc.left = -30; sc.right = 30; sc.top = 30; sc.bottom = -30; sc.near = 1; sc.far = 120;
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
/* 도로 타일: 14m × 14m, 세로 방향 주행, 가운데 점선 + 가장자리 실선 */
function roadTexture(m) { return canvasTex(512, 512, (g, w, h) => { asphalt(g, w, h); const px = w / ROAD; g.fillStyle = '#e8c86a'; g.fillRect(w / 2 - 4, 0, 8, h * .42); g.fillStyle = '#dfe6ee'; g.fillRect(.55 * px, 0, 6, h); g.fillRect(w - .55 * px - 6, 0, 6, h); g.fillStyle = 'rgba(0,0,0,.12)'; for (const lx of [3.5, 10.5]) { g.fillRect((lx - .9) * px, 0, 20, h); g.fillRect((lx + .9) * px - 20, 0, 20, h); } }); }
function crossTexture() { return canvasTex(512, 512, (g, w, h) => { asphalt(g, w, h); g.fillStyle = 'rgba(255,255,255,.75)'; for (let i = 0; i < 6; i++) { g.fillRect(40 + i * 28, 4, 16, 60); g.fillRect(40 + i * 28, h - 64, 16, 60); g.fillRect(4, 40 + i * 28, 60, 16); g.fillRect(w - 64, 40 + i * 28, 60, 16); } }); }
function sidewalkTexture() { return canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#3a3f4d'; g.fillRect(0, 0, w, h); g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 3; for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(i * 64, 0); g.lineTo(i * 64, h); g.stroke(); g.beginPath(); g.moveTo(0, i * 64); g.lineTo(w, i * 64); g.stroke(); } for (let i = 0; i < 600; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * .05})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); } }); }
/* 창문 타일: 12m × 12m, 4×4 창, 일부만 불 켜짐 */
function windowTexture(lit) { return canvasTex(1024, 1024, (g, w, h) => { g.fillStyle = lit ? '#000' : '#2a3042'; g.fillRect(0, 0, w, h); if (!lit) { for (let i = 0; i < 3000; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * .05})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); } }
  const cell = w / 4; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const on = Math.random() < .55; const x = i * cell + cell * .22, y = j * cell + cell * .2, ww = cell * .56, hh = cell * .5; if (lit) { g.fillStyle = on ? ['#d9a65a', '#e8c38a', '#8fb4d9', '#d9a86a'][(Math.random() * 4) | 0] : '#000000'; } else { g.fillStyle = on ? '#3d4760' : '#141a28'; } g.fillRect(x, y, ww, hh); if (lit && on) { g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(x, y + hh * .5, ww, 3); g.fillRect(x + ww * .5, y, 3, hh); } } }); }
function glowTexture() { if (glowTexture.t) return glowTexture.t; return glowTexture.t = canvasTex(128, 128, (g) => { const gr = g.createRadialGradient(64, 64, 2, 64, 64, 62); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.35, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }, { wrap: false }); }
function textTexture(lines, opt = {}) { return canvasTex(opt.w || 1024, opt.h || 384, (g, W, H) => { g.fillStyle = opt.bg || '#0a1b38'; roundRect(g, 0, 0, W, H, 40); g.fill(); if (opt.border) { g.lineWidth = 14; g.strokeStyle = opt.border; roundRect(g, 7, 7, W - 14, H - 14, 36); g.stroke(); } g.textAlign = 'center'; g.textBaseline = 'middle'; lines.forEach((ln) => { g.font = `${ln.weight || 'bold'} ${ln.size || 120}px "Black Han Sans","Noto Sans KR","Apple SD Gothic Neo","Malgun Gothic",sans-serif`; g.fillStyle = ln.color || '#fff'; g.fillText(ln.text, W / 2 + (ln.dx || 0), ln.y); }); }, { wrap: false }); }
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

/* ============================================================
   도시 생성
   ============================================================ */
function mkWallBuf() { return { pos: [], uv: [], n: [], idx: [] }; }
/* 수직 사각형 벽면: (ax,az)->(bx,bz), 높이 y0~y1, uv u0~u1 / v0~v1 */
function pushQuad(B, ax, az, bx, bz, nx, nz, y0, y1, u0, u1, v0, v1) {
  const base = B.pos.length / 3;
  B.pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az); for (let k = 0; k < 4; k++) B.n.push(nx, 0, nz);
  B.uv.push(u0, v0, u1, v0, u1, v1, u0, v1); B.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}
const SHOP_SPOTS = [{ b: [1, 1], side: 'E' }, { b: [5, 4], side: 'W' }, { b: [2, 5], side: 'N' }];
function buildCity() {
  const r = makeRng(20261203);
  // 바닥(보도/블록)
  const swTex = sidewalkTexture(); swTex.repeat.set(L / 4, L / 4);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(L + 400, L + 400), new THREE.MeshStandardMaterial({ map: swTex, roughness: 1, color: 0xb9bfd0 })); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  // 도로 (세로/가로 16줄) + 교차로
  const rt = roadTexture(); rt.repeat.set(1, L / ROAD);
  const roadMat = new THREE.MeshStandardMaterial({ map: rt, roughness: .6, metalness: .06, polygonOffset: true, polygonOffsetFactor: -1 });
  for (let i = 0; i <= N; i++) {
    const v = new THREE.Mesh(new THREE.PlaneGeometry(ROAD, L), roadMat); v.rotation.x = -Math.PI / 2; v.position.set(nodeX(i), .012, 0); v.receiveShadow = true; scene.add(v);
    const hz = new THREE.Mesh(new THREE.PlaneGeometry(ROAD, L), roadMat); hz.rotation.set(-Math.PI / 2, 0, Math.PI / 2); hz.position.set(0, .012, nodeX(i)); hz.receiveShadow = true; scene.add(hz);
  }
  const ct = crossTexture(); const crossMat = new THREE.MeshStandardMaterial({ map: ct, roughness: .6, metalness: .06, polygonOffset: true, polygonOffsetFactor: -2 });
  const crossGeo = new THREE.PlaneGeometry(ROAD, ROAD); const crosses = new THREE.InstancedMesh(crossGeo, crossMat, (N + 1) * (N + 1)); const m4 = new THREE.Matrix4(), q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)); let ci = 0;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) { m4.compose(new THREE.Vector3(nodeX(i), .02, nodeX(j)), q, new THREE.Vector3(1, 1, 1)); crosses.setMatrixAt(ci++, m4); }
  crosses.receiveShadow = true; scene.add(crosses);
  // 경계 벽 (안 보이는 충돌 + 낮은 난간)
  const E = L / 2 + 1; boxes.push({ x0: -E - 20, x1: -E, z0: -E - 20, z1: E + 20 }, { x0: E, x1: E + 20, z0: -E - 20, z1: E + 20 }, { x0: -E - 20, x1: E + 20, z0: -E - 20, z1: -E }, { x0: -E - 20, x1: E + 20, z0: E, z1: E + 20 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0x9aa6b8, roughness: .5, metalness: .6, emissive: 0x18a8f1, emissiveIntensity: .35 });
  for (const [x, z, w, d] of [[-E, 0, .4, L + 2], [E, 0, .4, L + 2], [0, -E, L + 2, .4], [0, E, L + 2, .4]]) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 1.1, d), railMat); m.position.set(x, .55, z); scene.add(m); }

  // 건물: 1층 상가 띠(0~8m, 네온 상점 텍스처) + 상층 파사드 2종(Higgsfield 제작 텍스처). 지오메트리는 재질별로 합침
  const BAND = 8, FACADE_TILE = 12;
  const W = { band: mkWallBuf(), a: mkWallBuf(), b: mkWallBuf() }; const roofPos = [], roofIdx = [];
  const shopBlocks = new Set(SHOP_SPOTS.map((s) => s.b.join(',')));
  const parkBlocks = new Set(['3,3', '0,6', '6,0', '4,1']);
  const addBuilding = (x0, z0, x1, z1, h) => {
    boxes.push({ x0, x1, z0, z1 });
    const style = r() < .5 ? 'a' : 'b', hasBand = h > BAND + 2;
    const faces = [[x0, z0, x1, z0, 0, -1], [x1, z0, x1, z1, 1, 0], [x1, z1, x0, z1, 0, 1], [x0, z1, x0, z0, -1, 0]]; // (ax,az)->(bx,bz) 바깥 법선
    for (const [ax, az, bx, bz, nx, nz] of faces) {
      const len = Math.hypot(bx - ax, bz - az), u0 = (ax + az) * .37;
      if (hasBand) { pushQuad(W.band, ax, az, bx, bz, nx, nz, 0, BAND, u0 / FACADE_TILE, (u0 + len) / FACADE_TILE, 0, 1); pushQuad(W[style], ax, az, bx, bz, nx, nz, BAND, h, u0 / FACADE_TILE, (u0 + len) / FACADE_TILE, 0, (h - BAND) / FACADE_TILE); }
      else pushQuad(W[style], ax, az, bx, bz, nx, nz, 0, h, u0 / FACADE_TILE, (u0 + len) / FACADE_TILE, 0, h / FACADE_TILE);
    }
    const rb = roofPos.length / 3; roofPos.push(x0, h, z0, x1, h, z0, x1, h, z1, x0, h, z1); roofIdx.push(rb, rb + 2, rb + 1, rb, rb + 3, rb + 2);
  };
  for (let bi = 0; bi < N; bi++) for (let bj = 0; bj < N; bj++) {
    const key = bi + ',' + bj; if (shopBlocks.has(key) || parkBlocks.has(key)) continue;
    const x0 = blockMin(bi) + SIDEWALK, x1 = blockMax(bi) - SIDEWALK, z0 = blockMin(bj) + SIDEWALK, z1 = blockMax(bj) - SIDEWALK;
    const split = r() < .6, tall = r() < .3;
    if (split) { const alongX = r() < .5, cut = .35 + r() * .3; const gap = 3;
      if (alongX) { const xm = lerp(x0, x1, cut); addBuilding(x0, z0, xm - gap / 2, z1, 8 + r() * (tall ? 42 : 20)); addBuilding(xm + gap / 2, z0, x1, z1, 8 + r() * (tall ? 42 : 20)); }
      else { const zm = lerp(z0, z1, cut); addBuilding(x0, z0, x1, zm - gap / 2, 8 + r() * (tall ? 42 : 20)); addBuilding(x0, zm + gap / 2, x1, z1, 8 + r() * (tall ? 42 : 20)); } }
    else { const inset = r() * 6; addBuilding(x0 + inset, z0 + inset, x1 - inset, z1 - inset, 10 + r() * (tall ? 48 : 22)); }
  }
  const winLit = windowTexture(true), winBase = windowTexture(false);
  for (const [key, file] of [['band', 'assets/shops.jpg'], ['a', 'assets/facade_a.jpg'], ['b', 'assets/facade_b.jpg']]) {
    const buf = W[key]; if (!buf.pos.length) continue;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.n, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uv, 2)); geo.setIndex(buf.idx);
    const mat = new THREE.MeshStandardMaterial({ map: winBase, emissiveMap: winLit, emissive: 0xffffff, emissiveIntensity: .85, roughness: .85, color: 0x4a5469 });
    new THREE.TextureLoader().load(file, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); mat.map = t; mat.emissiveMap = t; mat.emissiveIntensity = key === 'band' ? .9 : .7; mat.color.setHex(0xaeb3c4); mat.needsUpdate = true; });
    const walls = new THREE.Mesh(geo, mat); walls.castShadow = true; walls.receiveShadow = true; scene.add(walls);
  }
  const roofGeo = new THREE.BufferGeometry(); roofGeo.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3)); roofGeo.setIndex(roofIdx); roofGeo.computeVertexNormals();
  scene.add(new THREE.Mesh(roofGeo, new THREE.MeshStandardMaterial({ color: 0x1b2030, roughness: 1 })));

  // 공원 블록: 잔디 + 나무
  const grassMat = new THREE.MeshStandardMaterial({ color: 0x1f4a33, roughness: 1 }), treeMat = new THREE.MeshStandardMaterial({ color: 0x1e5a3a, roughness: .9 }), trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3426 });
  const coneGeo = new THREE.ConeGeometry(2.4, 6, 7), trunkGeo = new THREE.CylinderGeometry(.3, .4, 2.2, 6);
  for (const key of parkBlocks) { const [bi, bj] = key.split(',').map(Number); const x0 = blockMin(bi) + SIDEWALK, x1 = blockMax(bi) - SIDEWALK, z0 = blockMin(bj) + SIDEWALK, z1 = blockMax(bj) - SIDEWALK;
    const g = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), grassMat); g.rotation.x = -Math.PI / 2; g.position.set((x0 + x1) / 2, .03, (z0 + z1) / 2); g.receiveShadow = true; scene.add(g);
    for (let k = 0; k < 7; k++) { const t = new THREE.Group(); const c1 = new THREE.Mesh(coneGeo, treeMat); c1.position.y = 4.4; c1.castShadow = true; const c2 = new THREE.Mesh(coneGeo, treeMat); c2.position.y = 6.8; c2.scale.setScalar(.7); const tr = new THREE.Mesh(trunkGeo, trunkMat); tr.position.y = 1.1; t.add(c1, c2, tr); const s = .8 + r() * .6; t.scale.setScalar(s); const tx = lerp(x0 + 4, x1 - 4, r()), tz = lerp(z0 + 4, z1 - 4, r()); t.position.set(tx, 0, tz); scene.add(t); boxes.push({ x0: tx - .6, x1: tx + .6, z0: tz - .6, z1: tz + .6 }); } }

  // 가로등 (교차로 모서리마다 하나)
  const poleGeo = new THREE.CylinderGeometry(.09, .13, 7, 8), armGeo = new THREE.BoxGeometry(2.2, .12, .12), lampGeo = new THREE.BoxGeometry(.8, .16, .4);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x4a5566, roughness: .6, metalness: .4 }), lampMat = new THREE.MeshStandardMaterial({ color: 0xfff1c0, emissive: 0xffe0a0, emissiveIntensity: 2.4 });
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, (N + 1) * (N + 1)), arms = new THREE.InstancedMesh(armGeo, poleMat, (N + 1) * (N + 1)), lamps = new THREE.InstancedMesh(lampGeo, lampMat, (N + 1) * (N + 1));
  const glowMat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffd9a0, transparent: true, opacity: .5, depthWrite: false }); let pi = 0;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) { const x = nodeX(i) + ROAD / 2 + 1.2, z = nodeX(j) + ROAD / 2 + 1.2;
    const px = Math.min(x, L / 2 - 1), pz = Math.min(z, L / 2 - 1);
    m4.compose(new THREE.Vector3(px, 3.5, pz), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)); poles.setMatrixAt(pi, m4);
    m4.compose(new THREE.Vector3(px - 1.0, 6.9, pz), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)); arms.setMatrixAt(pi, m4);
    m4.compose(new THREE.Vector3(px - 2.0, 6.82, pz), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)); lamps.setMatrixAt(pi, m4);
    const gl = new THREE.Sprite(glowMat); gl.scale.set(6, 6, 1); gl.position.set(px - 2, 6.6, pz); scene.add(gl); pi++; }
  scene.add(poles, arms, lamps);

  // 차기스 PRO 매장 3곳
  for (const sp of SHOP_SPOTS) buildShop(sp);
  // 미니맵 바탕
  buildMinimapBase();
}
function buildShop(sp) {
  const [bi, bj] = sp.b; const x0 = blockMin(bi), x1 = blockMax(bi), z0 = blockMin(bj), z1 = blockMax(bj);
  const half = VEH.shop.w / 2, grp = new THREE.Group(); let cx, cz, rotY, padX, padZ, padW, padD, nx = 0, nz = 0;
  if (sp.side === 'E') { cx = x1 - half - 1.5; cz = (z0 + z1) / 2; rotY = Math.PI / 2; nx = 1; }
  else if (sp.side === 'W') { cx = x0 + half + 1.5; cz = (z0 + z1) / 2; rotY = -Math.PI / 2; nx = -1; }
  else if (sp.side === 'N') { cx = (x0 + x1) / 2; cz = z0 + half + 1.5; rotY = Math.PI; nz = -1; }
  else { cx = (x0 + x1) / 2; cz = z1 - half - 1.5; rotY = 0; nz = 1; }
  const b = cloneTinted('shop', null); b.rotation.y = rotY; b.position.set(cx, 0, cz); grp.add(b);
  boxes.push({ x0: cx - half, x1: cx + half, z0: cz - half, z1: cz + half });
  // 정비 구역(도로 위 파란 패드): 매장 정면 도로 쪽
  const padCX = cx + nx * (half + 1.5 + 6.2), padCZ = cz + nz * (half + 1.5 + 6.2);
  padW = nx ? 11 : 15; padD = nx ? 15 : 11;
  const padTex = textTexture([{ text: '정비 구역', size: 150, y: 150, color: '#ffffff' }, { text: '차기스 PRO · 덴트 복원 + 주유', size: 72, y: 290, color: '#b8e9ff' }], { w: 1024, h: 420, bg: 'rgba(20,117,203,.78)', border: '#5cb7f9' });
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(padW, padD), new THREE.MeshBasicMaterial({ map: padTex, transparent: true, depthWrite: false })); pad.rotation.x = -Math.PI / 2; pad.rotation.z = nx ? -Math.PI / 2 * nx : (nz > 0 ? Math.PI : 0); pad.position.set(padCX, .04, padCZ); grp.add(pad);
  const ring = new THREE.Mesh(new THREE.RingGeometry(7.6, 8.4, 48), new THREE.MeshBasicMaterial({ color: 0x5cb7f9, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false })); ring.rotation.x = -Math.PI / 2; ring.position.set(padCX, .05, padCZ); grp.add(ring);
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
function spawnChaser() {
  // 플레이어 뒤쪽 120~220m 교차로에서 등장 (없으면 가장 먼 곳)
  const [pfx, pfz] = fwdOf(G.car.a); let best = null, bs = -1e9, far = null, fd = -1;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const dx = nodeX(i) - G.car.x, dz = nodeX(j) - G.car.z, d = Math.hypot(dx, dz);
    if (d > fd) { fd = d; far = [i, j]; }
    if (d < 120 || d > 220) continue;
    const behind = -(dx * pfx + dz * pfz) / (d || 1);            // 1 = 정확히 뒤
    const s = behind * 60 - Math.abs(d - 160) * .3 + rng() * 25; if (s > bs) { bs = s; best = [i, j]; }
  }
  if (!best) best = far;
  const c = { kind: 'chaser', x: nodeX(best[0]), z: nodeX(best[1]), a: rng() * TAU, v: 0, steer: 0, path: [], repath: 0, stuck: 0, rev: 0, hitCool: 0, stun: 0, circle: 0, mesh: makeCar('chaser', models.chaser ? null : 0x111318), len: VEH.chaser.len, w: VEH.chaser.w };
  addHeadlights(c.mesh, c.len, c.w, 0xff5a4a, 0xff2a1a); chasers.push(c); return c;
}
function spawnCiv() {
  const type = rng() < .25 ? 'truck' : 'traffic'; const i = (rng() * (N + 1)) | 0, j = (rng() * (N + 1)) | 0;
  const c = { kind: 'civ', type, x: nodeX(i), z: nodeX(j), a: [0, Math.PI / 2, Math.PI, -Math.PI / 2][(rng() * 4) | 0], v: 0, steer: 0, path: [], repath: 0, stuck: 0, rev: 0, vmax: 9 + rng() * 4, mesh: makeCar(type, type === 'traffic' ? TINTS[(rng() * TINTS.length) | 0] : 0xf4f4f4), len: VEH[type].len, w: VEH[type].w };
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

/* ---------------- AI: 그래프 경로 ---------------- */
const nearestNode = (x, z) => [clamp(Math.round((x + L / 2 - ROAD / 2) / PITCH), 0, N), clamp(Math.round((z + L / 2 - ROAD / 2) / PITCH), 0, N)];
function bfsPath(from, to, r) {
  const key = (p) => p[0] * 16 + p[1]; const prev = new Map(); prev.set(key(from), null); const qd = [from];
  while (qd.length) { const cur = qd.shift(); if (cur[0] === to[0] && cur[1] === to[1]) break; const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]]; if (r) for (let i = nb.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [nb[i], nb[j]] = [nb[j], nb[i]]; }
    for (const [dx, dz] of nb) { const nx = cur[0] + dx, nz = cur[1] + dz; if (nx < 0 || nz < 0 || nx > N || nz > N) continue; const k = nx * 16 + nz; if (prev.has(k)) continue; prev.set(k, cur); qd.push([nx, nz]); } }
  const path = []; let cur = to; while (cur && key(cur) !== key(from)) { path.unshift(cur); cur = prev.get(key(cur)); } return path;
}
/* 플레이어가 향하는 다음 교차로 */
function playerTargetNode() { const [fx, fz] = fwdOf(G.car.a); return nearestNode(G.car.x + fx * 18, G.car.z + fz * 18); }
function sameCorridor(a, b) { return Math.abs(a.x - b.x) < ROAD / 2 + 2.5 || Math.abs(a.z - b.z) < ROAD / 2 + 2.5; }
function driveAI(c, dt, isChaser) {
  c.repath -= dt;
  if (c.rev > 0) { // 끼었을 때 후진
    c.rev -= dt; integrate(c, dt, 10, 0, true, -c.steer || 1); collideBoxes(c, c.len); return; }
  let tx, tz, vmax, ram = false;
  if (isChaser) {
    if (c.stun > 0) { // 들이받은 직후: 0.5초 급제동 후 잠깐 후진 (플레이어가 거리를 벌릴 틈)
      c.stun -= dt; if (c.stun > 1.1) integrate(c, dt, 0, 0, true, 0); else { c.v = Math.max(-7, c.v - 12 * dt); const [fx, fz] = fwdOf(c.a); c.x += fx * c.v * dt; c.z += fz * c.v * dt; }
      collideBoxes(c, c.len); if (c.stun <= 0) { c.circle = 3.5; c.repath = 0; } return; }
    const d = Math.hypot(G.car.x - c.x, G.car.z - c.z);
    if (c.circle > 0) { // 들이받은 뒤: 플레이어에게서 60~120m 떨어진 교차로로 크게 돌아 나감
      c.circle -= dt; if (c.circle <= 0) { c.repath = 0; c.path = []; }
      if (c.repath <= 0 || !c.path.length) { c.repath = 1.2; const from = nearestNode(c.x, c.z); let pick = null, ps = -1e9; for (let k = 0; k < 12; k++) { const n = [(rng() * (N + 1)) | 0, (rng() * (N + 1)) | 0]; const dp = Math.hypot(nodeX(n[0]) - G.car.x, nodeX(n[1]) - G.car.z), dc = Math.hypot(nodeX(n[0]) - c.x, nodeX(n[1]) - c.z); const sc = -Math.abs(dp - 90) - dc * .5; if (dc > 20 && sc > ps) { ps = sc; pick = n; } } c.path = pick ? bfsPath(from, pick, rng) : []; }
      vmax = vmaxPlayer() * .85; tx = c.path.length ? nodeX(c.path[0][0]) : c.x; tz = c.path.length ? nodeX(c.path[0][1]) : c.z + 10;
      if (c.path.length && Math.hypot(tx - c.x, tz - c.z) < 7) c.path.shift();
    } else {
    // 멀리 떨어져 있으면 더 빨리 따라붙음(고무줄), 가까우면 레벨 배율대로
    vmax = vmaxPlayer() * chaserFactor() * (d > 140 ? 1.6 : d > 90 ? 1.25 : 1);
    if (G.pit) { // 플레이어가 정비 중: 매장에서 물러나 배회
      if (c.repath <= 0 || !c.path.length) { c.repath = 1 + rng(); const from = nearestNode(c.x, c.z); let far = from, fd = -1; for (let k = 0; k < 10; k++) { const n = [(rng() * (N + 1)) | 0, (rng() * (N + 1)) | 0]; const dd = Math.hypot(nodeX(n[0]) - G.car.x, nodeX(n[1]) - G.car.z); if (dd > fd && dd > 60) { fd = dd; far = n; } } c.path = bfsPath(from, far, rng); }
      vmax *= .6; }
    if (!G.pit && d < 75 && sameCorridor(c, G.car) && G.mode === 'run') { ram = true; const [pfx, pfz] = fwdOf(G.car.a); const lead = clamp(d / 30, 0, .9); tx = G.car.x + pfx * G.car.v * lead; tz = G.car.z + pfz * G.car.v * lead; }
    else { if (!G.pit && (c.repath <= 0 || !c.path.length)) { c.repath = .6 + rng() * .3; c.path = bfsPath(nearestNode(c.x, c.z), playerTargetNode(), rng); }
      if (c.path.length >= 2) { const [fx, fz] = fwdOf(c.a); const n0 = c.path[0], n1 = c.path[1]; const behind = (nodeX(n0[0]) - c.x) * fx + (nodeX(n0[1]) - c.z) * fz < 0; const straight = Math.abs(nodeX(n1[0]) - c.x) < ROAD / 2 || Math.abs(nodeX(n1[1]) - c.z) < ROAD / 2; if (behind && straight) c.path.shift(); }
      if (!c.path.length) { tx = G.car.x; tz = G.car.z; } else { let [i, j] = c.path[0]; tx = nodeX(i); tz = nodeX(j); if (Math.hypot(tx - c.x, tz - c.z) < 7) { c.path.shift(); if (c.path.length) { [i, j] = c.path[0]; tx = nodeX(i); tz = nodeX(j); } } } }
    }
  } else {
    vmax = c.vmax;
    if (!c.path.length || c.repath <= 0) { c.repath = 99; const from = nearestNode(c.x, c.z); const to = [clamp(from[0] + ((rng() * 7) | 0) - 3, 0, N), clamp(from[1] + ((rng() * 7) | 0) - 3, 0, N)]; c.path = bfsPath(from, to, rng); if (!c.path.length) c.path = [[(rng() * (N + 1)) | 0, (rng() * (N + 1)) | 0]]; }
    let [i, j] = c.path[0]; // 우측 통행: 진행 방향 기준 오른쪽으로 3.3m
    tx = nodeX(i); tz = nodeX(j); const dx = tx - c.x, dz = tz - c.z, dd = Math.hypot(dx, dz) || 1; tx += (-dz / dd) * 3.3; tz += (dx / dd) * 3.3;
    if (dd < 7) { c.path.shift(); if (!c.path.length) c.repath = 0; }
  }
  const want = Math.atan2(-(tx - c.x), -(tz - c.z)); const diff = angNorm(want - c.a);
  const steer = clamp(-diff * 2.2, -1, 1);
  const turnSlow = isChaser && ram ? 1 : (1 - (isChaser ? .4 : .55) * clamp(Math.abs(diff) / 1.2, 0, 1));
  integrate(c, dt, isChaser ? 12 : 7, vmax * turnSlow, false, steer);
  c.steer = steer;
  const hits = collideBoxes(c, c.len);
  if (Math.abs(c.v) < 1.5 && (hits || isChaser)) { c.stuck += dt; if (c.stuck > 1.2) { c.stuck = 0; c.rev = .9 + rng() * .5; c.repath = 0; } } else c.stuck = Math.max(0, c.stuck - dt);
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
  const c = document.createElement('canvas'); c.width = c.height = 236; const g = c.getContext('2d'); const s = 236 / L; g.fillStyle = '#0b1324'; g.fillRect(0, 0, 236, 236);
  g.fillStyle = '#2a3550'; for (let i = 0; i <= N; i++) { const p = (nodeX(i) + L / 2) * s; g.fillRect(p - ROAD * s / 2, 0, ROAD * s, 236); g.fillRect(0, p - ROAD * s / 2, 236, ROAD * s); }
  miniBase = c;
}
function drawMinimap() {
  const g = mini, s = 236 / L; g.clearRect(0, 0, 236, 236); g.drawImage(miniBase, 0, 0);
  const P = (x, z) => [(x + L / 2) * s, (z + L / 2) * s];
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
  G.car.x = nodeX(3); G.car.z = nodeX(4) - 4; G.car.a = 0; G.car.v = 0;
  for (const sh of shops) { sh.cool = 0; paintShop(sh); }
  for (let i = 0; i < 6; i++) spawnCiv();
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
    G.fuel -= dt * (0.28 + 1.0 * clamp(Math.abs(car.v) / vmaxPlayer(), 0, 1));   // 가득 ≈ 80초
    G.t += dt; G.dist += Math.abs(car.v) * dt; G.kmhMax = Math.max(G.kmhMax, kmhOf(car.v));
    // 벽/차에 막혀 멈춰 있으면 후진 힌트
    if (Math.abs(car.v) < 1.5 && !input.brake) { G.stuckT += dt; if (G.stuckT > 2 && G.t - G.stuckHint > 10) { G.stuckHint = G.t; toast(IS_TOUCH ? '🔄 막혔나요? BRAKE를 길게 누르면 후진!' : '🔄 막혔나요? Space(↓)를 길게 누르면 후진!', '#ffd34a'); } } else G.stuckT = 0;
    const Lv = 1 + Math.floor(G.t / 25); if (Lv > G.level) { G.level = Lv; Snd.level(); banner('LEVEL ' + Lv, '검은 차들이 더 빨라집니다'); }
    if (chasers.length < chaserTarget()) { spawnChaser(); toast('🚨 검은 차 +1', '#ff8a70'); }
  } else if (G.mode === 'count') { car.v = 0; }
  else if (G.mode === 'dead') { integrate(car, dt, 0, 0, true, 0); G.dead += dt; if (G.dead > 1.9) gameOver(); }
  // 벽: 세게 박을 때만(법선 속도 14m/s↑) 아주 가볍게 손상(최대 3%) — 긁히는 건 속도만 깎임
  if (G.pit) updatePit(dt); else collideBoxes(car, VEH.hero.len, (impact, px, pz) => { if (G.mode !== 'run') return; if (impact > 14) { G.dmg = Math.min(100, G.dmg + clamp((impact - 12) * .3, 1, 3)); if (window.__racerLog) window.__racerLog.push({ t: +G.t.toFixed(1), who: 'wall', imp: +impact.toFixed(1) }); G.shake = Math.max(G.shake, .25); Snd.hit(false); burst(px, .6, pz, 10, 0xffd34a, 4); if (navigator.vibrate) try { navigator.vibrate(30); } catch (e) {} } else if (impact > 5) { G.shake = Math.max(G.shake, .12); burst(px, .5, pz, 4, 0xffd34a, 2.5); } });
  if (G.immune > 0) G.immune -= dt;
  // ----- 추격차 / 시민차 -----
  for (const c of chasers) { c.hitCool -= dt; driveAI(c, dt, true); }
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
        const dmg = isCh ? clamp(imp * .8, 3, 18) : clamp(1 + imp * .35, 2, 7);
        G.dmg = Math.min(100, G.dmg + dmg); G.hits++; G.shake = Math.max(G.shake, isCh ? .55 : .3); G.immune = isCh ? 1.2 : .6; if (isCh) { c.hitCool = 1.8; c.stun = 1.6; c.repath = 0; }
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
  const back = 8.8 + sp * 1.6, up = 3.7 + sp * .5;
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
    camera.position.set(car.x + Math.sin(a) * r, 3.2 + Math.sin(a * .7) * .4, car.z + Math.cos(a) * r); camera.lookAt(car.x, .9, car.z); camera.fov += (50 - camera.fov) * .05; camera.updateProjectionMatrix();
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
  spawnChaser();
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
  $('#ruleCtl').textContent = IS_TOUCH ? '◀ ▶ 버튼(또는 화면 좌·우 누르기)으로 조향, 가속은 자동, BRAKE로 감속·후진' : '← → 로 조향, 가속은 자동. ↓ 또는 Space 브레이크(멈춘 뒤 계속 누르면 후진)';
  hud.hint.textContent = IS_TOUCH ? '화면 좌·우를 누르고 있으면 조향 · 파란 정비 구역에 들어가면 복원+주유' : '← → 조향 · Space 브레이크 · 파란 정비 구역에 들어가면 복원+주유';
  $('#loading').classList.add('done'); setTimeout(() => $('#loading').remove(), 600);
  show('#start'); paintBest(); Hall.load(); loop();
  document.addEventListener('pointerdown', function once() { if (G.mode === 'idle') Snd.menu(); document.removeEventListener('pointerdown', once); });
}
window.__racer = { get G() { return G; }, get chasers() { return chasers; }, get civs() { return civs; }, get shops() { return shops; }, input, startRun: () => startRun(), spawnChaser: () => spawnChaser(), bfsPath, nearestNode, nodeX, N, ROAD, L };
boot();
