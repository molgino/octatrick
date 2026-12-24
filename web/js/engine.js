// Audio engine + sequencer modelled on the Octatrack:
// 8 tracks, each: machine (Flex/Static sample voice, Thru input, Neighbor) → AMP envelope →
// FX1 → FX2 → BAL → level. Parameters resolve like on the device:
//   part value → p-lock (per trig, optional slide) → scene A/B crossfade → + 3 LFOs.
import { COND_BY_ID, SCALES, TRACKS, getParam, sampleAt, REC_BASE, QUANT_MODES, pitchRatio } from './model.js';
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
    this.song = null;         // {list: [{bank, pattern, plays}], i, n, fill}: plays the sections in a row
    this.xfade = 0;           // crossfader 0 (A) .. 1 (B)
    this.queue = [];
    this.uiSteps = new Array(TRACKS).fill(-1);
    this.st = Array.from({ length: TRACKS }, () => this.freshTrackState());
  }

  freshTrackState() {
    return { step: 0, nextTime: 0, loop: 0, lastCond: false, locks: {}, slides: {}, pending: [],
      trigTime: -1, trigs: [], log: [], skip: null, live: null, lfoHeld: [0, 0, 0], voice: null, voices: [] };
  }

  // ---------- setup ----------
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.8;
      // Output stage: no clean limiter — like the hardware, a hot mix saturates and then clips.
      const sat = this.ctx.createWaveShaper();
      const N = 4096, curve = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const x = (i / (N - 1)) * 4 - 2, a = Math.abs(x);
        curve[i] = a < 0.7 ? x : Math.sign(x) * Math.min(1, 0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3));
      }
      sat.curve = curve;
      sat.oversample = '2x';
      const pre = this.ctx.createGain(); pre.gain.value = 0.5;  // curve spans ±2
      const post = this.ctx.createGain(); post.gain.value = 1;
      this.master.connect(pre).connect(sat).connect(post).connect(this.ctx.destination);
      this.dspReady = false;
      const ctxNow = this.ctx;
      this.workletReady = this.ctx.audioWorklet
        ? this.ctx.audioWorklet.addModule(new URL('./lofi-worklet.js', import.meta.url)).then(() => {
          if (this.ctx !== ctxNow) return;
          // swap in the Octatrack-style filter / compressor now that their worklets exist
          this.dspReady = true;
          for (const c of this.chains) for (const slot of [1, 2]) {
            const id = c[`fx${slot}Id`];
            if (id === 4 || id === 24) this.setFx(c, slot, id);
          }
        }).catch(() => {})
        : Promise.resolve();
      this.recReady = this.ctx.audioWorklet
        ? this.ctx.audioWorklet.addModule(new URL('./rec-worklet.js', import.meta.url)).then(() => true, () => false)
        : Promise.resolve(false);
      this.preBus = this.ctx.createGain(); // prelisten
      this.preBus.connect(this.master);
      this.recSink = this.ctx.createGain();
      this.recSink.gain.value = 0;
      this.recSink.connect(this.ctx.destination);
      this.chains = Array.from({ length: TRACKS }, () => this.makeChain());
      this.routeSig = '';
      this.startTime = this.ctx.currentTime;
      this.controlTimer = setInterval(() => this.control(), CONTROL_MS);
      // iOS: play through the ringer/silent switch like a music app
      try { if (navigator.audioSession && !this.mic) navigator.audioSession.type = 'playback'; } catch (e) { /* */ }
    }
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  // ---------- iOS audio recovery ----------
  // Safari can leave the AudioContext 'interrupted', or 'running' with a frozen clock, after the
  // app was in the background. wake() runs on every tap: it resumes the context and, if that
  // did not work, rebuilds it (inside the tap, so iOS allows the new context to start).
  wake() {
    if (!this.ctx) { this.ensure(); return; }
    if (this.dead || this.ctx.state === 'closed') { this.rebuild(); return; }
    if (this.ctx.state !== 'running') {
      const t = this.ctx.currentTime;
      this.ctx.resume().catch(() => {});
      clearTimeout(this.wakeTimer);
      this.wakeTimer = setTimeout(() => {
        if (this.ctx.state !== 'running' || this.ctx.currentTime === t) this.dead = true;
      }, 500);
    }
  }

  // called when the app becomes visible again: check that the audio clock is moving
  checkAlive() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.ctx.state === 'running') {
      setTimeout(() => { if (this.ctx && this.ctx.currentTime === t) this.dead = true; }, 400);
    } else {
      this.ctx.resume().catch(() => {});
      setTimeout(() => { if (this.ctx && this.ctx.state !== 'running') this.dead = true; }, 400);
    }
  }

  rebuild() {
    if (this.playing) this.stop();
    clearInterval(this.controlTimer);
    clearTimeout(this.wakeTimer);
    const old = this.ctx;
    this.ctx = null;
    this.dead = false;
    this.recs = null;
    if (this.mic) { try { this.mic.mediaStream.getTracks().forEach(t => t.stop()); } catch (e) { /* */ } }
    this.mic = null;
    this.pv = null;
    this.st.forEach(s => { s.voice = null; s.voices = []; });
    try { old.close(); } catch (e) { /* */ }
    this.ensure(); // AudioBuffers are not tied to a context, so samples survive
    if (this.onRebuild) this.onRebuild();
  }

  makeChain() {
    const ctx = this.ctx;
    const c = {
      input: ctx.createGain(),   // voices land here
      inVol: ctx.createGain(),   // Thru / Neighbor input volume, then:
      gate: ctx.createGain(),    // Thru / Neighbor gate (driven by the AMP envelope only)
      pan: ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain(),
      level: ctx.createGain(),
      fx1: null, fx2: null, fx1Id: -1, fx2Id: -1,
    };
    c.gate.gain.value = 0;
    c.inVol.connect(c.gate).connect(c.input);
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

  dropBuffer(id) {
    this.buffers.delete(id);
    this.reversed.delete(id);
    this.dropVariants(id);
  }

  clearBuffers() {
    this.buffers.clear(); this.reversed.clear(); this.variants.clear();
    this.nextPattern = null;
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
    try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (e) { /* */ }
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
    if (s.live && s.live[i] !== undefined) return s.live[i]; // knob being turned in live recording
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

  // atTrig: value for a trig that starts exactly at `now` (it may still lie in the future)
  lfoValue(t, k, now, atTrig) {
    const tr = this.track(t);
    const L = tr.lfo[k];
    const spd = this.baseValue(t, 6 + k, null, now);
    const dep = this.baseValue(t, 9 + k, null, now);
    if (!dep) return 0;
    const s = this.st[t];
    const hzRate = (spd * Math.pow(2, L.mult)) / 128 / (240 / this.bpm());
    const sinceTrig = atTrig ? 0 : s.trigTime >= 0 && now >= s.trigTime ? now - s.trigTime : null;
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
    for (let k = 0; k < 3; k++) if (tr.lfo[k].pmtr === i) v += this.lfoValue(t, k, now, !!locks);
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
      let fired = false;
      while (s.trigs.length && s.trigs[0] <= now) { s.trigTime = s.trigs.shift(); fired = true; }
      if (fired && this.track(t).lfo.some(l => l.trig === 2)) {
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
      if (c.fx1.setup) c.fx1.setup(tr.fx1Setup);
      if (c.fx2.setup) c.fx2.setup(tr.fx2Setup);
      if (c.pan.pan) c.pan.pan.setTargetAtTime((p[16] - 64) / 64, now, 0.015);
      const part = this.part();
      let lvl = tr.level;
      const xa = part.scenes[part.sceneA].xlv[t], xb = part.scenes[part.sceneB].xlv[t];
      if (xa !== undefined && xb !== undefined) lvl = xa + (xb - xa) * this.xfade;
      else if (xa !== undefined) lvl = xa + (lvl - xa) * this.xfade;
      else if (xb !== undefined) lvl = lvl + (xb - lvl) * this.xfade;
      c.level.gain.setTargetAtTime(tr.mute && this.playing ? 0 : Math.pow(lvl / 108, 2), now, 0.015);
      // only voices that already sound: one that is scheduled ahead starts with its own locks
      for (const v of s.voices) {
        if (v.start > now || now >= v.end || v.cutAt <= now) continue;
        v.src.playbackRate.setTargetAtTime(pitchRatio(this.value(t, 0, now)) * v.rateAbs, now, 0.01);
        v.vol.gain.setTargetAtTime(Math.min(6, Math.pow(p[15] / 64, 2) * v.gain), now, 0.015);
      }
      if (tr.machine === 'thru' || tr.machine === 'neighbor') {
        const vol = tr.machine === 'thru' ? this.value(t, 1, now) : 64;
        c.inVol.gain.setTargetAtTime(Math.pow(vol / 64, 2) * Math.pow(p[15] / 64, 2), now, 0.02);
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
      c.level.connect(nextIsNeighbor ? this.chains[t + 1].inVol : this.master);
      if (tracks[t].machine === 'thru' && this.mic) this.mic.connect(c.inVol);
      if (tracks[t].machine !== 'thru' && tracks[t].machine !== 'neighbor') { c.gate.gain.cancelScheduledValues(0); c.gate.gain.value = 0; }
    }
    this.recRewire();
  }

  // ---------- track recorders (R1–R8) ----------
  // Each track has a recorder that taps INPUT (mic), a track's output (T1–T8) or MAIN.
  // Recording is sample-accurate in an AudioWorklet; the result goes to onRecorded(n, channels44k).
  recSourceNode(src) {
    if (src === 'in') return this.mic || null;
    if (src === 'main') return this.master;
    return this.chains[src] ? this.chains[src].level : null;
  }

  recRewire() {
    if (!this.recs) return;
    this.recs.forEach((r, n) => { if (r) { r.src = undefined; this.recConnect(n); } });
  }

  recConnect(n) {
    const r = this.recs[n];
    const want = this.track(n).rec.src;
    if (r.src === want && r.srcNode) return;
    if (r.srcNode) { try { r.srcNode.disconnect(r.node); } catch (e) { /* already gone */ } }
    r.src = want;
    r.srcNode = this.recSourceNode(want);
    if (r.srcNode) r.srcNode.connect(r.node);
  }

  async recorder(n) {
    this.ensure();
    if (!(await this.recReady)) throw new Error('Recording needs a newer browser (AudioWorklet)');
    if (!this.recs) this.recs = Array(TRACKS).fill(null);
    if (!this.recs[n]) {
      const node = new AudioWorkletNode(this.ctx, 'rec-tap', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
      });
      node.connect(this.recSink);
      const r = { node, src: undefined, srcNode: null, state: 'idle', startAt: 0 };
      node.port.onmessage = e => {
        if (e.data.cmd !== 'done') return;
        r.state = 'idle';
        const ch = this.recFinish(n, e.data.channels, e.data.sampleRate);
        if (this.onRecorded) this.onRecorded(n, ch);
        if (this.onRecState) this.onRecState(n, 'idle');
      };
      this.recs[n] = r;
    }
    this.recConnect(n);
    return this.recs[n];
  }

  recState(n) { return this.recs && this.recs[n] ? this.recs[n].state : 'idle'; }

  // start time quantized to the sequencer grid (QREC); steps = 0 → pattern length
  recQuantTime(qrec) {
    const now = this.ctx.currentTime + 0.01;
    if (!this.playing || qrec === 255) return now;
    const steps = qrec === 0 ? this.pattern().length : Number((QUANT_MODES.find(q => q[0] === qrec) || [0, '1'])[1]);
    const stepDur = this.baseStep() / SCALES[this.pattern().scale].f;
    const grid = steps * stepDur;
    const k = Math.ceil((now - this.startTime) / grid - 1e-6);
    return this.startTime + Math.max(0, k) * grid;
  }

  // start recording on track n's recorder. at: AudioContext time (null = now / quantized)
  async recStart(n, at = null, lenSteps = null) {
    const r = await this.recorder(n);
    const set = this.track(n).rec;
    if (set.src === 'in' && !this.mic) await this.enableInput();
    if (!r.srcNode) this.recConnect(n);
    const t0 = at ?? this.recQuantTime(set.qrec);
    const len = lenSteps ? lenSteps * this.baseStep() : set.rlen >= 64 ? 60 : set.rlen * this.baseStep(); // MAX = 60 s
    r.node.port.postMessage({ cmd: 'start', at: t0, max: Math.round(len * this.ctx.sampleRate) });
    r.state = 'rec';
    r.startAt = t0;
    r.len = len;
    if (this.onRecState) this.onRecState(n, 'rec', t0, len);
  }

  recStop(n, at = null) {
    const r = this.recs && this.recs[n];
    if (!r || r.state !== 'rec') return;
    r.node.port.postMessage({ cmd: 'stop', at: at ?? this.ctx.currentTime });
  }

  // resample to 44.1 kHz and apply FIN / FOUT (in steps)
  recFinish(n, channels, rate) {
    let out = channels;
    if (rate !== 44100 && channels[0].length) {
      const len = Math.max(1, Math.round(channels[0].length * 44100 / rate));
      const k = rate / 44100;
      out = channels.map(c => {
        const o = new Float32Array(len);
        for (let i = 0; i < len; i++) {
          const x = i * k, j = Math.floor(x), f = x - j;
          o[i] = (c[j] || 0) * (1 - f) + (c[j + 1] ?? c[j] ?? 0) * f;
        }
        return o;
      });
    }
    const set = this.track(n).rec;
    const frames = out[0].length;
    const fade = (steps, fin) => {
      const m = Math.min(frames, Math.round(steps * this.baseStep() * 44100));
      for (const c of out) for (let i = 0; i < m; i++) {
        const g = i / m;
        if (fin) c[i] *= g; else c[frames - 1 - i] *= g;
      }
    };
    if (set.fin) fade(set.fin, true);
    if (set.fout) fade(set.fout, false);
    // mono if both channels are identical (mic input)
    if (out.length === 2 && out[0].every((v, i) => v === out[1][i])) out = [out[0]];
    return out;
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
    this.st.forEach((s, t) => { Object.assign(s, this.freshTrackState(), { nextTime: t0, voice: s.voice, voices: s.voices }); });
    this.queue = [];
    this.timer = setInterval(() => this.schedule(), TICK_MS);
    this.schedule();
  }

  // Play sections one after another. FILL is on during the last round of each section.
  startSong(list, i = 0) {
    this.bank = list[i].bank;
    this.patternIndex = list[i].pattern;
    this.song = { list, i, n: 0, fill: false };
    this.songFill();
    this.start();
  }
  songFill() {
    const g = this.song;
    g.fill = g.i < g.list.length - 1 && g.n === g.list[g.i].plays - 1;
  }
  // the pattern has come round: next round, next section, or the end (returns false)
  songTick() {
    const g = this.song;
    if (this.nextPattern) { this.song = null; return true; } // cued by hand: leave the song
    if (++g.n >= g.list[g.i].plays) {
      if (++g.i >= g.list.length) return false;
      g.n = 0;
      this.nextPattern = { bank: g.list[g.i].bank, pattern: g.list[g.i].pattern };
    }
    this.songFill();
    return true;
  }

  stop() {
    this.playing = false;
    this.song = null;
    this.st.forEach(s => { s.live = null; s.skip = null; });
    this.nextPattern = null;
    clearInterval(this.timer);
    this.queue = [];
    this.uiSteps.fill(-1);
    const now = this.ctx ? this.ctx.currentTime : 0;
    for (let t = 0; t < TRACKS; t++) {
      this.release(t, now, 0.03);
      const s = this.st[t];
      s.locks = {}; s.slides = {}; s.pending = []; s.trigs = []; s.trigTime = -1;
      if (this.chains) { const g = this.chains[t].gate.gain; g.cancelScheduledValues(now); g.setTargetAtTime(0, now, 0.02); }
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

  // trigs with early micro timing sound before their step, so look further ahead for them
  microLead() {
    let lead = 0;
    this.pattern().tracks.forEach((tr, t) => {
      let m = 0;
      for (const k in tr.steps) if (tr.steps[k].micro < m) m = tr.steps[k].micro;
      if (m) lead = Math.max(lead, (-m / 24) * this.baseStep() / this.trackScale(t));
    });
    return lead;
  }

  schedule() {
    const until = this.ctx.currentTime + LOOKAHEAD + this.microLead();
    for (let guard = 0; guard < 2000; guard++) {
      let tmin = this.mNext, who = -1;
      for (let t = 0; t < TRACKS; t++) if (this.st[t].nextTime < tmin - 1e-9) { tmin = this.st[t].nextTime; who = t; }
      if (tmin >= until) break;
      if (who < 0) { if (this.masterTick() === false) return; } else this.trackTick(who);
    }
  }

  masterTick() {
    const T = this.mNext;
    const p = this.pattern();
    if (this.mStep >= p.length) {
      if (this.song && !this.songTick()) { // the song is over: let the last steps sound, then stop
        clearInterval(this.timer);
        const g = this.song;
        setTimeout(() => { if (this.song === g) { this.stop(); if (this.onSongEnd) this.onSongEnd(); } }, Math.max(0, (T - this.ctx.currentTime) * 1000));
        return false;
      }
      this.mStep = 0;
      const changed = !!this.nextPattern;
      if (changed) {
        this.bank = this.nextPattern.bank;
        this.patternIndex = this.nextPattern.pattern;
        this.nextPattern = null;
        this.st.forEach(s => { s.loop = 0; });
        if (this.onPatternChange) setTimeout(() => this.onPatternChange(this.bank, this.patternIndex), Math.max(0, (T - this.ctx.currentTime) * 1000));
      }
      this.st.forEach(s => { if (s.step !== 0 && !changed) s.loop++; s.step = 0; s.nextTime = T; });
    }
    if (this.click && this.mStep % 4 === 0 && T > this.ctx.currentTime - 0.1) this.tick(T, this.mStep === 0);
    this.mStep++;
    this.mNext = T + this.baseStep() / SCALES[this.pattern().scale].f;
  }

  // metronome click: straight to the output, so it is never resampled
  tick(time, accent) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(accent ? 0.35 : 0.2, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    o.connect(g).connect(this.ctx.destination);
    o.start(time); o.stop(time + 0.06);
  }

  // ---------- live playing ----------
  // Play a track right now (pads). Sequenced trigs that are already scheduled still play.
  padHit(t, locks = {}) {
    this.ensure();
    const time = this.ctx.currentTime + 0.003;
    this.enqueueLocks(t, time, locks, {});
    this.trigger(t, { locks }, time);
  }

  // The step closest to what is being heard now on track t: {bank, pattern, step, micro, next}.
  // next = that step has not been scheduled yet.
  liveStep(t) {
    if (!this.playing) return null;
    const s = this.st[t];
    const at = this.ctx.currentTime - Math.min(0.3, this.ctx.outputLatency || this.ctx.baseLatency || 0);
    const cands = [...s.log];
    const wraps = this.mStep >= this.pattern().length && s.nextTime >= this.mNext - 1e-6;
    if (!(wraps && this.nextPattern)) {
      cands.push({ bank: this.bank, pattern: this.patternIndex, step: wraps ? 0 : s.step, time: s.nextTime, dur: this.baseStep() / this.trackScale(t), next: true });
    }
    let best = null, d = Infinity;
    for (const c of cands) {
      const swing = this.project.banks[c.bank].patterns[c.pattern].swing;
      const heard = c.time + (c.step % 2 === 1 ? (swing / 50) * c.dur : 0);
      if (Math.abs(at - heard) < d) { d = Math.abs(at - heard); best = { ...c, micro: Math.max(-23, Math.min(23, Math.round(((at - heard) / c.dur) * 24))) }; }
    }
    return best;
  }
  // the note was just played by hand: don't play it again when its step comes up in a moment
  skipStep(t, c) { if (c.next) this.st[t].skip = { step: c.step, time: c.time }; }

  trackTick(t) {
    const s = this.st[t];
    const T = s.nextTime;
    const dur = this.baseStep() / this.trackScale(t);
    // steps missed while the timer was frozen (phone locked, app switched) are dropped, not played in a burst
    const skip = s.skip && s.skip.step === s.step && Math.abs(s.skip.time - T) < 0.01;
    if (skip) s.skip = null;
    else if (T > this.ctx.currentTime - 0.1) this.playStep(t, s.step, T, dur);
    s.log.push({ bank: this.bank, pattern: this.patternIndex, step: s.step, time: T, dur });
    if (s.log.length > 24) s.log.shift();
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
      case 1: r = this.fill || !!(this.song && this.song.fill); break;
      case 2: r = !(this.fill || (this.song && this.song.fill)); break;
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
    const rt = pat.tracks[t].rec;
    if (rt && rt[i] && this.onRecTrig) this.onRecTrig(t, Math.max(T, this.ctx.currentTime + 0.002));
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
    this.enqueueLocks(t, time, locks, slides);
    if (step.kind === 'lock') return;
    if (tr.mute) return;
    const n = Math.max(1, Math.min(8, step.count || 1));
    for (let k = 0; k < n; k++) this.trigger(t, step, time + (k * dur) / n, dur / n);
  }

  enqueueLocks(t, time, locks, slides) {
    const q = this.st[t].pending;
    let at = q.length;
    while (at > 0 && q[at - 1].time > time) at--; // micro timing can swap the order of two steps
    q.splice(at, 0, { time, locks, slides });
  }

  // ---------- voices ----------
  trigger(t, step, time, dur = this.baseStep()) {
    this.ensure();
    const tr = this.track(t);
    const s = this.st[t];
    const locks = step ? step.locks : {};
    const p = i => this.value(t, i, time, locks);
    s.trigs.push(time); s.trigs.sort((x, y) => x - y);
    const c = this.chains[t];
    c.fx1.trig(time); c.fx2.trig(time);

    const atk = envTime(p(12)), holdV = p(13), relV = p(14);
    if (tr.machine === 'thru' || tr.machine === 'neighbor') {
      const g = c.gate.gain;
      g.cancelScheduledValues(time);
      g.setValueAtTime(g.value, time);
      g.linearRampToValueAtTime(1, time + Math.max(0.003, atk));
      if (holdV < 127) {
        const he = time + Math.max(0.003, atk) + envTime(holdV);
        g.setValueAtTime(1, he);
        g.linearRampToValueAtTime(0, he + Math.max(0.005, relV < 127 ? envTime(relV) : 0.01));
      }
      return;
    }
    if (tr.machine === 'pickup') return;

    const slotIndex = locks.slot !== undefined ? locks.slot : tr.sample;
    const meta = sampleAt(this.project, slotIndex);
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
    const pitch = pitchRatio(p(0));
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
        { chain: time, atk, holdV, relV, vol: p(15), ptch: p(0), gain, lin: (tr.ampSetup || [1])[0] === 0 });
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
    const s = this.st[t];
    this.release(t, time, 0.004, e.chain);
    // a later trig that is already scheduled (while playing pads) takes over when it starts
    const next = Math.min(...s.voices.filter(v => v.chain > e.chain).map(v => v.chain));
    if (next <= time) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = pitchRatio(e.ptch) * rateAbs;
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
    const voice = { src, env, vol, end, rateAbs, gain: e.gain, start: time, chain: e.chain };
    s.voices.push(voice);
    src.onended = () => {
      if (s.voice === voice) s.voice = null;
      const k = s.voices.indexOf(voice);
      if (k >= 0) s.voices.splice(k, 1);
    };
    s.voice = voice;
    if (Number.isFinite(next)) this.cut(voice, next, 0.004);
  }

  // Tracks are monophonic: a new voice at `time` cuts every voice of the track — also retrigs
  // that were scheduled ahead and haven't started yet (they would otherwise still play).
  // chain: leave voices of trigs after this time alone (default: cut everything).
  release(t, time, fade, chain = Infinity) {
    const s = this.st[t];
    for (const v of s.voices) if (v.chain <= chain) this.cut(v, time, fade);
    s.voice = null;
  }
  cut(v, time, fade) {
    if (v.cutAt !== undefined && v.cutAt <= time) return;
    try {
      if (v.start >= time) {
        v.src.stop(Math.max(time, this.ctx.currentTime)); // never starts
      } else {
        v.env.gain.cancelScheduledValues(time);
        v.env.gain.setTargetAtTime(0, time, fade / 3);
        v.src.stop(time + fade + 0.02);
      }
      v.cutAt = time;
    } catch (e) { /* already stopped */ }
  }

  preview(t, step) {
    this.ensure();
    const time = this.ctx.currentTime + 0.005;
    this.enqueueLocks(t, time, step ? { ...step.locks } : {}, {});
    this.trigger(t, step || null, time);
  }

  previewSample(index) {
    const s = sampleAt(this.project, index);
    if (!s || !this.buffers.get(s.id)) return null;
    const ctx = this.ensure();
    if (this.pv) { try { this.pv.stop(); } catch (e) { /* */ } }
    const src = ctx.createBufferSource();
    src.buffer = this.buffers.get(s.id);
    src.connect(this.preBus);
    src.start();
    this.pv = src;
    return src;
  }
}
