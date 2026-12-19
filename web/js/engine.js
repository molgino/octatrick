// Audio engine + sequencer. One voice per track (like the Octatrack's audio tracks),
// sample-accurate scheduling with a small lookahead.
import { COND_BY_ID, TRACKS, stepValue } from './model.js';

const LOOKAHEAD = 0.12;
const TICK_MS = 25;

const freq = v => 20 * Math.pow(1000, Math.max(0, Math.min(127, v)) / 127);
const envTime = v => Math.pow(v / 127, 2) * 2.5; // seconds

export class Engine {
  constructor() {
    this.ctx = null;
    this.buffers = new Map(); // sampleId -> AudioBuffer
    this.project = null;
    this.playing = false;
    this.fill = false;
    this.patternIndex = 0;
    this.nextPattern = null;
    this.voices = new Array(TRACKS).fill(null);
    this.stepQueue = [];
    this.uiStep = -1;
  }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.8;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -6; comp.ratio.value = 4;
      this.master.connect(comp).connect(this.ctx.destination);
      this.trackOut = Array.from({ length: TRACKS }, () => {
        const g = this.ctx.createGain();
        g.connect(this.master);
        return g;
      });
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  setBuffer(id, channels) {
    if (!this.ctx) this.ensure();
    const b = this.ctx.createBuffer(channels.length, channels[0].length, 44100);
    channels.forEach((c, i) => b.copyToChannel(c, i));
    this.buffers.set(id, b);
  }

  sampleAt(index) {
    const s = this.project.samples[index];
    return s ? { meta: s, buf: this.buffers.get(s.id) } : null;
  }

  // ---- transport ----
  start() {
    this.ensure();
    this.playing = true;
    this.step = 0;
    this.loop = 0;
    this.lastCond = new Array(TRACKS).fill(false);
    this.nextTime = this.ctx.currentTime + 0.06;
    this.stepQueue = [];
    this.timer = setInterval(() => this.schedule(), TICK_MS);
    this.schedule();
  }

  stop() {
    this.playing = false;
    clearInterval(this.timer);
    this.uiStep = -1;
    this.stepQueue = [];
    for (let t = 0; t < TRACKS; t++) this.release(t, this.ctx ? this.ctx.currentTime : 0, 0.02);
  }

  stepDur() { return 60 / this.project.bpm / 4; }

  schedule() {
    const until = this.ctx.currentTime + LOOKAHEAD;
    while (this.nextTime < until) {
      this.playStep(this.step, this.nextTime);
      this.stepQueue.push({ step: this.step, time: this.nextTime, pattern: this.patternIndex });
      this.nextTime += this.stepDur();
      this.step++;
      const len = this.project.patterns[this.patternIndex].length;
      if (this.step >= len) {
        this.step = 0;
        this.loop++;
        if (this.nextPattern !== null) {
          this.patternIndex = this.nextPattern;
          this.nextPattern = null;
          this.loop = 0;
          if (this.onPatternChange) this.onPatternChange(this.patternIndex);
        }
      }
    }
  }

  // called by the UI from requestAnimationFrame
  currentStep() {
    if (!this.playing || !this.ctx) return -1;
    const now = this.ctx.currentTime;
    while (this.stepQueue.length && this.stepQueue[0].time <= now) {
      this.uiStep = this.stepQueue.shift().step;
    }
    return this.uiStep;
  }

  evalCondition(t, cond) {
    const c = COND_BY_ID[cond];
    if (!c || cond === 0) return true;
    let r;
    switch (cond) {
      case 1: r = this.fill; break;
      case 2: r = !this.fill; break;
      case 3: return this.lastCond[t];
      case 4: return !this.lastCond[t];
      case 5: r = t > 0 ? this.lastCond[t - 1] : false; break;
      case 6: r = t > 0 ? !this.lastCond[t - 1] : true; break;
      case 7: r = this.loop === 0; break;
      case 8: r = this.loop !== 0; break;
      default:
        if (c.pct) r = Math.random() * 100 < c.pct;
        else r = (this.loop % c.b) === c.a - 1;
    }
    this.lastCond[t] = r; // PRE / !PRE look "through" each other, so they don't update this
    return r;
  }

  playStep(i, time) {
    const pat = this.project.patterns[this.patternIndex];
    for (let t = 0; t < TRACKS; t++) {
      const st = pat.tracks[t].steps[i];
      if (!st) continue;
      if (!this.evalCondition(t, st.cond || 0)) continue;
      const tr = this.project.tracks[t];
      if (st.kind === 'lock') { this.applyLocks(t, st, time); continue; }
      if (tr.mute) continue;
      this.trigger(t, st, time);
    }
  }

