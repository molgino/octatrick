// Project data model, laid out like the Octatrack:
// Project → 16 Banks (A–P) → 4 Parts + 16 Patterns. A Part holds the 8 track setups and
// 16 Scenes; a Pattern holds trigs and is assigned to one Part.
//
// Every track parameter has an index 0..29 in the Octatrack's own order (this is also how
// LFO targets, parameter locks and scene locks are stored in the bank files):
//   0-5  machine (SRC)   6-11 LFO (SPD1-3, DEP1-3)   12-17 AMP   18-23 FX1   24-29 FX2

export const TRACKS = 8;
export const PATTERNS = 16;
export const PARTS = 4;
export const BANKS = 16;
export const SCENES = 16;
export const MAX_STEPS = 64;
export const MAX_SLOTS = 128;
export const BANK_LETTERS = 'ABCDEFGHIJKLMNOP';

const signed = n => (n > 0 ? `+${n}` : String(n));
const raw = v => String(v);
const bip = v => signed(v - 64);

// PTCH on the Octatrack: stored 4..124 with 64 = 0, five steps per semitone → −12..+12 in 0.2 steps
export const PTCH_MIN = 4, PTCH_MAX = 124, PTCH_SEMI = 5;
const clampPitch = v => Math.max(PTCH_MIN, Math.min(PTCH_MAX, v));
export const pitchRatio = v => Math.pow(2, (clampPitch(v) - 64) / (12 * PTCH_SEMI));
const semis = v => signed(Math.round((v - 64) * 2) / 10);
const PTCH = { l: 'PTCH', d: 64, f: semis, min: PTCH_MIN, max: PTCH_MAX, snap: PTCH_SEMI, unit: 'semitones' };

// ---------- machines ----------
export const MACHINES = {
  flex: { id: 1, label: 'FLEX', params: [
    PTCH, { l: 'STRT', d: 0 }, { l: 'LEN', d: 0 },
    { l: 'RATE', d: 127, f: v => signed(Math.max(-100, Math.round((v - 64) * 100 / 63))) + '%' }, { l: 'RTRG', d: 0 }, { l: 'RTIM', d: 79 },
  ] },
  static: { id: 0, label: 'STATIC', params: null }, // same parameters as flex
  thru: { id: 2, label: 'THRU', params: [
    { l: 'IN AB', d: 0, f: v => (v ? 'ON' : 'IN') }, { l: 'VOL AB', d: 64, f: bip }, null,
    { l: 'IN CD', d: 0 }, { l: 'VOL CD', d: 64, f: bip }, null,
  ] },
  neighbor: { id: 3, label: 'NEIGHBOR', params: [null, null, null, null, null, null] },
  pickup: { id: 4, label: 'PICKUP', params: [
    PTCH, { l: 'DIR', d: 2 }, { l: 'LEN', d: 1 }, null, { l: 'GAIN', d: 64, f: bip }, { l: 'OP', d: 1 },
  ] },
};
MACHINES.static.params = MACHINES.flex.params;
export const MACHINE_KEYS = ['flex', 'static', 'thru', 'neighbor', 'pickup'];
export const machineDefaults = key => MACHINES[key].params.map((p, i) => (p ? p.d : key === 'pickup' && i === 3 ? 127 : 0));

