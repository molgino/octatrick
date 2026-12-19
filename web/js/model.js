// Project data model. All parameter values use Octatrack units (0..127) so they
// map 1:1 onto the exported Part / p-lock data.

export const TRACKS = 8;
export const PATTERNS = 16;
export const MAX_STEPS = 64;
export const MAX_SLOTS = 128;

// Track parameters (Flex machine SRC page, AMP page, FX1 = multimode filter).
export const PARAMS = [
  { id: 'ptch', page: 'SRC', label: 'PTCH', def: 64, fmt: v => signed(v - 64) },
  { id: 'strt', page: 'SRC', label: 'STRT', def: 0, fmt: (v, tr, slices) => (tr && tr.sliceMode && slices) ? `SL ${Math.min(v, Math.max(slices - 1, 0)) + 1}` : String(v) },
  { id: 'atk', page: 'AMP', label: 'ATK', def: 0 },
  { id: 'hold', page: 'AMP', label: 'HOLD', def: 127, fmt: v => v === 127 ? 'NOTE' : String(v) },
  { id: 'rel', page: 'AMP', label: 'REL', def: 127, fmt: v => v === 127 ? 'INF' : String(v) },
  { id: 'vol', page: 'AMP', label: 'VOL', def: 64, fmt: v => signed(v - 64) },
  { id: 'bal', page: 'AMP', label: 'BAL', def: 64, fmt: v => v === 64 ? 'C' : v < 64 ? `L${64 - v}` : `R${v - 64}` },
  { id: 'hp', page: 'FX1', label: 'BASE', def: 0 },
  { id: 'lp', page: 'FX1', label: 'WIDTH', def: 127 },
  { id: 'reso', page: 'FX1', label: 'Q', def: 0 },
  { id: 'level', page: 'MIX', label: 'LEVEL', def: 108, lockable: false },
];
export const LOCKABLE = PARAMS.filter(p => p.lockable !== false).map(p => p.id);

function signed(n) { return n > 0 ? `+${n}` : String(n); }

// Trig conditions with the ids the Octatrack stores in its bank files.
const PCTS = [1, 2, 4, 6, 9, 13, 19, 25, 33, 41, 50, 59, 67, 75, 81, 87, 91, 94, 96, 98, 99];
export const CONDITIONS = (() => {
  const list = [
    { id: 0, label: '—' },
    { id: 1, label: 'FILL' }, { id: 2, label: '!FILL' },
    { id: 3, label: 'PRE' }, { id: 4, label: '!PRE' },
    { id: 5, label: 'NEI' }, { id: 6, label: '!NEI' },
    { id: 7, label: '1ST' }, { id: 8, label: '!1ST' },
  ];
  PCTS.forEach((p, i) => list.push({ id: 9 + i, label: `${p}%`, pct: p }));
  let id = 30;
  for (let b = 2; b <= 8; b++) for (let a = 1; a <= b; a++) list.push({ id: id++, label: `${a}:${b}`, a, b });
  return list;
})();
export const COND_BY_ID = Object.fromEntries(CONDITIONS.map(c => [c.id, c]));

export function newTrack(sample) {
  const t = { sample, sliceMode: false, mute: false };
  for (const p of PARAMS) t[p.id] = p.def;
  return t;
}

export function newPattern() {
  return { length: 16, tracks: Array.from({ length: TRACKS }, () => ({ steps: {} })) };
}

export function newProject(samples) {
  const p = {
    version: 1,
    name: 'NEW PROJECT',
    bpm: 120,
    samples, // [{id, name, frames, channels, slices:[[s,e]]}]
    tracks: Array.from({ length: TRACKS }, (_, i) => newTrack(i < samples.length ? i : -1)),
    patterns: Array.from({ length: PATTERNS }, newPattern),
  };
  return p;
}

// A little starter groove on pattern A01.
export function demoGroove(p) {
  const s = p.patterns[0].tracks;
  const set = (t, i, extra = {}) => { s[t].steps[i] = { kind: 'trig', cond: 0, locks: {}, ...extra }; };
  [0, 4, 8, 12].forEach(i => set(0, i));
  set(0, 14, { cond: 19 }); // 50 %
  [4, 12].forEach(i => set(1, i));
  [2, 6, 10, 14].forEach(i => set(2, i));
  set(2, 15, { cond: 16 });
  set(3, 10);
  [0, 3, 6, 10, 13].forEach((i, n) => set(5, i, n === 3 ? { locks: { ptch: 76 } } : {}));
  set(6, 0, { locks: { lp: 70 } });
  set(6, 7, { cond: 31, locks: { ptch: 67 } }); // 2:2
  // perc chain on track 8 in slice mode: slice locks per step
  p.tracks[7].sliceMode = true;
  [1, 5, 9, 11].forEach((i, n) => set(7, i, { locks: { strt: n % 4 } }));
  p.tracks[2].vol = 52;
  p.tracks[5].lp = 90;
  return p;
}

export function stepValue(track, step, id) {
  if (step && step.locks && step.locks[id] !== undefined) return step.locks[id];
  return track[id];
}
