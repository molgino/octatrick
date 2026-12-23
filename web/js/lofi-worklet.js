// LO-FI effect: distortion, sample-rate reduction, bit reduction, amplitude modulation.
class LoFi extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'dist', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'amf', defaultValue: 0, minValue: 0, maxValue: 5000, automationRate: 'k-rate' },
      { name: 'srr', defaultValue: 1, minValue: 1, maxValue: 64, automationRate: 'k-rate' },
      { name: 'bits', defaultValue: 16, minValue: 1, maxValue: 16, automationRate: 'k-rate' },
      { name: 'amd', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }
  constructor() {
    super();
    this.hold = [0, 0];
    this.count = 0;
    this.phase = 0;
  }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    const dist = p.dist[0], srr = Math.round(p.srr[0]), q = Math.pow(2, p.bits[0] - 1), amd = p.amd[0];
    const inc = p.amf[0] / sampleRate;
    const drive = 1 + dist * 30;
    const n = out[0].length;
    for (let i = 0; i < n; i++) {
      if (this.count <= 0) {
        for (let c = 0; c < out.length; c++) {
          const x = inp.length ? (inp[Math.min(c, inp.length - 1)] || [])[i] || 0 : 0;
          let y = dist > 0 ? Math.tanh(x * drive) / Math.tanh(drive) : x;
          y = Math.round(y * q) / q;
          this.hold[c] = y;
        }
        this.count = srr;
      }
      this.count--;
      this.phase = (this.phase + inc) % 1;
      const am = 1 - amd * 0.5 * (1 - Math.cos(2 * Math.PI * this.phase));
      for (let c = 0; c < out.length; c++) out[c][i] = this.hold[c] * am;
    }
    return true;
  }
}
registerProcessor('lofi', LoFi);

// ---------- Octatrack-style multimode filter ----------
// Two cascaded 2-pole (12 dB/oct) state-variable filters, high-pass then low-pass, with input
// drive (FILTER SETUP DIST) and a saturating resonance loop that can scream at high Q.
// A trig envelope (DEPTH/ATK/DEC) sweeps both cutoffs; trigs arrive as {t: contextTime}.
class OtFilter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const k = (name, def, min, max) => ({ name, defaultValue: def, minValue: min, maxValue: max, automationRate: 'k-rate' });
    return [k('hp', 10, 5, 20000), k('lp', 20000, 20, 20000), k('res', 0, 0, 1), k('drive', 0, 0, 1),
      k('env', 0, -6, 6), k('atk', 0.002, 0.0005, 4), k('dec', 0.2, 0.005, 8)];
  }
  constructor() {
    super();
    this.s = [[0, 0, 0, 0], [0, 0, 0, 0]]; // per channel: hp ic1, ic2, lp ic1, ic2
    this.env = 0; this.stage = 0;
    this.trigs = []; // frames of the trigs to come (several can be scheduled ahead)
    this.port.onmessage = e => { this.trigs.push(Math.round(e.data.t * sampleRate)); this.trigs.sort((a, b) => a - b); };
  }
  process(inputs, outputs, P) {
    const inp = inputs[0], out = outputs[0], n = out[0].length;
    const res = P.res[0], drive = P.drive[0], envAmt = P.env[0];
    const k = 2 - 1.98 * res;                // damping: 2 (no res) .. 0.02 (near self-oscillation)
    const pre = 1 + drive * 12;
    const post = 1 / Math.tanh(Math.min(pre, 3)) * (drive > 0 ? 0.9 : 1);
    const aInc = 1 / (P.atk[0] * sampleRate), dMul = Math.exp(-1 / (P.dec[0] * sampleRate / 3));
    const nyq = sampleRate * 0.45;
    let gHp = 0, gLp = 0, lastOct = NaN;
    for (let i = 0; i < n; i++) {
      while (this.trigs.length && currentFrame + i >= this.trigs[0]) { this.trigs.shift(); this.stage = 1; }
      if (this.stage === 1) { this.env += aInc; if (this.env >= 1) { this.env = 1; this.stage = 2; } }
      else if (this.stage === 2) { this.env *= dMul; if (this.env < 1e-4) { this.env = 0; this.stage = 0; } }
      const oct = this.env * envAmt;
      if (oct !== lastOct) {
        const m = Math.pow(2, oct);
        gHp = Math.tan(Math.PI * Math.min(nyq, Math.max(5, P.hp[0] * m)) / sampleRate);
        gLp = Math.tan(Math.PI * Math.min(nyq, Math.max(20, P.lp[0] * m)) / sampleRate);
        lastOct = oct;
      }
      for (let c = 0; c < out.length; c++) {
        const src = inp.length ? inp[Math.min(c, inp.length - 1)] : null;
        let x = src ? src[i] : 0;
        if (drive > 0) x = Math.tanh(x * pre) * post;
        const s = this.s[c];
        // high-pass (TPT SVF)
        let hp = (x - (k + gHp) * s[0] - s[1]) / (1 + gHp * (gHp + k));
        let bp = gHp * hp + s[0]; s[0] = gHp * hp + bp;
        let lp = gHp * bp + s[1]; s[1] = gHp * bp + lp;
        const y1 = hp;
        // low-pass with saturating band-pass state (resonance grit)
        hp = (y1 - (k + gLp) * s[2] - s[3]) / (1 + gLp * (gLp + k));
        bp = gLp * hp + s[2]; s[2] = Math.tanh(gLp * hp + bp);
        lp = gLp * bp + s[3]; s[3] = gLp * bp + lp;
        out[c][i] = lp;
      }
    }
    return true;
  }
}
registerProcessor('otfilter', OtFilter);

