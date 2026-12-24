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
  return f >= FMIN && f <= FMAX ? f : 0;
}

export function noteOf(f) {
  const n = 69 + 12 * Math.log2(f / 440), k = Math.round(n);
  return { midi: k, name: NAMES[((k % 12) + 12) % 12], octave: Math.floor(k / 12) - 1, cents: Math.round((n - k) * 100) };
}

export function setupTuner(el, engine, track) {
  const x = new Float32Array(SIZE);
  let node = null, src = null, ctx = null, last = 0, heard = 0;
  el.innerHTML = '<b>—</b><span><i></i></span>';
  const [text, needle] = [el.querySelector('b'), el.querySelector('i')];
  const clear = () => { text.textContent = '—'; el.classList.remove('live', 'tuned'); el.setAttribute('aria-label', 'Tuner: no note'); heard = last = 0; };

  function follow() {
    const want = engine.ctx && engine.chains ? engine.chains[track()].input : null;
    if (want === src) return;
    if (src) try { src.disconnect(node); } catch (e) { /* old audio context */ }
    if (want && ctx !== engine.ctx) {
      ctx = engine.ctx;
      node = ctx.createAnalyser();
      node.fftSize = SIZE;
      const mute = ctx.createGain(); // some browsers only run nodes that lead to the output
      mute.gain.value = 0;
      node.connect(mute).connect(ctx.destination);
    }
    src = want;
    if (src) src.connect(node);
    clear();
  }
  setInterval(() => {
    if (document.hidden) return;
    follow();
    if (!src || ctx.state !== 'running') return;
    node.getFloatTimeDomainData(x);
    const f = detectPitch(x, ctx.sampleRate);
    // two readings in a row must agree, so attacks don't flash wrong notes
    if (f && last && Math.abs(12 * Math.log2(f / last)) < 0.5) {
      const n = noteOf(f);
      text.textContent = `${n.name}${n.octave}`;
      needle.style.left = `${50 + n.cents}%`;
      el.classList.add('live');
      el.classList.toggle('tuned', Math.abs(n.cents) <= 5);
      el.setAttribute('aria-label', `Tuner: ${n.name}${n.octave}, ${n.cents} cents`);
      heard = performance.now();
    } else if (performance.now() - heard > 250) el.classList.remove('live', 'tuned'); // the last note stays, dimmed
    last = f;
  }, 60);
}
