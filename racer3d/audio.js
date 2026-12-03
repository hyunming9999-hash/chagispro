/* 차기스 RACER 3D — 사운드 (Web Audio로 직접 합성, 음원 파일 없음)
   2D 버전의 엔진·배경음악을 가져오고, 충돌·고장·정비(피트스톱) 소리를 추가했습니다. */
export const Snd = (function () {
  const AC = window.AudioContext || window.webkitAudioContext;
  let ac = null, master = null, sfx = null, mus = null, noiseBuf = null;
  let muted = false; try { muted = localStorage.getItem('chagisRacerMute') === '1'; } catch (e) {}
  let eng = null;
  const bgm = { on: false, next: 0, step: 0, timer: 0, bpm: 140, full: false, delay: null };
  let pitTimer = 0;

  function init() {
    if (!AC) return false;
    if (!ac) {
      try { ac = new AC(); } catch (e) { return false; }
      master = ac.createGain(); master.gain.value = muted ? 0 : .9; master.connect(ac.destination);
      const comp = ac.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; comp.connect(master);
      sfx = ac.createGain(); sfx.gain.value = .8; sfx.connect(comp);
      mus = ac.createGain(); mus.gain.value = .34; mus.connect(comp);
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ac.state === 'suspended') ac.resume();
    return true;
  }
  function tone(f, dur, o) {
    if (!ac) return; o = o || {}; const t = ac.currentTime + (o.at || 0);
    const os = ac.createOscillator(), g = ac.createGain();
    os.type = o.type || 'square'; os.frequency.setValueAtTime(f, t);
    if (o.to) os.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    const v = o.vol || .2; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + (o.att || .005)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    os.connect(g); g.connect(o.bus || sfx); os.start(t); os.stop(t + dur + .02);
  }
  function noise(dur, o) {
    if (!ac) return; o = o || {}; const t = ac.currentTime + (o.at || 0);
    const src = ac.createBufferSource(); src.buffer = noiseBuf;
    const fl = ac.createBiquadFilter(); fl.type = o.ftype || 'lowpass'; fl.frequency.setValueAtTime(o.f || 1200, t); if (o.fto) fl.frequency.exponentialRampToValueAtTime(o.fto, t + dur); fl.Q.value = o.q || 1;
    const g = ac.createGain(), v = o.vol || .3; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + (o.att || .01)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(fl); fl.connect(g); g.connect(o.bus || sfx); src.start(t); src.stop(t + dur + .02);
  }
  /* 엔진 */
  function engineOn() {
    if (!ac || eng) return;
    const a = ac.createOscillator(), b = ac.createOscillator(), lf = ac.createBiquadFilter(), g = ac.createGain();
    a.type = 'sawtooth'; b.type = 'square'; a.frequency.value = 55; b.frequency.value = 55.7;
    lf.type = 'lowpass'; lf.frequency.value = 380; lf.Q.value = 3;
    g.gain.value = 0.0001; g.gain.exponentialRampToValueAtTime(.05, ac.currentTime + .4);
    a.connect(lf); b.connect(lf); lf.connect(g); g.connect(sfx); a.start(); b.start();
    eng = { a, b, lf, g };
  }
  function engineSet(kmh, load) {   // load 0~1: 피트 정차 중엔 공회전처럼 낮게
    if (!eng) return; const t = ac.currentTime, f = 42 + Math.min(kmh, 400) * .34 * (load == null ? 1 : .35 + .65 * load);
    eng.a.frequency.setTargetAtTime(f, t, .12); eng.b.frequency.setTargetAtTime(f * 1.012, t, .12);
    eng.lf.frequency.setTargetAtTime(300 + f * 3.2, t, .15);
  }
  function engineOff() {
    if (!eng) return; const e = eng; eng = null; const t = ac.currentTime;
    e.g.gain.cancelScheduledValues(t); e.g.gain.setValueAtTime(Math.max(.0001, e.g.gain.value), t); e.g.gain.exponentialRampToValueAtTime(0.0001, t + .25);
    e.a.stop(t + .3); e.b.stop(t + .3);
  }
  /* 배경음악 — A단조 Am–F–C–G, 오리지널 */
  const CH = [[57, 60, 64, 69], [53, 57, 60, 65], [48, 52, 55, 60], [55, 59, 62, 67]];
  const LEAD = [0, -1, 1, 2, -1, 3, 2, 1, -1, 0, -1, 1, 2, -1, 3, -1];
  const LEAD4 = [0, -1, 1, 2, 3, -1, 2, 3, 4, -1, 5, 4, 5, 6, 7, -1];
  const BASSP = [0, -1, 12, -1, 0, 0, 12, -1, 0, -1, 12, -1, 0, 12, 0, 12];
  let leadBus = null;
  const midi = n => 440 * Math.pow(2, (n - 69) / 12);
  function lead(f, dur, at, v) {
    const t = ac.currentTime + at;
    [0, 7].forEach((cent, i) => {
      const o = ac.createOscillator(), g = ac.createGain(); o.type = i ? 'sawtooth' : 'square'; o.frequency.setValueAtTime(f, t); o.detune.value = cent;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v * (i ? .5 : 1), t + .008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(leadBus); o.start(t); o.stop(t + dur + .02);
    });
  }
  function pad(notes, dur, at) {
    const t = ac.currentTime + at, lp = ac.createBiquadFilter(), g = ac.createGain();
    lp.type = 'lowpass'; lp.frequency.value = 900; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(.07, t + .25); g.gain.setValueAtTime(.07, t + dur - .3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    lp.connect(g); g.connect(mus);
    notes.forEach(n => { const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.value = midi(n); o.detune.value = (Math.random() - .5) * 14; o.connect(lp); o.start(t); o.stop(t + dur + .05); });
  }
  function ensureLeadBus() {
    if (leadBus) return;
    leadBus = ac.createGain(); leadBus.gain.value = .55;
    const dl = ac.createDelay(1), fb = ac.createGain(), wet = ac.createGain(), hp = ac.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 500; fb.gain.value = .32; wet.gain.value = .35;
    leadBus.connect(mus); leadBus.connect(hp); hp.connect(dl); dl.connect(fb); fb.connect(dl); dl.connect(wet); wet.connect(mus);
    bgm.delay = dl;
  }
  function bgmStart(full) {
    if (!ac) return; ensureLeadBus(); bgm.full = !!full;
    if (bgm.on) return;
    bgm.on = true; bgm.next = ac.currentTime + .06; bgm.step = 0; if (!bgm.bpm) bgm.bpm = 140; tick();
  }
  function tick() {
    if (!bgm.on) return;
    const s16 = 60 / bgm.bpm / 4;
    if (bgm.delay) bgm.delay.delayTime.setTargetAtTime(s16 * 3, ac.currentTime, .05);
    while (bgm.next < ac.currentTime + .16) {
      const st = bgm.step % 64, bar = (st / 16) | 0, i = st % 16, at = Math.max(0, bgm.next - ac.currentTime), c = CH[bar], F = bgm.full;
      const bp = BASSP[i]; if (bp >= 0) tone(midi(c[0] - 24 + bp), s16 * 1.6, { type: 'sawtooth', vol: F ? .3 : .24, at, bus: mus, att: .004 });
      if (i === 0) pad(c.slice(0, 3), s16 * 16, at);
      if (i % 2 === 1 || F) noise(.035, { ftype: 'highpass', f: 8000, vol: (i % 2 ? .12 : .06) * (F ? 1 : .8), at, bus: mus });
      if (F && i === 14) noise(.16, { ftype: 'highpass', f: 6500, vol: .1, at, bus: mus });
      if (F) {
        if (i % 4 === 0) tone(155, .18, { type: 'sine', to: 42, vol: .75, at, bus: mus, att: .002 });
        if (i === 4 || i === 12 || (bar === 3 && i >= 12)) { noise(.14, { ftype: 'bandpass', f: 1900, q: .7, vol: bar === 3 && i > 12 ? .16 + (i - 12) * .04 : .28, at, bus: mus }); tone(210, .08, { type: 'triangle', vol: .14, at, bus: mus }); }
        const pat = bar === 3 ? LEAD4 : LEAD, k = pat[i];
        if (k >= 0) { const n = c[k % 4] + 12 * Math.floor(k / 4) + 12; lead(midi(n), s16 * 1.7, at, .13); }
      } else if (i % 4 === 2) {
        lead(midi(c[(i / 4 | 0) % 4] + 12), s16 * 2.5, at, .05);
      }
      bgm.next += s16; bgm.step++;
    }
    bgm.timer = setTimeout(tick, 30);
  }
  function bgmStop() { bgm.on = false; clearTimeout(bgm.timer); }
  /* 정비 소리: 에어 임팩트 렌치 + 덴트 망치질 */
  function pitWorkStart() {
    pitWorkStop(); let n = 0;
    const step = () => {
      if (!ac) return;
      if (n % 3 === 0) { noise(.22, { ftype: 'bandpass', f: 1800, fto: 900, q: 1.4, vol: .28 }); tone(140, .22, { type: 'sawtooth', to: 90, vol: .09 }); }
      else { tone(1800 + Math.random() * 600, .05, { type: 'square', vol: .14, att: .002 }); noise(.05, { ftype: 'highpass', f: 3000, vol: .2, att: .002 }); }
      n++; pitTimer = setTimeout(step, n % 3 === 0 ? 260 : 150);
    };
    step();
  }
  function pitWorkStop() { clearTimeout(pitTimer); pitTimer = 0; }

  return {
    unlock: init,
    get muted() { return muted; },
    toggle() { muted = !muted; try { localStorage.setItem('chagisRacerMute', muted ? '1' : '0'); } catch (e) {}
      if (ac) { const t = ac.currentTime; master.gain.cancelScheduledValues(t); master.gain.setTargetAtTime(muted ? 0 : .9, t, .03); } return muted; },
    beep(go) { init(); tone(go ? 880 : 440, go ? .35 : .14, { type: 'square', vol: go ? .22 : .16 }); if (go) tone(1320, .3, { type: 'square', vol: .1, at: .02 }); },
    menu() { if (!init()) return; bgm.bpm = 140; bgmStart(false); },
    runStart() { if (!init()) return; engineOn(); bgmStart(true); },
    speed(kmh, L, load) { engineSet(kmh, load); bgm.bpm = Math.min(184, 140 + (L - 1) * 6); },
    lane() { noise(.11, { ftype: 'bandpass', f: 900, fto: 2600, q: 1.2, vol: .13 }); },
    coin() { tone(988, .08, { type: 'square', vol: .14 }); tone(1319, .22, { type: 'square', vol: .14, at: .07 }); },
    near() { noise(.28, { ftype: 'bandpass', f: 2400, fto: 500, q: 2, vol: .22 }); },
    level() { [523, 659, 784, 1047].forEach((f, i) => tone(f, .16, { type: 'triangle', vol: .22, at: i * .08 })); },
    warn() { tone(660, .09, { type: 'square', vol: .12 }); tone(660, .09, { type: 'square', vol: .12, at: .16 }); },
    hit(heavy) { noise(.45, { f: 2200, fto: 150, vol: heavy ? .6 : .45, att: .002 }); tone(140, .35, { type: 'sine', to: 40, vol: .5, att: .002 }); noise(.2, { ftype: 'highpass', f: 3500, vol: .15, at: .04 }); },
    breakdown() { engineOff(); bgmStop();
      [0, .18, .4, .7].forEach((at, i) => { tone(120 - i * 18, .16, { type: 'sawtooth', to: 50, vol: .25, at }); noise(.12, { f: 800, vol: .2, at }); });
      noise(1.4, { f: 600, fto: 120, vol: .25, at: .8 }); },
    pitIn() { noise(.5, { ftype: 'bandpass', f: 1400, fto: 300, q: 1, vol: .2 }); tone(523, .12, { type: 'triangle', vol: .14 }); tone(659, .2, { type: 'triangle', vol: .14, at: .12 }); },
    pitWork: pitWorkStart,
    pitDone() { pitWorkStop(); [784, 988, 1175, 1568].forEach((f, i) => tone(f, .2, { type: 'square', vol: .14, at: i * .08 })); tone(2093, .5, { type: 'triangle', vol: .14, at: .34 }); },
    stop() { pitWorkStop(); engineOff(); bgmStop(); },
    suspend() { pitWorkStop(); engineOff(); bgmStop(); }
  };
})();
