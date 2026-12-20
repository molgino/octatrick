// Audio engine + sequencer modelled on the Octatrack:
// 8 tracks, each: machine (Flex/Static sample voice, Thru input, Neighbor) → AMP envelope →
// FX1 → FX2 → BAL → level. Parameters resolve like on the device:
//   part value → p-lock (per trig, optional slide) → scene A/B crossfade → + 3 LFOs.
import { COND_BY_ID, SCALES, TRACKS, getParam } from './model.js';
import { createFx } from './fx.js';
import { stretchChannels } from './stretch.js';

const LOOKAHEAD = 0.12;
const TICK_MS = 25;
const CONTROL_MS = 16;
const clamp = v => (v < 0 ? 0 : v > 127 ? 127 : v);
const envTime = v => Math.pow(v / 127, 2) * 2.5;

function rnd(seed) {
  let x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export class Engine {
  constructor() {
    this.ctx = null;
    this.buffers = new Map();
    this.reversed = new Map();
    this.variants = new Map(); // stretched / reversed / ping-pong buffers
    this.project = null;
    this.bank = 0;
    this.patternIndex = 0;
    this.nextPattern = null; // {bank, pattern}
    this.playing = false;
    this.fill = false;
    this.xfade = 0;           // crossfader 0 (A) .. 1 (B)
    this.queue = [];
    this.uiSteps = new Array(TRACKS).fill(-1);
    this.st = Array.from({ length: TRACKS }, () => this.freshTrackState());
  }

  freshTrackState() {
    return { step: 0, nextTime: 0, loop: 0, lastCond: false, locks: {}, slides: {}, pending: [],
      trigTime: -1, holdPending: false, lfoHeld: [0, 0, 0], voice: null };
  }

  // ---------- setup ----------
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.8;
      const lim = this.ctx.createDynamicsCompressor();
      lim.threshold.value = -3; lim.ratio.value = 12; lim.attack.value = 0.002; lim.release.value = 0.15;
      this.master.connect(lim).connect(this.ctx.destination);
      this.workletReady = this.ctx.audioWorklet
        ? this.ctx.audioWorklet.addModule(new URL('./lofi-worklet.js', import.meta.url)).catch(() => {})
        : Promise.resolve();
      this.chains = Array.from({ length: TRACKS }, () => this.makeChain());
      this.routeSig = '';
      this.startTime = this.ctx.currentTime;
      this.controlTimer = setInterval(() => this.control(), CONTROL_MS);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  makeChain() {
    const ctx = this.ctx;
    const c = {
      input: ctx.createGain(),   // voices land here
      gate: ctx.createGain(),    // Thru / Neighbor input gate (driven by the AMP envelope)
      pan: ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain(),
      level: ctx.createGain(),
      fx1: null, fx2: null, fx1Id: -1, fx2Id: -1,
    };
    c.gate.gain.value = 0;
    c.gate.connect(c.input);
    c.pan.connect(c.level);
    this.setFx(c, 1, 0);
    this.setFx(c, 2, 0);
    return c;
  }

  setFx(c, slot, id) {
    const key = `fx${slot}`;
    if (c[key]) c[key].dispose();
    c[key] = createFx(this.ctx, id, this);
    c[`${key}Id`] = id;
    if (!c.fx1 || !c.fx2) return;
    for (const n of [c.input, c.fx1.output, c.fx2.output]) { try { n.disconnect(); } catch (e) { /* not connected */ } }
    c.input.connect(c.fx1.input);
    c.fx1.output.connect(c.fx2.input);
    c.fx2.output.connect(c.pan);
  }

  setBuffer(id, channels) {
    this.ensure();
    const b = this.ctx.createBuffer(channels.length, channels[0].length, 44100);
    channels.forEach((c, i) => b.copyToChannel(c, i));
    this.buffers.set(id, b);
    this.reversed.delete(id);
    this.dropVariants(id);
  }

  dropVariants(id) {
    for (const k of [...this.variants.keys()]) if (k.startsWith(id + '|')) this.variants.delete(k);
  }

  reversedBuffer(id) {
    if (!this.reversed.has(id)) {
      const b = this.buffers.get(id);
      const r = this.ctx.createBuffer(b.numberOfChannels, b.length, b.sampleRate);
      for (let c = 0; c < b.numberOfChannels; c++) r.copyToChannel(b.getChannelData(c).slice().reverse(), c);
      this.reversed.set(id, r);
    }
    return this.reversed.get(id);
  }

  async enableInput() {
    this.ensure();
    if (this.mic) return true;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.mic = this.ctx.createMediaStreamSource(stream);
    this.routeSig = '';
    return true;
  }

  // ---------- project access ----------
  bpm() { return this.project.bpm; }
  bankObj() { return this.project.banks[this.bank]; }
  pattern() { return this.bankObj().patterns[this.patternIndex]; }
  part() { return this.bankObj().parts[this.pattern().part]; }
  track(t) { return this.part().tracks[t]; }

  // ---------- parameter resolution ----------
  // value of param i on track t without LFO modulation
  baseValue(t, i, locks, now) {
    const tr = this.track(t);
    let v = getParam(tr, i);
    const s = this.st[t];
    const L = locks || s.locks;
    if (L && L[i] !== undefined) v = L[i];
    if (!locks && s.slides[i]) {
      const sl = s.slides[i];
      if (now < sl.t1) v = sl.from + (sl.to - sl.from) * Math.max(0, (now - sl.t0) / (sl.t1 - sl.t0));
    }
    const part = this.part();
    const a = part.scenes[part.sceneA].tracks[t][i];
    const b = part.scenes[part.sceneB].tracks[t][i];
    const x = this.xfade;
    if (a !== undefined && b !== undefined) v = a + (b - a) * x;
    else if (a !== undefined) v = a + (v - a) * x;
    else if (b !== undefined) v = v + (b - v) * x;
    return v;
  }

  lfoValue(t, k, now) {
    const tr = this.track(t);
    const L = tr.lfo[k];
    const spd = this.baseValue(t, 6 + k, null, now);
    const dep = this.baseValue(t, 9 + k, null, now);
    if (!dep) return 0;
    const s = this.st[t];
    const hzRate = (spd * Math.pow(2, L.mult)) / 128 / (240 / this.bpm());
    const sinceTrig = s.trigTime >= 0 && now >= s.trigTime ? now - s.trigTime : null;
    let ph;
    switch (L.trig) {
      case 1: ph = sinceTrig !== null ? sinceTrig * hzRate : (now - this.startTime) * hzRate; break;
      case 2: return s.lfoHeld[k] * dep;
      case 3: case 4: ph = sinceTrig !== null ? Math.min(sinceTrig * hzRate, 0.9999) : 0; break;
      case 5: case 6: ph = sinceTrig !== null ? Math.min(sinceTrig * hzRate, 0.5) : 0; break;
      default: ph = (now - this.startTime) * hzRate;
    }
    return this.wave(L.wave, ph, t * 10 + k) * dep;
  }

  wave(w, ph, seed) {
    const p = ph - Math.floor(ph);
    switch (w) {
      case 0: return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
      case 1: return Math.sin(2 * Math.PI * p);
      case 2: return p < 0.5 ? 1 : -1;
      case 3: return 1 - 2 * p;
      case 4: return Math.exp(-5 * p);
      case 5: return p;
      case 6: return rnd(Math.floor(ph) + seed * 1000) * 2 - 1;
      default: return 0;
    }
  }

  value(t, i, now, locks) {
    let v = this.baseValue(t, i, locks, now);
    const tr = this.track(t);
    for (let k = 0; k < 3; k++) if (tr.lfo[k].pmtr === i) v += this.lfoValue(t, k, now);
    return clamp(v);
  }

  // ---------- control-rate updates (FX params, LFOs, live voice params) ----------
  control() {
    if (!this.project || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.route();
    for (let t = 0; t < TRACKS; t++) {
      const s = this.st[t];
      while (s.pending.length && s.pending[0].time <= now) {
        const e = s.pending.shift();
        s.locks = e.locks;
        s.slides = e.slides;
      }
      if (s.holdPending && now >= s.trigTime) {
        s.holdPending = false;
        const tr = this.track(t);
        for (let k = 0; k < 3; k++) {
          const L = tr.lfo[k];
          const hzRate = (this.baseValue(t, 6 + k, null, now) * Math.pow(2, L.mult)) / 128 / (240 / this.bpm());
          s.lfoHeld[k] = this.wave(L.wave, (now - this.startTime) * hzRate, t * 10 + k);
        }
      }
      const tr = this.track(t);
      const c = this.chains[t];
      if (c.fx1Id !== tr.fx1) this.setFx(c, 1, tr.fx1);
      if (c.fx2Id !== tr.fx2) this.setFx(c, 2, tr.fx2);
      const p = [];
      for (let i = 12; i < 30; i++) p[i] = this.value(t, i, now);
      c.fx1.set(p.slice(18, 24), now);
      c.fx2.set(p.slice(24, 30), now);
      if (c.pan.pan) c.pan.pan.setTargetAtTime((p[16] - 64) / 64, now, 0.015);
      const part = this.part();
      let lvl = tr.level;
      const xa = part.scenes[part.sceneA].xlv[t], xb = part.scenes[part.sceneB].xlv[t];
      if (xa !== undefined && xb !== undefined) lvl = xa + (xb - xa) * this.xfade;
      else if (xa !== undefined) lvl = xa + (lvl - xa) * this.xfade;
      else if (xb !== undefined) lvl = lvl + (xb - lvl) * this.xfade;
      c.level.gain.setTargetAtTime(tr.mute && this.playing ? 0 : Math.pow(lvl / 108, 2), now, 0.015);
      const v = s.voice;
      if (v && v.src && now < v.end) {
        const ptch = this.value(t, 0, now);
        v.src.playbackRate.setTargetAtTime(Math.pow(2, (ptch - 64) / 12) * v.rateAbs, now, 0.01);
        v.vol.gain.setTargetAtTime(Math.min(4, Math.pow(p[15] / 64, 2)), now, 0.015);
      }
      if (tr.machine === 'thru' || tr.machine === 'neighbor') {
        const vol = tr.machine === 'thru' ? this.value(t, 1, now) : 64;
        c.inGain = Math.pow(vol / 64, 2) * Math.pow(p[15] / 64, 2);
        if (c.gateOpen) c.gate.gain.setTargetAtTime(c.inGain, now, 0.02);
      }
    }
  }

  // machine routing: Thru takes the input, Neighbor takes the previous track's output
  route() {
    const tracks = this.part().tracks;
    const sig = tracks.map(t => t.machine).join() + (this.mic ? 'm' : '');
    if (sig === this.routeSig) return;
    this.routeSig = sig;
    if (this.mic) { try { this.mic.disconnect(); } catch (e) { /* */ } }
    for (let t = 0; t < TRACKS; t++) {
      const c = this.chains[t];
      try { c.level.disconnect(); } catch (e) { /* */ }
      const nextIsNeighbor = t < TRACKS - 1 && tracks[t + 1].machine === 'neighbor';
      c.level.connect(nextIsNeighbor ? this.chains[t + 1].gate : this.master);
      if (tracks[t].machine === 'thru' && this.mic) this.mic.connect(c.gate);
      if (tracks[t].machine !== 'thru' && tracks[t].machine !== 'neighbor') { c.gate.gain.value = 0; c.gateOpen = false; }
    }
  }

  // ---------- transport ----------
  start() {
    this.ensure();
    this.playing = true;
    const t0 = this.ctx.currentTime + 0.06;
    this.startTime = t0;
    this.mNext = t0;
    this.mStep = 0;
    this.first = true;
    this.st.forEach((s, t) => { Object.assign(s, this.freshTrackState(), { nextTime: t0, voice: s.voice }); });
    this.queue = [];
    this.timer = setInterval(() => this.schedule(), TICK_MS);
    this.schedule();
  }

  stop() {
    this.playing = false;
    clearInterval(this.timer);
    this.queue = [];
    this.uiSteps.fill(-1);
    const now = this.ctx ? this.ctx.currentTime : 0;
    for (let t = 0; t < TRACKS; t++) {
      this.release(t, now, 0.03);
      const s = this.st[t];
      s.locks = {}; s.slides = {}; s.pending = []; s.trigTime = -1;
      if (this.chains) { this.chains[t].gate.gain.setTargetAtTime(0, now, 0.02); this.chains[t].gateOpen = false; }
    }
  }

  baseStep() { return 60 / this.bpm() / 4; }
  trackScale(t) {
    const p = this.pattern();
    return SCALES[p.scaleMode ? p.tracks[t].scale : p.scale].f;
  }
  trackLen(t) {
    const p = this.pattern();
    return p.scaleMode ? p.tracks[t].len : p.length;
  }

  schedule() {
    const until = this.ctx.currentTime + LOOKAHEAD;
    for (let guard = 0; guard < 2000; guard++) {
      let tmin = this.mNext, who = -1;
      for (let t = 0; t < TRACKS; t++) if (this.st[t].nextTime < tmin - 1e-9) { tmin = this.st[t].nextTime; who = t; }
      if (tmin >= until) break;
      if (who < 0) this.masterTick(); else this.trackTick(who);
    }
  }

  masterTick() {
    const T = this.mNext;
    const p = this.pattern();
    if (this.mStep >= p.length) {
      this.mStep = 0;
      if (this.nextPattern) {
        this.bank = this.nextPattern.bank;
        this.patternIndex = this.nextPattern.pattern;
        this.nextPattern = null;
        this.st.forEach(s => { s.loop = 0; });
        if (this.onPatternChange) setTimeout(() => this.onPatternChange(this.bank, this.patternIndex), Math.max(0, (T - this.ctx.currentTime) * 1000));
      }
      this.st.forEach(s => { if (s.step !== 0) s.loop++; s.step = 0; s.nextTime = T; });
    }
    this.mStep++;
    this.mNext = T + this.baseStep() / SCALES[this.pattern().scale].f;
  }

  trackTick(t) {
    const s = this.st[t];
    const T = s.nextTime;
    const dur = this.baseStep() / this.trackScale(t);
    this.playStep(t, s.step, T, dur);
    this.queue.push({ t, step: s.step, time: T });
    s.step++;
    if (s.step >= this.trackLen(t)) { s.step = 0; s.loop++; }
    s.nextTime = T + dur;
  }

  // per-track playhead for the UI (call from requestAnimationFrame)
  currentSteps() {
    if (!this.playing || !this.ctx) return this.uiSteps;
    const now = this.ctx.currentTime;
    while (this.queue.length && this.queue[0].time <= now) {
      const e = this.queue.shift();
      this.uiSteps[e.t] = e.step;
    }
    return this.uiSteps;
  }

  evalCondition(t, cond) {
    if (!cond) return true;
    const c = COND_BY_ID[cond];
    const s = this.st[t];
    let r;
    switch (cond) {
      case 1: r = this.fill; break;
      case 2: r = !this.fill; break;
      case 3: return s.lastCond;
      case 4: return !s.lastCond;
      case 5: r = t > 0 ? this.st[t - 1].lastCond : false; break;
      case 6: r = t > 0 ? !this.st[t - 1].lastCond : true; break;
      case 7: r = s.loop === 0; break;
      case 8: r = s.loop !== 0; break;
      default: r = c.pct ? Math.random() * 100 < c.pct : (s.loop % c.b) === c.a - 1;
    }
    s.lastCond = r; // PRE / !PRE look through each other
    return r;
  }

  playStep(t, i, T, dur) {
    const pat = this.pattern();
    const step = pat.tracks[t].steps[i];
    if (!step) return;
    let time = T;
    if (i % 2 === 1 && pat.swing) time += (pat.swing / 50) * dur;
    if (step.micro) time += (step.micro / 24) * dur;
    time = Math.max(time, this.ctx.currentTime + 0.002);
    if (!this.evalCondition(t, step.cond || 0)) return;
    const tr = this.track(t);
    // p-locks apply for this trig; slide trigs glide from the previous values over one step
    const slides = {};
    if (step.slide) {
      for (const [k, v] of Object.entries(step.locks)) {
        if (k === 'slot') continue;
        slides[k] = { from: this.baseValue(t, Number(k), null, time), to: v, t0: time, t1: time + dur };
      }
    }
    const locks = { ...step.locks };
    this.st[t].pending.push({ time, locks, slides });
    if (step.kind === 'lock') return;
    if (tr.mute) return;
    const n = Math.max(1, Math.min(8, step.count || 1));
    for (let k = 0; k < n; k++) this.trigger(t, step, time + (k * dur) / n, dur / n);
  }

  // ---------- voices ----------
  trigger(t, step, time, dur = this.baseStep()) {
    const ctx = this.ensure();
    const tr = this.track(t);
    const s = this.st[t];
    const locks = step ? step.locks : {};
    const p = i => this.value(t, i, time, locks);
    s.trigTime = time;
    if (tr.lfo.some(l => l.trig === 2)) s.holdPending = true;
    const c = this.chains[t];
    c.fx1.trig(time); c.fx2.trig(time);

    const atk = envTime(p(12)), holdV = p(13), relV = p(14);
    if (tr.machine === 'thru' || tr.machine === 'neighbor') {
      const g = c.gate.gain, lvl = c.inGain ?? 1;
      g.cancelScheduledValues(time);
      g.setValueAtTime(g.value, time);
      g.linearRampToValueAtTime(lvl, time + Math.max(0.003, atk));
      c.gateOpen = true;
      if (holdV < 127) {
        const he = time + atk + envTime(holdV);
        g.setValueAtTime(lvl, he);
        g.linearRampToValueAtTime(0, he + Math.max(0.005, relV < 127 ? envTime(relV) : 0.01));
        setTimeout(() => { c.gateOpen = false; }, (he - ctx.currentTime + 0.05) * 1000);
      }
      return;
    }
    if (tr.machine === 'pickup') return;

    const slotIndex = locks.slot !== undefined ? locks.slot : tr.sample;
    const meta = this.project.samples[slotIndex];
    if (!meta || !this.buffers.get(meta.id)) return;
    const rateF = (p(3) - 64) / 63;
    if (Math.abs(rateF) < 0.01) return;
    const reverse = rateF < 0;
    const frames = meta.frames;

    // region in original frames: trim range, or the selected slice
    const trim = meta.trim || [0, frames];
    let a, b, lp;
    const slices = meta.slices || [];
    if (tr.sliceMode && slices.length) {
      const sl = slices[Math.min(Math.round(p(1)), slices.length - 1)];
      a = sl[0]; b = Math.min(sl[1], frames); lp = sl[2] !== undefined ? sl[2] : a;
    } else {
      a = trim[0] + Math.floor((p(1) / 128) * (trim[1] - trim[0])); b = trim[1];
      lp = meta.loopPt !== undefined ? meta.loopPt : trim[0];
    }
    if (tr.lenMode === 1) b = a + Math.max(64, Math.round((b - a) * (p(2) / 127)));
    if (b <= a) return;
    // loop: track LOOP OFF / ON (follow the sample's attribute) / PIPO
    let loopMode = tr.loop === 0 ? 0 : tr.loop === 2 ? 2 : (meta.loopMode || 0);
    if (reverse || lp < a || lp >= b - 32) loopMode = 0;

    // pitch, rate and timestretch
    const pitch = Math.pow(2, (p(0) - 64) / 12);
    const tstrId = tr.tstr === 1 ? (meta.tstr || 0) : [0, 0, 2, 3][tr.tstr || 0];
    let rateAbs = 1, speed = 1;
    if (tr.rateMode === 1) speed *= Math.abs(rateF); else rateAbs = Math.abs(rateF);
    let factor = 1;
    if (tstrId || tr.rateMode === 1) {
      if (tstrId && meta.bpm) speed *= this.bpm() / meta.bpm;
      factor = (pitch * rateAbs) / speed;
      factor = Math.round(factor * 200) / 200; // cache-friendly
    }
    const v = this.variant(meta, factor, tstrId === 3 ? 'beat' : 'norm', tr.tsns ?? 64, reverse, loopMode === 2 ? [lp, b] : null);
    const L = frames * factor;
    let start = a * factor, end = b * factor, loopS = lp * factor, loopE = end;
    if (reverse) { const s0 = L - end; end = L - start; start = s0; }
    if (loopMode === 2) loopE = end + (end - loopS);
    const sec = x => x / 44100;
    const gain = Math.pow(10, ((meta.gain ?? 48) - 48) / 40); // 0.5 dB steps

    const retrigs = Math.min(32, Math.round(p(4)));
    const rtim = ((p(5) + 1) / 80) * this.baseStep();
    for (let r = 0; r <= retrigs; r++) {
      this.playVoice(t, v, sec(start), sec(end - start), loopMode ? [sec(loopS), sec(loopE)] : null, rateAbs, time + r * rtim,
        { atk, holdV, relV, vol: p(15), ptch: p(0), gain, lin: (tr.ampSetup || [1])[0] === 0 });
    }
  }

  // Buffer for playback: optionally timestretched, reversed and/or with a ping-pong loop tail.
  variant(meta, factor, mode, sens, reverse, pipo) {
    const key = `${meta.id}|${factor}|${factor === 1 ? '' : mode + sens}|${reverse ? 'r' : ''}|${pipo ? pipo.join('-') : ''}`;
    if (this.variants.has(key)) {
      const v = this.variants.get(key);
      this.variants.delete(key); this.variants.set(key, v);
      return v;
    }
    const base = this.buffers.get(meta.id);
    let ch = Array.from({ length: base.numberOfChannels }, (_, c) => base.getChannelData(c));
    if (factor !== 1) ch = stretchChannels(ch, factor, mode, sens);
    if (reverse) ch = ch.map(c => c.slice().reverse());
    if (pipo) {
      const lpS = Math.round(pipo[0] * factor), e = Math.min(ch[0].length, Math.round(pipo[1] * factor));
      ch = ch.map(c => {
        const out = new Float32Array(e + (e - lpS));
        out.set(c.subarray(0, e));
        for (let i = 0; i < e - lpS; i++) out[e + i] = c[e - 1 - i];
        return out;
      });
    }
    const buf = this.ctx.createBuffer(ch.length, Math.max(1, ch[0].length), 44100);
    ch.forEach((c, i) => buf.copyToChannel(c, i));
    this.variants.set(key, buf);
    while (this.variants.size > 48) this.variants.delete(this.variants.keys().next().value);
    return buf;
  }

  playVoice(t, buf, start, len, loop, rateAbs, time, e) {
    const ctx = this.ctx;
    this.release(t, time, 0.004);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.pow(2, (e.ptch - 64) / 12) * rateAbs;
    if (loop) { src.loop = true; src.loopStart = loop[0]; src.loopEnd = loop[1]; }
    const env = ctx.createGain();
    const vol = ctx.createGain();
    vol.gain.value = Math.min(6, Math.pow(e.vol / 64, 2) * e.gain);
    const g = env.gain;
    g.setValueAtTime(0, time);
    g.linearRampToValueAtTime(1, time + Math.max(0.002, e.atk));
    let end = loop ? time + 3600 : time + len / src.playbackRate.value;
    if (e.holdV < 127) {
      const he = time + e.atk + envTime(e.holdV);
      const rel = e.relV < 127 ? envTime(e.relV) : 0.01;
      g.setValueAtTime(1, he);
      if (e.lin) g.linearRampToValueAtTime(0, he + Math.max(0.005, rel));
      else g.setTargetAtTime(0, he, Math.max(0.002, rel / 4));
      end = Math.min(end, he + rel * (e.lin ? 1 : 1.6) + 0.01);
    } else if (e.relV < 127) {
      if (e.lin) g.linearRampToValueAtTime(0, time + e.atk + Math.max(0.005, envTime(e.relV)));
      else g.setTargetAtTime(0, time + e.atk, Math.max(0.005, envTime(e.relV) / 4));
    }
    src.connect(env).connect(vol).connect(this.chains[t].input);
    if (loop) src.start(time, start); else src.start(time, start, len);
    src.stop(end + 0.05);
    const voice = { src, env, vol, end, rateAbs };
    src.onended = () => { if (this.st[t].voice === voice) this.st[t].voice = null; };
    this.st[t].voice = voice;
  }

  release(t, time, fade) {
    const v = this.st[t].voice;
    if (!v) return;
    try {
      v.env.gain.cancelScheduledValues(time);
      v.env.gain.setTargetAtTime(0, time, fade / 3);
      v.src.stop(time + fade + 0.02);
    } catch (e) { /* already stopped */ }
    this.st[t].voice = null;
  }

  preview(t, step) {
    this.ensure();
    this.trigger(t, step || null, this.ctx.currentTime + 0.005);
  }

  previewSample(index) {
    const s = this.project.samples[index];
    if (!s || !this.buffers.get(s.id)) return;
    const ctx = this.ensure();
    const src = ctx.createBufferSource();
    src.buffer = this.buffers.get(s.id);
    src.connect(this.master);
    src.start();
  }
}