// ---------- effects (ids and default values as stored by the Octatrack) ----------
const P = (l, d, f) => ({ l, d, f });
export const FX = {
  0: { name: 'OFF', params: [null, null, null, null, null, null], setup: [0, 0, 0, 0, 0, 0] },
  4: { name: 'FILTER', params: [P('BASE', 0), P('WDTH', 127), P('Q', 0), P('DEPTH', 64, bip), P('ATK', 0), P('DEC', 64)], setup: [0, 0, 1, 0, 3, 0] },
  12: { name: 'EQ', params: [P('FREQ', 64), P('GAIN', 64, bip), P('Q', 0), P('FREQ', 64), P('GAIN', 64, bip), P('Q', 0)], setup: [1, 0, 0, 1, 0, 0] },
  13: { name: 'DJ EQ', params: [P('LS F', 64, bip), P('HS F', 64, bip), P('LOWG', 64, bip), P('MIDG', 64, bip), P('HI G', 64, bip), null], setup: [0, 0, 0, 0, 0, 0] },
  16: { name: 'PHASER', params: [P('CNTR', 64), P('DEP', 64), P('SPD', 32), P('FB', 64), P('WID', 90), P('MIX', 64)], setup: [0, 2, 0, 0, 0, 0] },
  17: { name: 'FLANGER', params: [P('DEL', 64), P('DEP', 32), P('SPD', 32), P('FB', 64, bip), P('WID', 64), P('MIX', 64)], setup: [0, 0, 0, 0, 0, 0] },
  18: { name: 'CHORUS', params: [P('DEL', 64), P('DEP', 64), P('SPD', 32), P('FB', 32), P('WID', 127), P('MIX', 64)], setup: [2, 0, 0, 127, 0, 0] },
  5: { name: 'SPATIALIZER', params: [P('INP', 127), P('DPTH', 64), P('WDTH', 127), P('HP', 0), P('LP', 127), P('SEND', 64)], setup: [0, 3, 127, 0, 64, 64] },
  19: { name: 'COMB FILTER', params: [P('PTCH', 64, bip), P('TUNE', 64, bip), P('LP', 127), P('HP', 0), P('FB', 64), P('MIX', 64)], setup: [0, 0, 0, 0, 0, 0] },
  24: { name: 'COMPRESSOR', params: [P('ATK', 4), P('REL', 44), P('THRS', 64), P('RAT', 64), P('GAIN', 10), P('MIX', 127)], setup: [0, 1, 127, 0, 0, 0] },
  28: { name: 'LO-FI', params: [P('DIST', 0), P('AMF', 0), P('SRR', 0), P('BRR', 0), P('AMD', 0), null], setup: [0, 0, 0, 0, 0, 0] },
  8: { name: 'DELAY', fx2: true, params: [P('TIME', 47), P('FB', 0), P('VOL', 127), P('BASE', 0), P('WDTH', 127), P('SEND', 0)], setup: [0, 1, 127, 1, 0, 0] },
  20: { name: 'PLATE REVERB', fx2: true, params: [P('TIME', 64), P('DAMP', 64), P('GATE', 0), P('HP', 0), P('LP', 127), P('MIX', 0)], setup: [0, 64, 0, 0, 0, 0] },
  21: { name: 'SPRING REVERB', fx2: true, params: [P('TIME', 64), null, null, P('HP', 0), P('LP', 127), P('MIX', 0)], setup: [0, 64, 0, 0, 0, 0] },
  22: { name: 'DARK REVERB', fx2: true, params: [P('TIME', 24), P('SHVG', 0), P('SHVF', 127), P('HP', 0), P('LP', 127), P('MIX', 0)], setup: [0, 64, 0, 0, 0, 0] },
};
export const FX1_TYPES = [0, 4, 12, 13, 16, 17, 18, 5, 19, 24, 28];
export const FX2_TYPES = [...FX1_TYPES, 8, 20, 21, 22];
export const fxDefaults = id => FX[id].params.map(p => (p ? p.d : 0));

// ---------- LFOs ----------
export const LFO_WAVES = ['TRI', 'SINE', 'SQR', 'SAW', 'EXP', 'RAMP', 'RAND'];
export const LFO_MULTS = ['1', '2', '4', '8', '16', '32', '64', '128', '256', '512', '1K', '2K'];
export const LFO_TRIGS = ['FREE', 'TRIG', 'HOLD', 'ONE', 'ONE2', 'HALF', 'HALF2'];
const AMP_PARAMS = [P('ATK', 0), P('HOLD', 127, v => (v === 127 ? 'NOTE' : raw(v))), P('REL', 127, v => (v === 127 ? 'INF' : raw(v))), P('VOL', 64, bip), P('BAL', 64, v => (v === 64 ? 'C' : v < 64 ? `L${64 - v}` : `R${v - 64}`)), null];
const LFO_PARAMS = [P('SPD1', 32), P('SPD2', 32), P('SPD3', 32), P('DEP1', 0), P('DEP2', 0), P('DEP3', 0)];

