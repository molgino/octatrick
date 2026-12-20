// Web Audio versions of the Octatrack track effects. Each effect takes its six raw 0..127
// parameter values (same order and range as on the Octatrack) through set(p, time).
// They are approximations of the Octatrack algorithms, tuned to respond the same way.

const hz = (v, lo = 20, hi = 20000) => lo * Math.pow(hi / lo, Math.max(0, Math.min(127, v)) / 127);
const bip = v => (v - 64) / 64;
const SMOOTH = 0.015;
const setP = (param, value, time) => param.setTargetAtTime(value, time, SMOOTH);

class Base {
  constructor(ctx) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.last = [];
    this.nodes = [];
  }
  // dry/wet helper: input → dry → output, and wet path returned for the effect to feed
  dryWet() {
    this.dry = this.ctx.createGain();
    this.wet = this.ctx.createGain();
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);
  }
  mix(m, time) { setP(this.dry.gain, Math.cos(m * Math.PI / 2), time); setP(this.wet.gain, Math.sin(m * Math.PI / 2), time); }
  set(p, time) {
    if (this.last.length && p.every((v, i) => v === this.last[i])) return;
    this.apply(p, time, this.last);
    this.last = [...p];
  }
  apply() {}
  trig() {}
  lfo(rate, depth) {
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.frequency.value = rate; g.gain.value = depth;
    o.connect(g); o.start();
    this.nodes.push(o);
    return { osc: o, gain: g };
  }
  dispose() {
    for (const n of this.nodes) { try { n.stop(); } catch (e) { /* not started */ } }
    try { this.input.disconnect(); this.output.disconnect(); } catch (e) { /* ignore */ }
  }
}

class Off extends Base {
  constructor(ctx) { super(ctx); this.input.connect(this.output); }
}

// FILTER: BASE (high-pass), WDTH (low-pass = base + width), Q, DEPTH/ATK/DEC envelope per trig
class Filter extends Base {
  constructor(ctx) {
    super(ctx);
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass';
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass';
    this.input.connect(this.hp).connect(this.lp).connect(this.output);
  }
  apply(p, t) {
    const [base, width, q] = p;
    setP(this.hp.frequency, base === 0 ? 10 : hz(base), t);
    setP(this.lp.frequency, hz(Math.min(127, base + width)), t);
    setP(this.lp.Q, 0.6 + (q / 127) * 18, t);
    setP(this.hp.Q, 0.6 + (q / 127) * 8, t);
  }
  trig(time) {
    const [, , , depth, atk, dec] = this.last;
    if (depth === undefined || depth === 64) return;
    const cents = bip(depth) * 6000;
    const a = Math.pow(atk / 127, 2) * 2 + 0.002;
    const d = Math.pow(dec / 127, 2) * 3 + 0.01;
    for (const f of [this.lp, this.hp]) {
      f.detune.cancelScheduledValues(time);
      f.detune.setValueAtTime(0, time);
      f.detune.linearRampToValueAtTime(cents, time + a);
      f.detune.setTargetAtTime(0, time + a, d / 3);
    }
  }
}

class Eq extends Base {
  constructor(ctx) {
    super(ctx);
    this.b = [ctx.createBiquadFilter(), ctx.createBiquadFilter()];
    this.b.forEach(f => { f.type = 'peaking'; });
    this.input.connect(this.b[0]).connect(this.b[1]).connect(this.output);
  }
  apply(p, t) {
    for (let k = 0; k < 2; k++) {
      setP(this.b[k].frequency, hz(p[k * 3], 30, 16000), t);
      this.b[k].gain.setTargetAtTime(bip(p[k * 3 + 1]) * 18, t, SMOOTH);
      setP(this.b[k].Q, 0.3 + (p[k * 3 + 2] / 127) * 10, t);
    }
  }
}

