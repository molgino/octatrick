// Tuner: pitch of one track, measured with the normalized square difference function (McLeod).
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const SIZE = 4096, FMIN = 27, FMAX = 4200, CLEAR = 0.88, QUIET = 0.002;

function nsdf(x, lag) {
  let r = 0, m = 0;
  for (let i = 0, n = x.length - lag; i < n; i++) { const a = x[i], b = x[i + lag]; r += a * b; m += a * a + b * b; }
  return m > 0 ? (2 * r) / m : 0;
}
// peak near `lag`, between samples
function refine(x, lag, reach) {
  let best = lag, v = -1;
  for (let l = Math.max(2, Math.round(lag) - reach); l <= Math.round(lag) + reach; l++) { const y = nsdf(x, l); if (y > v) { v = y; best = l; } }
  const a = nsdf(x, best - 1), b = nsdf(x, best + 1), d = a - 2 * v + b;
  return { lag: best + (d < 0 ? (0.5 * (a - b)) / d : 0), v };
}

// → frequency in Hz, or 0 when there is no clear pitch (silence, drums, chords)
export function detectPitch(x, rate) {
  let mean = 0, e = 0;
  for (const v of x) mean += v / x.length;
  // coarse search at half the rate
  const h = new Float32Array(x.length >> 1);
  for (let i = 0; i < h.length; i++) { h[i] = (x[2 * i] + x[2 * i + 1]) / 2 - mean; e += h[i] * h[i]; }
  if (Math.sqrt(e / h.length) < QUIET) return 0;
  const max = Math.min(h.length >> 1, Math.ceil(rate / 2 / FMIN));
  const y = new Float32Array(max + 1);
  for (let l = 1; l <= max; l++) y[l] = nsdf(h, l);
  let l = 1;
  while (l <= max && y[l] > 0) l++; // leave the peak at 0
  const peaks = [];
  let top = 0;
  for (; l < max; l++) if (y[l] > 0.5 && y[l] >= y[l - 1] && y[l] > y[l + 1]) { peaks.push(l); top = Math.max(top, y[l]); }
  const p = peaks.find(k => y[k] >= top * 0.93);
  if (!p) return 0;
  let r = refine(x, p * 2, 3);
  if (r.v < CLEAR) return 0;
  // measure over several periods: finer for high notes
  for (let k = 2, period = r.lag; period * k < 700; k *= 2) {
    const m = refine(x, period * k, 2);
    if (m.v < CLEAR) break;
    period = m.lag / k;
    r = { lag: period, v: m.v };
  }
  const f = rate / r.lag;
  if (!(f >= FMIN && f <= FMAX)) return 0;
  // the parts of a chord repeat together too, at a low note nobody plays: f itself must be there
  let re = 0, im = 0, sq = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (x[i] - mean) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / x.length)), a = (2 * Math.PI * f * i) / rate;
    re += v * Math.cos(a); im += v * Math.sin(a); sq += v * v;
  }
  return Math.hypot(re, im) / Math.sqrt(sq * x.length) > 0.02 ? f : 0;
}

export function noteOf(f) {
  const n = 69 + 12 * Math.log2(f / 440), k = Math.round(n);
  return { midi: k, name: NAMES[((k % 12) + 12) % 12], octave: Math.floor(k / 12) - 1, cents: Math.round((n - k) * 100) };
}