// ---------- Octatrack-style compressor ----------
// Feed-forward, hard knee, no look-ahead. The peak detector (or RMS with COMP SETUP RMS) with
// fast attack/release rides individual waveform cycles, which gives the pumping, gritty sound;
// the make-up gain then runs into a soft clipper. MIX blends dry and compressed (parallel).
class OtComp extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    const k = (name, def, min, max) => ({ name, defaultValue: def, minValue: min, maxValue: max, automationRate: 'k-rate' });
    return [k('atk', 0.001, 0.00002, 1), k('rel', 0.1, 0.002, 4), k('thr', -20, -60, 0), k('ratio', 4, 1, 100),
      k('gain', 1, 0, 32), k('mix', 1, 0, 1), k('rms', 0, 0, 1)];
  }
  constructor() { super(); this.lev = 0; this.ms = 0; }
  process(inputs, outputs, P) {
    const inp = inputs[0], out = outputs[0], n = out[0].length;
    const aC = Math.exp(-1 / (P.atk[0] * sampleRate)), rC = Math.exp(-1 / (P.rel[0] * sampleRate));
    const thr = Math.pow(10, P.thr[0] / 20), slope = 1 - 1 / P.ratio[0];
    const mk = P.gain[0], mix = P.mix[0], rms = P.rms[0] > 0.5;
    const msC = Math.exp(-1 / (0.01 * sampleRate));
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (let c = 0; c < inp.length; c++) peak = Math.max(peak, Math.abs(inp[c][i]));
      let det = peak;
      if (rms) { this.ms = msC * this.ms + (1 - msC) * peak * peak; det = Math.sqrt(this.ms) * 1.41; }
      this.lev = det > this.lev ? aC * this.lev + (1 - aC) * det : rC * this.lev + (1 - rC) * det;
      const g = this.lev > thr ? Math.pow(this.lev / thr, -slope) : 1;
      for (let c = 0; c < out.length; c++) {
        const x = inp.length ? inp[Math.min(c, inp.length - 1)][i] : 0;
        let y = x * g * mk;
        const a = Math.abs(y);
        if (a > 0.6) y = Math.sign(y) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4)); // soft clip above -4.4 dBFS
        out[c][i] = x * (1 - mix) + y * mix;
      }
    }
    return true;
  }
}
registerProcessor('otcomp', OtComp);