// ---------- setup pages (double-tap a page) — values as stored in the part file ----------
// opts: list of labels (value = index); range: 0..range numeric
export const SRC_SETUP = [
  { k: 'loop', l: 'LOOP', opts: ['OFF', 'ON', 'PIPO'], d: 1, help: 'ON follows the sample\'s loop setting (audio editor); PIPO = ping-pong' },
  { k: 'sliceMode', l: 'SLIC', opts: ['OFF', 'ON'], d: 0, help: 'ON: STRT selects a slice' },
  { k: 'lenMode', l: 'LEN', opts: ['OFF', 'TIME'], d: 0, help: 'TIME: LEN shortens the sample' },
  { k: 'rateMode', l: 'RATE', opts: ['PTCH', 'TSTR'], d: 0, help: 'What RATE changes: pitch+speed, or tempo only (timestretch)' },
  { k: 'tstr', l: 'TSTR', opts: ['OFF', 'AUTO', 'NORM', 'BEAT'], d: 1, help: 'Timestretch to the project tempo. AUTO uses the sample\'s setting' },
  { k: 'tsns', l: 'TSNS', range: 127, d: 64, help: 'Timestretch transient sensitivity' },
];
export const PICKUP_SETUP = SRC_SETUP.filter(x => x.k === 'tstr' || x.k === 'tsns');
export const AMP_SETUP = [
  { l: 'AMP', opts: ['LIN', 'ANLG'], d: 1, help: 'Envelope curve: linear or analog (exponential)' },
  { l: 'SYNC', opts: ['OFF', 'ON'], d: 1, help: 'ON: HOLD follows the tempo' },
  { l: 'ATCK', opts: ['OFF', 'ON'], d: 0 },
  { l: 'FX1', opts: ['OFF', 'ON'], d: 0, help: 'Reset FX1 envelope on trig' },
  { l: 'FX2', opts: ['OFF', 'ON'], d: 0, help: 'Reset FX2 envelope on trig' },
];
const OO = ['OFF', 'ON'];
// FX setup page labels per effect (index → descriptor); missing = not used
export const FX_SETUP = {
  4: [{ l: 'HP', range: 127 }, { l: 'LP', range: 127 }, { l: 'ENV', range: 127 }, { l: 'HOLD', range: 127 }, { l: 'Q', range: 127 }, { l: 'DIST', range: 127 }],
  12: [{ l: 'TYP1', opts: ['LOW SHELF', 'BELL', 'HI SHELF', 'HP', 'LP'] }, null, null, { l: 'TYP2', opts: ['LOW SHELF', 'BELL', 'HI SHELF', 'HP', 'LP'] }, null, null],
  16: [null, { l: 'NUM', opts: ['1', '2', '3', '4', '5', '6', '7', '8'] }, null, null, null, null],
  18: [{ l: 'TAPS', opts: ['2', '4', '6', '8'] }, null, null, { l: 'FBLP', range: 127 }, null, null],
  5: [{ l: 'PHSE', opts: OO }, { l: 'M/S', range: 7 }, { l: 'MG', range: 127 }, null, { l: 'SG', range: 127 }, { l: 'MIX', range: 127 }],
  24: [{ l: 'RMS', opts: OO }, { l: 'SYNC', opts: OO }, { l: 'MIX', range: 127 }, null, null, null],
  8: [{ l: 'X', opts: OO }, { l: 'TAPE', opts: OO }, { l: 'DIR', range: 127 }, { l: 'SYNC', opts: OO }, { l: 'LOCK', opts: OO }, { l: 'PASS', opts: OO }],
  20: [null, { l: 'MIX', range: 127 }, null, null, null, null],
  21: [null, { l: 'MIX', range: 127 }, null, null, null, null],
  22: [null, { l: 'MIX', range: 127 }, null, null, null, null],
};