// Second opinion for chords, layered sounds and loops: the strongest note in the spectrum (dB values).
export function strongestNote(db, binHz) {
  const at = f => { const k = Math.round(f / binHz); return Math.max(db[k - 1], db[k], db[k + 1]); };
  let best = 0, top = 0;
  for (let k = Math.ceil(38 / binHz); k < 2100 / binHz && k < db.length - 2; k++) {
    if (!(db[k] > -75 && db[k] >= db[k - 1] && db[k] > db[k + 1])) continue;
    // it has to stand out from its surroundings, or it is only noise
    const around = Array.from(db.subarray(Math.max(1, Math.floor(k / 1.4) - 6), Math.ceil(k * 1.4) + 6)).sort((a, b) => a - b);
    if (db[k] - around[around.length >> 1] < 14) continue;
    const a = db[k - 1], b = db[k], c = db[k + 1];
    const f = (k + (0.5 * (a - c)) / (a - 2 * b + c)) * binHz;
    let sum = 0;
    for (let h = 1; h <= 6; h++) if (h * f < binHz * (db.length - 2)) sum += Math.pow(10, Math.min(0, at(h * f)) / 20) * Math.pow(0.6, h - 1);
    if (sum > top) { top = sum; best = f; }
  }
  return best;
}

export function setupTuner(el, engine, track) {
  const x = new Float32Array(SIZE);
  let node = null, wide = null, db = null, srcs = [], ctx = null, last = 0, heard = -1e9, sound = -1e9;
  el.innerHTML = '<b>—</b><span><i></i></span>';
  const [text, needle] = [el.querySelector('b'), el.querySelector('i')];
  const show = t => { if (text.textContent !== t) text.textContent = t; };
  const clear = () => { show('—'); el.classList.remove('live', 'tuned'); el.setAttribute('aria-label', 'Tuner: no sound'); last = 0; heard = sound = -1e9; };

  function follow() {
    const c = engine.ctx && engine.chains ? engine.chains[track()] : null;
    // the track's voices, its Thru / Neighbor input (also between trigs), and prelisten
    const want = c ? [c.input, c.inVol, engine.preBus] : [];
    if (want.length === srcs.length && want.every((n, i) => n === srcs[i])) return;
    for (const n of srcs) for (const a of [node, wide]) try { n.disconnect(a); } catch (e) { /* old audio context */ }
    if (c && ctx !== engine.ctx) {
      ctx = engine.ctx;
      const mute = ctx.createGain(); // some browsers only run nodes that lead to the output
      mute.gain.value = 0;
      mute.connect(ctx.destination);
      node = ctx.createAnalyser(); node.fftSize = SIZE; node.connect(mute);
      wide = ctx.createAnalyser(); wide.fftSize = SIZE * 4; wide.smoothingTimeConstant = 0; wide.connect(mute);
      db = new Float32Array(wide.frequencyBinCount);
    }
    srcs = want;
    for (const n of srcs) { n.connect(node); n.connect(wide); }
    clear();
  }
  setInterval(() => {
    if (document.hidden) return;
    follow();
    if (!srcs.length || ctx.state !== 'running') return;
    const now = performance.now();
    node.getFloatTimeDomainData(x);
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    if (peak > QUIET) sound = now;
    let f = 0, sure = false;
    if (peak > QUIET) {
      f = detectPitch(x, ctx.sampleRate);
      sure = !!f;
      if (!f) { wide.getFloatFrequencyData(db); f = strongestNote(db, ctx.sampleRate / wide.fftSize); }
    }
    // two readings in a row must agree, so attacks don't flash wrong notes
    if (f && last && Math.abs(12 * Math.log2(f / last)) < 0.5) {
      const n = noteOf(f);
      show(`${sure ? '' : '~'}${n.name}${n.octave}`);
      needle.style.left = `${50 + n.cents}%`;
      el.classList.add('live');
      el.classList.toggle('tuned', sure && Math.abs(n.cents) <= 5);
      el.setAttribute('aria-label', `Tuner: ${sure ? '' : 'about '}${n.name}${n.octave}, ${n.cents} cents`);
      heard = now;
    } else if (now - heard > 250) {
      el.classList.remove('live', 'tuned'); // the last note stays, dimmed
      // sound arrives, but there is no note in it
      if (now - sound < 100 && now - heard > 1500) { show('···'); el.setAttribute('aria-label', 'Tuner: sound without a clear note'); }
    }
    last = f;
  }, 60);
}