class DjEq extends Base {
  constructor(ctx) {
    super(ctx);
    this.lo = ctx.createBiquadFilter(); this.lo.type = 'lowshelf';
    this.mid = ctx.createBiquadFilter(); this.mid.type = 'peaking'; this.mid.frequency.value = 1000; this.mid.Q.value = 0.7;
    this.hi = ctx.createBiquadFilter(); this.hi.type = 'highshelf';
    this.input.connect(this.lo).connect(this.mid).connect(this.hi).connect(this.output);
  }
  apply(p, t) {
    const g = v => (v < 64 ? -60 * Math.pow((64 - v) / 64, 0.6) : bip(v) * 12); // full cut = kill
    setP(this.lo.frequency, hz(p[0], 40, 600), t);
    setP(this.hi.frequency, hz(p[1], 1500, 16000), t);
    this.lo.gain.setTargetAtTime(g(p[2]), t, SMOOTH);
    this.mid.gain.setTargetAtTime(g(p[3]), t, SMOOTH);
    this.hi.gain.setTargetAtTime(g(p[4]), t, SMOOTH);
  }
}

class Phaser extends Base {
  constructor(ctx) {
    super(ctx);
    this.dryWet();
    this.ap = Array.from({ length: 6 }, () => { const f = ctx.createBiquadFilter(); f.type = 'allpass'; f.Q.value = 0.5; return f; });
    this.fb = ctx.createGain();
    this.fbDelay = ctx.createDelay(0.01); this.fbDelay.delayTime.value = 0.0005;
    let n = this.input;
    for (const f of this.ap) { n.connect(f); n = f; }
    n.connect(this.wet);
    n.connect(this.fb).connect(this.fbDelay).connect(this.ap[0]);
    this.mod = this.lfo(0.5, 0);
    this.ap.forEach(f => this.mod.gain.connect(f.detune));
    this.pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  }
  apply(p, t) {
    const [cntr, dep, spd, fb, , mix] = p;
    this.ap.forEach((f, i) => setP(f.frequency, hz(cntr, 100, 8000) * (1 + i * 0.35), t));
    setP(this.mod.gain.gain, (dep / 127) * 2400, t);
    setP(this.mod.osc.frequency, 0.02 + Math.pow(spd / 127, 2) * 8, t);
    setP(this.fb.gain, (fb / 127) * 0.85, t);
    this.mix(mix / 127, t);
  }
}

// FLANGER and CHORUS: modulated short delays with feedback
class ModDelay extends Base {
  constructor(ctx, chorus) {
    super(ctx);
    this.chorus = chorus;
    this.dryWet();
    this.d = ctx.createDelay(0.1);
    this.fb = ctx.createGain();
    this.input.connect(this.d).connect(this.wet);
    this.d.connect(this.fb).connect(this.d);
    this.mod = this.lfo(0.3, 0);
    this.mod.gain.connect(this.d.delayTime);
    if (chorus) {
      this.d2 = ctx.createDelay(0.1);
      this.mod2 = this.lfo(0.37, 0);
      this.mod2.gain.connect(this.d2.delayTime);
      this.input.connect(this.d2).connect(this.wet);
    }
  }
  apply(p, t) {
    const [del, dep, spd, fb, , mix] = p;
    const base = this.chorus ? 0.008 + (del / 127) * 0.03 : 0.0005 + (del / 127) * 0.008;
    const depth = base * 0.9 * (dep / 127);
    const rate = 0.02 + Math.pow(spd / 127, 2) * 6;
    setP(this.d.delayTime, base, t);
    setP(this.mod.gain.gain, depth, t);
    setP(this.mod.osc.frequency, rate, t);
    setP(this.fb.gain, this.chorus ? (fb / 127) * 0.6 : bip(fb) * 0.92, t);
    if (this.chorus) {
      setP(this.d2.delayTime, base * 1.3, t);
      setP(this.mod2.gain.gain, depth, t);
      setP(this.mod2.osc.frequency, rate * 1.13, t);
    }
    this.mix(mix / 127, t);
  }
}