// ---------- sample attributes (audio editor) — written to the .ot file and project slots ----------
export const LOOP_MODES = ['OFF', 'NORMAL', 'PIPO'];                 // stored 0,1,2
export const TSTR_MODES = [[0, 'OFF'], [2, 'NORMAL'], [3, 'BEAT']];   // stored ids
// Track recorder (one buffer per track, R1–R8 = sample index 128..135)
export const REC_BASE = 128;
export const REC_SOURCES = [['in', 'INPUT (mic)'], ...Array.from({ length: 8 }, (_, i) => [i, `T${i + 1}`]), ['main', 'MAIN']];
export const REC_TRIG = ['ONE', 'ONE2', 'HOLD'];
export const newRecSetup = () => ({ src: 'in', rlen: 64, trig: 0, loop: 1, qrec: 255, qpl: 255, fin: 0, fout: 0 });
// sample meta for a pool index (0..127) or a recorder buffer (128..135)
export const sampleAt = (p, i) => (i >= REC_BASE ? (p.rec || [])[i - REC_BASE] : p.samples[i]);

export const QUANT_MODES = [[255, 'DIRECT'], [0, 'PATTERN'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '6'], [6, '8'],
  [7, '12'], [8, '16'], [9, '24'], [10, '32'], [11, '48'], [12, '64'], [13, '96'], [14, '128'], [15, '192'], [16, '256']];

// Octatrack-style guess of a sample's original tempo: the length is assumed to be a power-of-two
// number of bars; pick the tempo closest to 120 BPM in 80..160.
export function guessBpm(frames) {
  const sec = frames / 44100;
  let best = 120, bestD = Infinity;
  for (let bars = 1 / 16; bars <= 256; bars *= 2) {
    const bpm = (bars * 4 * 60) / sec;
    if (bpm >= 80 && bpm < 160 && Math.abs(bpm - 120) < bestD) { best = bpm; bestD = Math.abs(bpm - 120); }
  }
  return Math.round(best * 100) / 100;
}

// Fill in missing attributes on a project sample (older projects, new imports)
// Musical position of frame f in a sample, counted from its trim start at the sample's
// ORIG. TEMPO: {bar, beat, six} (1-based, 16ths) and the 16th-note step (0-based).
export function musicalPos(s, f) {
  const sixteenths = ((f - s.trim[0]) / 44100) * (s.bpm / 60) * 4;
  const st = Math.round(sixteenths);
  return { step: st, bar: Math.floor(st / 16) + 1, beat: Math.floor((st % 16) / 4) + 1, six: (st % 4) + 1, exact: sixteenths };
}

// Steps for LINEAR / RANDOM LOCKS: each slice goes on the step where it starts in the sample
// (at the sample's tempo) — like the ruler in the audio editor. If that doesn't fit the pattern
// (wrong tempo, too long), the slices are spread evenly over the track length instead.
export function sliceSteps(s, len) {
  const n = Math.min(s.slices.length, len);
  const steps = [];
  let ok = true;
  for (let i = 0; i < n; i++) {
    const st = musicalPos(s, s.slices[i][0]).step;
    if (st < 0 || st >= len || steps.includes(st)) { ok = false; break; }
    steps.push(st);
  }
  if (ok && n === s.slices.length) return { steps, mode: 'grid' };
  return { steps: Array.from({ length: n }, (_, i) => Math.floor((i * len) / n)), mode: 'even' };
}

export function normalizeSample(s) {
  if (!Array.isArray(s.trim)) s.trim = [0, s.frames];
  s.trim[1] = Math.min(s.trim[1], s.frames);
  if (s.loopMode === undefined) s.loopMode = s.looped ? 1 : 0;
  delete s.looped;
  if (s.loopPt === undefined) s.loopPt = s.trim[0];
  if (s.tstr === undefined) s.tstr = s.loopMode ? 2 : 0;
  if (s.quant === undefined) s.quant = 255;
  if (s.gain === undefined) s.gain = 48;
  if (!s.bpm) s.bpm = guessBpm(s.trim[1] - s.trim[0]);
  if (!s.slices) s.slices = [];
  return s;
}

