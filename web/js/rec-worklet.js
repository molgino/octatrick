// Track recorder: captures its (stereo) input between a start and a stop time, sample-accurately,
// and posts the recording back. Messages in:
//   {cmd:'start', at: seconds (AudioContext time), max: frames}
//   {cmd:'stop', at: seconds}
// Message out: {cmd:'done', channels:[Float32Array, Float32Array], sampleRate}
class RecTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.state = 'idle';   // idle | armed | rec
    this.chunks = [[], []];
    this.frames = 0;
    this.port.onmessage = e => {
      const m = e.data;
      if (m.cmd === 'start') {
        if (this.state === 'rec') this.finish(); // a new trig restarts the recording
        this.startAt = Math.round(m.at * sampleRate);
        this.max = m.max;
        this.stopAt = Infinity;
        this.chunks = [[], []];
        this.frames = 0;
        this.state = 'armed';
      } else if (m.cmd === 'stop') {
        if (this.state === 'armed') this.state = 'idle';
        else if (this.state === 'rec') this.stopAt = Math.round(m.at * sampleRate);
      }
    };
  }

  finish() {
    const out = [new Float32Array(this.frames), new Float32Array(this.frames)];
    for (let c = 0; c < 2; c++) {
      let o = 0;
      for (const ch of this.chunks[c]) { out[c].set(ch, o); o += ch.length; }
    }
    this.state = 'idle';
    this.chunks = [[], []];
    this.port.postMessage({ cmd: 'done', channels: out, sampleRate }, [out[0].buffer, out[1].buffer]);
  }

  process(inputs) {
    if (this.state === 'idle') return true;
    const input = inputs[0];
    const n = 128;
    const f0 = currentFrame;
    let a = 0, b = n;
    if (this.state === 'armed') {
      if (f0 + n <= this.startAt) return true;
      a = Math.max(0, this.startAt - f0);
      this.state = 'rec';
    }
    const stopRel = Math.min(this.stopAt - f0, this.max - this.frames + a);
    b = Math.max(a, Math.min(n, stopRel));
    if (b > a) {
      const L = input[0], R = input[1] || input[0];
      for (let c = 0; c < 2; c++) {
        const src = c === 0 ? L : R;
        this.chunks[c].push(src ? src.slice(a, b) : new Float32Array(b - a));
      }
      this.frames += b - a;
    }
    if (b < n || this.frames >= this.max) this.finish();
    return true;
  }
}
registerProcessor('rec-tap', RecTap);