// SPATIALIZER: mid/side width with filtered side signal
class Spatializer extends Base {
  constructor(ctx) {
    super(ctx);
    const sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2);
    this.inp = ctx.createGain();
    this.input.connect(this.inp).connect(sp);
    // side = (L - R) / 2 ; mid = (L + R) / 2
    this.mid = ctx.createGain(); this.side = ctx.createGain();
    const l2m = ctx.createGain(), r2m = ctx.createGain(), l2s = ctx.createGain(), r2s = ctx.createGain();
    l2m.gain.value = 0.5; r2m.gain.value = 0.5; l2s.gain.value = 0.5; r2s.gain.value = -0.5;
    sp.connect(l2m, 0); sp.connect(r2m, 1); sp.connect(l2s, 0); sp.connect(r2s, 1);
    l2m.connect(this.mid); r2m.connect(this.mid); l2s.connect(this.side); r2s.connect(this.side);
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass';
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass';
    this.width = ctx.createGain();
    this.side.connect(this.hp).connect(this.lp).connect(this.width);
    const sideNeg = ctx.createGain(); sideNeg.gain.value = -1;
    this.mid.connect(mg, 0, 0); this.mid.connect(mg, 0, 1);
    this.width.connect(mg, 0, 0); this.width.connect(sideNeg).connect(mg, 0, 1);
    this.dry = ctx.createGain(); this.wetG = ctx.createGain();
    this.input.connect(this.dry).connect(this.output);
    mg.connect(this.wetG).connect(this.output);
  }
  apply(p, t) {
    const [inp, dpth, wdth, hp, lp, send] = p;
    setP(this.inp.gain, inp / 127, t);
    setP(this.width.gain, (wdth / 127) * 3 * (0.3 + dpth / 127), t);
    setP(this.hp.frequency, hz(hp), t);
    setP(this.lp.frequency, hz(lp), t);
    const m = send / 127;
    setP(this.dry.gain, 1 - m, t);
    setP(this.wetG.gain, m, t);
  }
}

class Comb extends Base {
  constructor(ctx) {
    super(ctx);
    this.dryWet();
    this.d = ctx.createDelay(0.1);
    this.fb = ctx.createGain();
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass';
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass';
    this.input.connect(this.d);
    this.d.connect(this.lp).connect(this.fb).connect(this.d);
    this.d.connect(this.hp).connect(this.wet);
  }
  apply(p, t) {
    const [ptch, tune, lp, hp, fb, mix] = p;
    const f = 220 * Math.pow(2, (ptch - 64) / 12 + bip(tune) / 12);
    setP(this.d.delayTime, Math.min(0.099, 1 / f), t);
    setP(this.lp.frequency, hz(lp), t);
    setP(this.hp.frequency, hz(hp), t);
    setP(this.fb.gain, (fb / 127) * 0.97, t);
    this.mix(mix / 127, t);
  }
}

class Compressor extends Base {
  constructor(ctx) {
    super(ctx);
    this.dryWet();
    this.c = ctx.createDynamicsCompressor();
    this.mk = ctx.createGain();
    this.input.connect(this.c).connect(this.mk).connect(this.wet);
  }
  apply(p, t) {
    const [atk, rel, thrs, rat, gain, mix] = p;
    this.c.attack.setValueAtTime(0.0003 + Math.pow(atk / 127, 2) * 0.3, t);
    this.c.release.setValueAtTime(0.01 + Math.pow(rel / 127, 2) * 2, t);
    this.c.threshold.setValueAtTime(-(thrs / 127) * 50, t);
    this.c.ratio.setValueAtTime(1 + (rat / 127) * 19, t);
    setP(this.mk.gain, Math.pow(10, ((gain / 127) * 24) / 20), t);
    this.mix(mix / 127, t);
  }
}

