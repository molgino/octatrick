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