// ---------- tracks ----------
export function newTrack(sample) {
  return {
    machine: 'flex',
    sample,             // sample pool index (= Flex/Static slot number - 1), -1 = none
    sliceMode: false,
    lenMode: 0,         // SRC setup LEN: 0 OFF, 1 TIME
    loop: 1,            // SRC setup LOOP: 0 OFF, 1 ON (follow sample), 2 PIPO
    rateMode: 0,        // SRC setup RATE: 0 PTCH, 1 TSTR
    tstr: 1,            // SRC setup TSTR: 0 OFF, 1 AUTO, 2 NORM, 3 BEAT
    tsns: 64,
    ampSetup: AMP_SETUP.map(x => x.d),
    mp: Object.fromEntries(MACHINE_KEYS.map(k => [k, machineDefaults(k)])),
    v: [...LFO_PARAMS.map(p => p.d), ...AMP_PARAMS.map(p => (p ? p.d : 127)), ...fxDefaults(4), ...fxDefaults(8)],
    fx1: 4,
    fx2: 8,
    fx1Setup: [...FX[4].setup],
    fx2Setup: [...FX[8].setup],
    lfo: [0, 1, 2].map(() => ({ pmtr: 0, wave: 0, mult: 0, trig: 0 })),
    level: 108,
    mute: false,
    rec: newRecSetup(),
  };
}

export const getParam = (tr, i) => (i < 6 ? tr.mp[tr.machine][i] : tr.v[i - 6]);
export function setParam(tr, i, val) {
  if (i < 6) tr.mp[tr.machine][i] = val; else tr.v[i - 6] = val;
}

export function setFxType(tr, slot, id) {
  tr[`fx${slot}`] = id;
  tr[`fx${slot}Setup`] = [...FX[id].setup];
  const base = slot === 1 ? 12 : 18;
  fxDefaults(id).forEach((d, k) => { tr.v[base + k] = d; });
}

// Parameter descriptor for index i on a track: {l, d, f} or null (unused)
export function paramInfo(tr, i) {
  if (i < 6) return MACHINES[tr.machine].params[i];
  if (i < 12) return LFO_PARAMS[i - 6];
  if (i < 18) return AMP_PARAMS[i - 12];
  if (i < 24) return FX[tr.fx1].params[i - 18];
  return FX[tr.fx2].params[i - 24];
}

// Long name used for LFO destinations
export function paramName(tr, i) {
  const p = paramInfo(tr, i);
  const page = i < 6 ? 'SRC' : i < 12 ? 'LFO' : i < 18 ? 'AMP' : i < 24 ? 'FX1' : 'FX2';
  return `${page}·${p ? p.l : '—'}`;
}

export const PAGES = { SRC: 0, LFO: 6, AMP: 12, FX1: 18, FX2: 24 };

// assign: tracks start on slots 1–8 (like the Octatrack); false = no sample on any track
export function newPart(assign = true) {
  return {
    tracks: Array.from({ length: TRACKS }, (_, i) => newTrack(assign ? i : -1)),
    scenes: Array.from({ length: SCENES }, () => ({ tracks: Array.from({ length: TRACKS }, () => ({})), xlv: {} })),
    sceneA: 0,
    sceneB: 8,
  };
}

export function newPattern() {
  return {
    length: 16,
    part: 0,
    scaleMode: 0,  // 0 NORMAL, 1 PER TRACK
    scale: 2,      // index into SCALES (1x)
    swing: 0,      // 0..30 → 50..80 %
    tracks: Array.from({ length: TRACKS }, () => ({ steps: {}, len: 16, scale: 2 })),
  };
}
export const SCALES = [
  { l: '2x', f: 2 }, { l: '3/2x', f: 1.5 }, { l: '1x', f: 1 }, { l: '3/4x', f: 0.75 },
  { l: '1/2x', f: 0.5 }, { l: '1/4x', f: 0.25 }, { l: '1/8x', f: 0.125 },
];