// Octatrack-style versions (AudioWorklet, see lofi-worklet.js). Used once the worklet module has
// loaded; the Web Audio versions above are the fallback.
class OtFilterFx extends Base {
  constructor(ctx) {
    super(ctx);
    this.w = new AudioWorkletNode(ctx, 'otfilter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    this.input.connect(this.w).connect(this.output);
    this.drive = 0;
  }
  setup(st) {
    const d = (st && st[5]) || 0; // FILTER SETUP DIST
    if (d !== this.drive) { this.drive = d; this.w.parameters.get('drive').setValueAtTime(d / 127, this.ctx.currentTime); }
  }
  apply(p, t) {
    const [base, width, q, depth, atk, dec] = p;
    const P = this.w.parameters;
    P.get('hp').setTargetAtTime(base === 0 ? 5 : hz(base), t, SMOOTH);
    P.get('lp').setTargetAtTime(hz(Math.min(127, base + width)), t, SMOOTH);
    P.get('res').setValueAtTime(Math.pow(q / 127, 0.7), t);
    P.get('env').setValueAtTime(bip(depth) * 5, t);
    P.get('atk').setValueAtTime(Math.pow(atk / 127, 2) * 2 + 0.001, t);
    P.get('dec').setValueAtTime(Math.pow(dec / 127, 2) * 3 + 0.01, t);
  }
  trig(time) { if (this.last.length && this.last[3] !== 64) this.w.port.postMessage({ t: time }); }
}

class OtCompFx extends Base {
  constructor(ctx) {
    super(ctx);
    this.w = new AudioWorkletNode(ctx, 'otcomp', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    this.input.connect(this.w).connect(this.output);
  }
  setup(st) {
    const r = st && st[0] ? 1 : 0; // COMP SETUP RMS
    if (r !== this.rms) { this.rms = r; this.w.parameters.get('rms').setValueAtTime(r, this.ctx.currentTime); }
  }
  apply(p, t) {
    const [atk, rel, thrs, rat, gain, mix] = p;
    const P = this.w.parameters;
    P.get('atk').setValueAtTime(0.00003 + Math.pow(atk / 127, 2) * 0.3, t);   // ~0.03 ms .. 300 ms
    P.get('rel').setValueAtTime(0.005 + Math.pow(rel / 127, 2) * 2, t);
    P.get('thr').setValueAtTime(-(thrs / 127) * 48, t);
    P.get('ratio').setValueAtTime(rat >= 127 ? 100 : 1 + Math.pow(rat / 127, 2) * 30, t);
    P.get('gain').setValueAtTime(Math.pow(10, ((gain / 127) * 30) / 20), t);  // make-up 0..+30 dB
    P.get('mix').setValueAtTime(mix / 127, t);
  }
}

// LO-FI: distortion, sample-rate and bit reduction, amplitude modulation (AudioWorklet)
class LoFi extends Base {
  constructor(ctx) {
    super(ctx);
    this.w = null;
    this.input.connect(this.output);
    this.init();
  }
  init() {
    try {
      this.w = new AudioWorkletNode(this.ctx, 'lofi', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      this.input.disconnect();
      this.input.connect(this.w).connect(this.output);
    } catch (e) { this.w = null; } // worklet module not loaded yet: pass through and retry later
  }
  set(p, time) {
    if (!this.w) { this.init(); if (this.w) this.last = []; }
    super.set(p, time);
  }
  apply(p, t) {
    if (!this.w) return;
    const [dist, amf, srr, brr, amd] = p;
    const P = this.w.parameters;
    P.get('dist').setValueAtTime(dist / 127, t);
    P.get('amf').setValueAtTime(Math.pow(amf / 127, 2) * 2000, t);
    P.get('srr').setValueAtTime(1 + Math.round(Math.pow(srr / 127, 2) * 63), t);
    P.get('bits').setValueAtTime(16 - (brr / 127) * 14, t);
    P.get('amd').setValueAtTime(amd / 127, t);
  }
}

// DELAY (tempo synced): SEND into a feedback delay with BASE/WDTH filtering, VOL out
class Delay extends Base {
  constructor(ctx, engine) {
    super(ctx);
    this.engine = engine;
    this.input.connect(this.output);
    this.send = ctx.createGain();
    this.d = ctx.createDelay(6);
    this.fb = ctx.createGain();
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass';
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass';
    this.vol = ctx.createGain();
    this.input.connect(this.send).connect(this.d);
    this.d.connect(this.hp).connect(this.lp);
    this.lp.connect(this.fb).connect(this.d);
    this.lp.connect(this.vol).connect(this.output);
  }
  set(p, time) { // delay time follows the tempo, so always re-evaluate
    const bpm = this.engine.bpm();
    if (this.lastBpm !== bpm) { this.lastBpm = bpm; this.last = []; }
    super.set(p, time);
  }
  apply(p, t) {
    const [time, fb, vol, base, wdth, send] = p;
    const sec = Math.min(5.9, ((time + 1) / 128) * (240 / this.lastBpm));
    setP(this.d.delayTime, sec, t);
    setP(this.fb.gain, Math.min(1.0, (fb / 127) * 1.02), t);
    setP(this.vol.gain, vol / 127, t);
    setP(this.hp.frequency, base === 0 ? 10 : hz(base), t);
    setP(this.lp.frequency, hz(Math.min(127, base + wdth)), t);
    setP(this.send.gain, send / 127, t);
  }
}

// REVERBS: convolution with generated impulse responses
class Reverb extends Base {
  constructor(ctx, kind) {
    super(ctx);
    this.kind = kind; // 'plate' | 'spring' | 'dark'
    this.input.connect(this.output);
    this.send = ctx.createGain();
    this.conv = ctx.createConvolver();
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass';
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass';
    this.shelf = ctx.createBiquadFilter(); this.shelf.type = 'lowshelf'; this.shelf.frequency.value = 400;
    this.input.connect(this.send).connect(this.conv).connect(this.shelf).connect(this.hp).connect(this.lp).connect(this.output);
    this.irKey = '';
  }
  apply(p, t, prev) {
    const [time, damp, x, hp, lp, mix] = p;
    setP(this.hp.frequency, hz(hp), t);
    setP(this.lp.frequency, hz(lp), t);
    setP(this.send.gain, (mix / 127) * 0.8, t);
    if (this.kind === 'dark') {
      this.shelf.gain.setTargetAtTime((damp / 127) * 12, t, SMOOTH);
      this.shelf.frequency.setTargetAtTime(hz(x, 60, 1000), t, SMOOTH);
    }
    const key = `${time}:${this.kind === 'plate' ? damp : 0}`;
    if (key !== this.irKey) {
      this.irKey = key;
      clearTimeout(this.irTimer);
      this.irTimer = setTimeout(() => { this.conv.buffer = this.makeIR(time, this.kind === 'plate' ? damp : 40); }, prev.length ? 120 : 0);
    }
  }
  makeIR(time, damp) {
    const ctx = this.ctx, sr = ctx.sampleRate;
    const dark = this.kind === 'dark';
    const secs = (dark ? 0.6 : 0.25) + Math.pow(time / 127, 1.5) * (dark ? 12 : 7);
    const n = Math.floor(secs * sr);
    const b = ctx.createBuffer(2, n, sr);
    const cut = 1 - Math.exp(-2 * Math.PI * (dark ? 2500 : 12000 - (damp / 127) * 10000) / sr);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let y = 0;
      for (let i = 0; i < n; i++) {
        const tt = i / sr;
        let s = (Math.random() * 2 - 1) * Math.pow(1 - i / n, dark ? 2.2 : 3);
        if (this.kind === 'spring') s *= 0.6 + 0.4 * Math.sin(2 * Math.PI * (300 + 900 * Math.exp(-tt * 6)) * tt);
        y += cut * (s - y);
        d[i] = y * (tt < 0.004 ? tt / 0.004 : 1);
      }
    }
    return b;
  }
}

export function createFx(ctx, id, engine) {
  switch (id) {
    case 4: return engine && engine.dspReady ? new OtFilterFx(ctx) : new Filter(ctx);
    case 12: return new Eq(ctx);
    case 13: return new DjEq(ctx);
    case 16: return new Phaser(ctx);
    case 17: return new ModDelay(ctx, false);
    case 18: return new ModDelay(ctx, true);
    case 5: return new Spatializer(ctx);
    case 19: return new Comb(ctx);
    case 24: return engine && engine.dspReady ? new OtCompFx(ctx) : new Compressor(ctx);
    case 28: return new LoFi(ctx);
    case 8: return new Delay(ctx, engine);
    case 20: return new Reverb(ctx, 'plate');
    case 21: return new Reverb(ctx, 'spring');
    case 22: return new Reverb(ctx, 'dark');
    default: return new Off(ctx);
  }
}
