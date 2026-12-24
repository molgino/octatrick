// Factory sounds, synthesized at 44.1 kHz so a new project plays immediately.
export const SR = 44100;

function buf(seconds) {
  return new Float32Array(Math.round(seconds * SR));
}

function noise() {
  return Math.random() * 2 - 1;
}

function normalize(a, peak = 0.89) {
  let m = 0;
  for (const v of a) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < a.length; i++) a[i] *= peak / m;
  return a;
}

// one-pole filters for noise shaping
function hp1(a, fc) {
  const rc = 1 / (2 * Math.PI * fc), dt = 1 / SR, k = rc / (rc + dt);
  let px = 0, py = 0;
  for (let i = 0; i < a.length; i++) { const y = k * (py + a[i] - px); px = a[i]; py = y; a[i] = y; }
  return a;
}
function lp1(a, fc) {
  const k = 1 - Math.exp(-2 * Math.PI * fc / SR);
  let y = 0;
  for (let i = 0; i < a.length; i++) { y += k * (a[i] - y); a[i] = y; }
  return a;
}

function kick() {
  const a = buf(0.6);
  let ph = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    const f = 48 + 190 * Math.exp(-t * 32);
    ph += 2 * Math.PI * f / SR;
    const env = Math.exp(-t * 6.5);
    const click = Math.exp(-t * 400) * 0.5;
    a[i] = Math.tanh(1.6 * Math.sin(ph) * env) + click * noise() * 0.3;
  }
  return normalize(a);
}

function snare() {
  const a = buf(0.35);
  const n = hp1(new Float32Array(a.length).map(noise), 1200);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    p1 += 2 * Math.PI * 185 / SR; p2 += 2 * Math.PI * 330 / SR;
    const body = (Math.sin(p1) * 0.7 + Math.sin(p2) * 0.4) * Math.exp(-t * 28);
    a[i] = body + n[i] * Math.exp(-t * 14) * 0.8;
  }
  return normalize(a);
}

function clap() {
  const a = buf(0.4);
  const n = new Float32Array(a.length).map(noise);
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    let env = Math.exp(-Math.max(0, t - 0.03) * 18);
    for (const o of [0, 0.011, 0.022]) if (t >= o && t < o + 0.01) env = Math.max(env, Math.exp(-(t - o) * 250));
    a[i] = n[i] * env;
  }
  hp1(a, 900); lp1(a, 5000);
  return normalize(a);
}

// 808-style metallic hat: six detuned squares
function metal(len, decay) {
  const a = buf(len);
  const fr = [205.3, 304.4, 369.6, 522.7, 540, 800].map(f => f * 1.7);
  const ph = fr.map(() => Math.random());
  for (let i = 0; i < a.length; i++) {
    let s = 0;
    for (let k = 0; k < 6; k++) { ph[k] = (ph[k] + fr[k] / SR) % 1; s += ph[k] < 0.5 ? 1 : -1; }
    a[i] = (s / 6) * Math.exp(-(i / SR) * decay) + noise() * 0.15 * Math.exp(-(i / SR) * decay);
  }
  hp1(a, 6500); hp1(a, 6500);
  return normalize(a, 0.7);
}

function tom() {
  const a = buf(0.5);
  let ph = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    ph += 2 * Math.PI * (110 + 70 * Math.exp(-t * 20)) / SR;
    a[i] = Math.sin(ph) * Math.exp(-t * 8);
  }
  return normalize(a);
}

function rim() {
  const a = buf(0.08);
  let p = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    p += 2 * Math.PI * 1700 / SR;
    a[i] = (Math.sin(p) * 0.6 + noise() * 0.4) * Math.exp(-t * 90);
  }
  return normalize(hp1(a, 400));
}

// minor 7th chord stab (saws through a decaying low-pass)
function stab() {
  const a = buf(0.9);
  const notes = [48, 51, 55, 58, 62].map(n => 440 * Math.pow(2, (n - 69) / 12));
  const ph = notes.map(() => Math.random());
  let y1 = 0, y2 = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    let s = 0;
    for (let k = 0; k < notes.length; k++) {
      ph[k] = (ph[k] + notes[k] / SR) % 1;
      s += ph[k] * 2 - 1;
    }
    const fc = 300 + 3500 * Math.exp(-t * 7);
    const g = 1 - Math.exp(-2 * Math.PI * fc / SR);
    y1 += g * (s - y1); y2 += g * (y1 - y2);
    a[i] = y2 * Math.min(1, t * 400) * Math.exp(-t * 3.2);
  }
  return normalize(a);
}

function bass() {
  const a = buf(0.5);
  const f = 440 * Math.pow(2, (36 - 69) / 12);
  let ph = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    ph = (ph + f / SR) % 1;
    const sq = ph < 0.5 ? 1 : -1;
    const g = 1 - Math.exp(-2 * Math.PI * (150 + 2500 * Math.exp(-t * 18)) / SR);
    y += g * (sq - y);
    a[i] = Math.tanh(y * 1.5) * Math.exp(-t * 3);
  }
  return normalize(a);
}

// soft minor chord, eight seconds long (track finisher)
export function padSound() {
  const a = buf(8);
  const fr = [48, 48.08, 55, 60, 63.06, 67].map(n => 440 * Math.pow(2, (n - 69) / 12));
  const ph = fr.map(() => Math.random());
  let y1 = 0, y2 = 0;
  for (let i = 0; i < a.length; i++) {
    const t = i / SR;
    let s = 0;
    for (let k = 0; k < fr.length; k++) { ph[k] = (ph[k] + fr[k] / SR) % 1; s += ph[k] * 2 - 1; }
    const g = 1 - Math.exp(-2 * Math.PI * (350 + 500 * Math.sin(Math.PI * t / 8)) / SR);
    y1 += g * (s - y1); y2 += g * (y1 - y2);
    a[i] = y2 * Math.min(1, t / 0.6) * Math.min(1, (8 - t) / 1.5);
  }
  return { name: 'pad', data: normalize(a, 0.7) };
}

// A four-slice chain (kick / snare / hat / clap) — shows off Octatrack-style slicing.
function chain(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const a = new Float32Array(total);
  const slices = [];
  let o = 0;
  for (const p of parts) { a.set(p, o); slices.push([o, o + p.length]); o += p.length; }
  return { data: a, slices };
}

export function factoryKit() {
  const k = kick(), s = snare(), ch = metal(0.09, 45), oh = metal(0.5, 7), cp = clap();
  const c = chain([kick(), rim(), metal(0.12, 35), tom()]);
  return [
    { name: 'kick', data: k },
    { name: 'snare', data: s },
    { name: 'hat_closed', data: ch },
    { name: 'hat_open', data: oh },
    { name: 'clap', data: cp },
    { name: 'bass', data: bass() },
    { name: 'stab', data: stab() },
    { name: 'perc_chain', data: c.data, slices: c.slices },
  ];
}