export function newBank(assign = true) {
  return { parts: Array.from({ length: PARTS }, () => newPart(assign)), patterns: Array.from({ length: PATTERNS }, newPattern) };
}

// A step: {kind:'trig'|'lock', cond, locks:{[paramIndex]:v, slot?:n}, micro:-23..23, count:1..8, slide:bool}
export const newStep = (kind = 'trig') => ({ kind, cond: 0, locks: {}, micro: 0, count: 1, slide: false });

export function newProject(samples, empty = false) {
  const banks = Array.from({ length: BANKS }, () => null);
  banks[0] = newBank(!empty);
  return { version: 2, ptchFine: true, name: 'NEW PROJECT', bpm: 120, samples, rec: Array(8).fill(null), banks, ...(empty ? { empty: true } : {}) };
}

export function ensureBank(p, b) {
  if (!p.banks[b]) p.banks[b] = newBank(!p.empty);
  return p.banks[b];
}

// ---------- trig conditions (ids as stored by the Octatrack) ----------
const PCTS = [1, 2, 4, 6, 9, 13, 19, 25, 33, 41, 50, 59, 67, 75, 81, 87, 91, 94, 96, 98, 99];
export const CONDITIONS = (() => {
  const list = [
    { id: 0, label: '—' }, { id: 1, label: 'FILL' }, { id: 2, label: '!FILL' },
    { id: 3, label: 'PRE' }, { id: 4, label: '!PRE' }, { id: 5, label: 'NEI' }, { id: 6, label: '!NEI' },
    { id: 7, label: '1ST' }, { id: 8, label: '!1ST' },
  ];
  PCTS.forEach((p, i) => list.push({ id: 9 + i, label: `${p}%`, pct: p }));
  let id = 30;
  for (let b = 2; b <= 8; b++) for (let a = 1; a <= b; a++) list.push({ id: id++, label: `${a}:${b}`, a, b });
  return list;
})();
export const COND_BY_ID = Object.fromEntries(CONDITIONS.map(c => [c.id, c]));

// ---------- demo ----------
export function demoGroove(p) {
  const bank = p.banks[0];
  const s = bank.patterns[0].tracks;
  const set = (t, i, extra = {}) => { s[t].steps[i] = { ...newStep(), ...extra }; };
  [0, 4, 8, 12].forEach(i => set(0, i));
  set(0, 14, { cond: 19 });
  [4, 12].forEach(i => set(1, i));
  set(1, 15, { cond: 1 }); // FILL
  [2, 6, 10, 14].forEach(i => set(2, i));
  set(2, 15, { cond: 16, micro: 6 });
  set(3, 10);
  [0, 3, 6, 10, 13].forEach((i, n) => set(5, i, n === 3 ? { locks: { 0: 124 } } : {}));
  set(6, 0, { locks: { 19: 70 } });
  set(6, 7, { cond: 31, locks: { 0: 79 } });
  [1, 5, 9, 11].forEach((i, n) => set(7, i, { locks: { 1: n % 4 } }));
  set(7, 13, { count: 3, locks: { 1: 2 } });
  const tr = bank.parts[0].tracks;
  tr[7].sliceMode = true;
  tr[2].v[15 - 6] = 52;          // hats a bit quieter
  tr[5].v[19 - 6] = 90;          // bass: filter width
  tr[5].lfo[0] = { pmtr: 19, wave: 1, mult: 2, trig: 0 }; // LFO1 → FX1 WDTH
  tr[5].v[9 - 6] = 30;           // DEP1
  tr[6].v[24 - 6] = 47;
  tr[6].v[25 - 6] = 50;          // stab: delay feedback
  tr[6].v[29 - 6] = 40;          // delay send
  // scene 9 (B side): close the filters and boost delay
  const scB = bank.parts[0].scenes[8];
  [0, 1, 2, 3, 5].forEach(t => { scB.tracks[t][19] = 45; });
  scB.tracks[6][29] = 110;
  return p;
}