  // ---- voices ----
  trigger(t, step, time) {
    const ctx = this.ensure();
    const tr = this.project.tracks[t];
    const v = id => stepValue(tr, step, id);
    const slotIndex = step && step.locks && step.locks.slot !== undefined ? step.locks.slot : tr.sample;
    const s = this.sampleAt(slotIndex);
    if (!s || !s.buf) return;

    this.release(t, time, 0.004);

    const src = ctx.createBufferSource();
    src.buffer = s.buf;
    src.playbackRate.value = Math.pow(2, (v('ptch') - 64) / 12);

    let offset = 0, dur = s.buf.duration;
    const slices = s.meta.slices || [];
    if (tr.sliceMode && slices.length) {
      const sl = slices[Math.min(v('strt'), slices.length - 1)];
      offset = sl[0] / 44100;
      dur = (sl[1] - sl[0]) / 44100;
    } else {
      offset = (v('strt') / 128) * s.buf.duration;
      dur = s.buf.duration - offset;
    }
    const realDur = dur / src.playbackRate.value;

    const hp = ctx.createBiquadFilter(); hp.type = 'highpass';
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    const amp = ctx.createGain();
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    this.setFilter(hp, lp, v('hp'), v('lp'), v('reso'), time);

    const vol = Math.min(4, Math.pow(v('vol') / 64, 2));
    const atk = envTime(v('atk'));
    const holdV = v('hold'), relV = v('rel');
    const g = amp.gain;
    g.setValueAtTime(0, time);
    g.linearRampToValueAtTime(vol, time + Math.max(0.002, atk));
    let end = time + realDur;
    if (holdV < 127) {
      const holdEnd = time + atk + envTime(holdV);
      const rel = relV < 127 ? envTime(relV) : 0.01;
      g.setValueAtTime(vol, holdEnd);
      g.linearRampToValueAtTime(0, holdEnd + Math.max(0.005, rel));
      end = Math.min(end, holdEnd + rel + 0.01);
    } else if (relV < 127) {
      const rel = envTime(relV);
      g.setTargetAtTime(0, time + atk, Math.max(0.005, rel / 4));
    }

    src.connect(hp).connect(lp).connect(amp);
    if (pan) { pan.pan.value = (v('bal') - 64) / 64; amp.connect(pan).connect(this.trackOut[t]); }
    else amp.connect(this.trackOut[t]);
    this.trackOut[t].gain.setValueAtTime(Math.pow(tr.level / 108, 2), time);

    src.start(time, offset, dur);
    src.stop(end + 0.05);
    const voice = { src, amp, hp, lp, pan, end };
    src.onended = () => { if (this.voices[t] === voice) this.voices[t] = null; };
    this.voices[t] = voice;
  }

  setFilter(hp, lp, base, width, q, time) {
    const Q = 0.5 + (q / 127) * 14;
    hp.frequency.setValueAtTime(base === 0 ? 10 : freq(base), time);
    lp.frequency.setValueAtTime(freq(width), time);
    hp.Q.setValueAtTime(0.7, time);
    lp.Q.setValueAtTime(Q, time);
  }

  applyLocks(t, step, time) {
    const voice = this.voices[t];
    if (!voice) return;
    const tr = this.project.tracks[t];
    const v = id => stepValue(tr, step, id);
    this.setFilter(voice.hp, voice.lp, v('hp'), v('lp'), v('reso'), time);
    if (voice.pan) voice.pan.pan.setValueAtTime((v('bal') - 64) / 64, time);
    if (step.locks.ptch !== undefined) voice.src.playbackRate.setValueAtTime(Math.pow(2, (v('ptch') - 64) / 12), time);
  }

  release(t, time, fade) {
    const voice = this.voices[t];
    if (!voice) return;
    try {
      voice.amp.gain.cancelScheduledValues(time);
      voice.amp.gain.setTargetAtTime(0, time, fade / 3);
      voice.src.stop(time + fade + 0.01);
    } catch (e) { /* already stopped */ }
    this.voices[t] = null;
  }

  // audition a track (e.g. when tapping a step or a track button)
  preview(t, step) {
    this.ensure();
    this.trigger(t, step || null, this.ctx.currentTime + 0.005);
  }

  previewSample(index) {
    const s = this.sampleAt(index);
    if (!s || !s.buf) return;
    const ctx = this.ensure();
    const src = ctx.createBufferSource();
    src.buffer = s.buf;
    src.connect(this.master);
    src.start();
    return src;
  }
}