// ---------- v1 → v2 migration ----------
const V1_LOCK = { ptch: 0, strt: 1, vol: 15, bal: 16, hp: 18, lp: 19, reso: 20 };
export function migrate(p) {
  if (p && p.version === 1) p = migrateV1(p);
  if (!p || p.version !== 2) return null;
  // fill fields added after v2 shipped (setup pages, sample attributes)
  const def = newTrack(-1);
  for (const b of p.banks) if (b) for (const part of b.parts) for (const t of part.tracks) {
    for (const k of ['loop', 'rateMode', 'tstr', 'tsns']) if (t[k] === undefined) t[k] = def[k];
    if (!t.ampSetup) t.ampSetup = [...def.ampSetup];
    if (!t.rec) t.rec = newRecSetup();
  }
  if (!p.ptchFine) rescalePitch(p);
  p.samples.forEach(normalizeSample);
  if (!Array.isArray(p.rec)) p.rec = Array(8).fill(null);
  p.rec.forEach(r => r && normalizeSample(r));
  return p;
}

// Up to build v12 one PTCH step was a whole semitone (±64). Convert to the Octatrack's scale so
// tuned tracks, locks and scenes keep sounding the same (beyond ±12 they stop at ±12).
function rescalePitch(p) {
  const conv = v => clampPitch(64 + (v - 64) * PTCH_SEMI);
  const pitched = tr => ['flex', 'static', 'pickup'].includes(tr.machine);
  for (const b of p.banks) if (b) {
    for (const part of b.parts) part.tracks.forEach((tr, t) => {
      for (const m of ['flex', 'static', 'pickup']) tr.mp[m][0] = conv(tr.mp[m][0]);
      if (!pitched(tr)) return;
      tr.lfo.forEach((l, k) => { if (l.pmtr === 0) tr.v[3 + k] = Math.min(127, tr.v[3 + k] * PTCH_SEMI); }); // DEP1-3
      for (const sc of part.scenes) if (sc.tracks[t][0] !== undefined) sc.tracks[t][0] = conv(sc.tracks[t][0]);
    });
    for (const pt of b.patterns) pt.tracks.forEach((pk, t) => {
      if (!pitched(b.parts[pt.part].tracks[t])) return;
      for (const st of Object.values(pk.steps)) if (st.locks && st.locks[0] !== undefined) st.locks[0] = conv(st.locks[0]);
    });
  }
  p.ptchFine = true;
}

function migrateV1(p) {
  const bank = newBank();
  bank.parts[0].tracks = p.tracks.map(o => {
    const t = newTrack(o.sample);
    t.sliceMode = !!o.sliceMode; t.mute = !!o.mute; t.level = o.level ?? 108;
    for (const [k, i] of Object.entries(V1_LOCK)) if (o[k] !== undefined) setParam(t, i, o[k]);
    setParam(t, 12, o.atk ?? 0); setParam(t, 13, o.hold ?? 127); setParam(t, 14, o.rel ?? 127);
    return t;
  });
  bank.patterns = p.patterns.map(op => {
    const np = newPattern();
    np.length = op.length;
    np.tracks.forEach((tr, t) => {
      for (const [i, st] of Object.entries(op.tracks[t].steps)) {
        const locks = {};
        for (const [k, v] of Object.entries(st.locks || {})) {
          if (k === 'slot') locks.slot = v; else if (V1_LOCK[k] !== undefined) locks[V1_LOCK[k]] = v;
        }
        tr.steps[i] = { ...newStep(st.kind), cond: st.cond || 0, locks };
      }
    });
    return np;
  });
  const banks = Array.from({ length: BANKS }, () => null);
  banks[0] = bank;
  return { version: 2, name: p.name, bpm: p.bpm, samples: p.samples, banks };
}
