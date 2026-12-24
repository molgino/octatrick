// Track finisher: turns one pattern into a full techno arrangement (one pattern per section) and
// leads through short, timed steps up to the export, so a good loop doesn't stay a loop.
//
// The bank it builds: pattern 16 = main loop (everything playing), patterns 1–8 = the sections,
// made from the main loop. project.fin holds the progress and is saved with the project:
//   {style, bank, step, status: 'active'|'parked'|'done', roles[8], reps[], fixes[], next}
import { TRACKS, ensureBank, getParam, newBank, newPattern, newStep, setParam, SCALES } from './model.js';

export const MAIN = 15; // pattern 16
export const LAYERS = ['KICK', 'BASS', 'HATS', 'CLAP', 'PERC', 'HOOK', 'ATMOS'];
const VOL = 15, KEEP = 7; // role KEEP: the track plays in every section

// Section: [name, bars, layers]. Layers follow LAYERS: 0 off, 1 light (quieter), 2 full.
// bass / hook: [step, semitones]; key: semitones from C. tips: kick, low end, tops, hook, trap.
export const STYLES = [
  { id: 'dub', name: 'DUB', bpm: 122, feel: 'Soft, deep, one chord echoing forever.', key: -3,
    secs: [['Intro', 16, '1010001'], ['Groove', 32, '2220101'], ['Chord opens', 32, '2220111'], ['Thin out', 16, '2010012'], ['Main', 48, '2222122'], ['Break', 16, '0010012'], ['Main again', 32, '2222222'], ['Outro', 16, '2110001']],
    kick: 'x...x...x...x...', bass: [[2,0],[7,0],[10,3]], open: '..x...x...x...x.', closed: '...x.......x....', clap: '............x...', perc: '...x......x.....',
    hook: [[3,0],[10,0]],
    tips: ['Round and short, low click. Leave it quiet; the chord is the star.', 'Sine sub, 2 or 3 notes, never on the kick.', 'Soft offbeat hat, vinyl noise, a rim here and there.', 'One minor chord stab into filter, delay, then reverb. Play the delay feedback by hand.', 'Adding a melody. If the chord is boring, move its filter instead.'] },
  { id: 'melodic', name: 'MELODIC', bpm: 124, feel: 'Warm and emotional, built around one breakdown.', key: -3,
    secs: [['Intro', 32, '2011000'], ['Groove', 32, '2221101'], ['Tease', 16, '2221111'], ['Breakdown', 32, '0000022'], ['Drop', 32, '2222122'], ['Peak', 32, '2222222'], ['Outro', 32, '2111101']],
    kick: 'x...x...x...x...', bass: [[2,0],[6,0],[10,0],[14,-2]], open: '..x...x...x...x.', closed: 'x.x.x.x.x.x.x.x.', clap: '....x.......x...', perc: '.......x..x.....',
    hook: [[0,0],[3,3],[6,7],[10,5],[13,3]],
    tips: ['Clean and punchy, tuned to the key.', 'Rolling offbeat bass, sidechained to the kick.', 'Offbeat open hat, soft 16ths, clap on 2 and 4.', 'One arp or lead, 4 or 5 notes from the minor scale. Open the filter through the breakdown.', 'Three melodies at once. Keep one and answer it with a pad.'] },
  { id: 'hypnotic', name: 'HYPNOTIC', bpm: 130, feel: 'Deep loop music. Tiny changes, no big drop.', key: -5,
    secs: [['Intro', 32, '2010101'], ['Lock in', 32, '2210101'], ['Layer', 32, '2220111'], ['Thin out', 16, '1010112'], ['Main', 48, '2221222'], ['Shift', 16, '2101121'], ['Outro', 32, '2210101']],
    kick: 'x...x...x...x...', bass: [[1,0],[2,0],[3,0],[5,0],[6,0],[7,0],[9,0],[10,0],[11,0],[13,0],[14,0],[15,0]], open: '..x...x...x...x.', closed: '.x.x.x.x.x.x.x.x', clap: '............x...', perc: 'x..x..x..x..x..x',
    hook: [[2,0],[5,1],[8,0],[11,0],[14,7]],
    tips: ['Deep, with a rumble tail behind it.', 'Kick into reverb, low-pass it, duck it: that rumble is your bass.', 'Shakers and ticks, quiet. Give one of them a 12-step length against 16.', 'A short bleep of 3 to 5 steps that never lines up twice.', 'Thinking nothing happens. Change one small thing every 8 bars and trust it.'] },
  { id: 'detroit', name: 'DETROIT', bpm: 128, feel: 'Funky, soulful chords over machine drums.', key: -3,
    secs: [['Intro', 16, '2011000'], ['Groove', 32, '2221100'], ['Chords in', 32, '2221112'], ['Break', 16, '0010022'], ['Main', 32, '2222222'], ['Strip back', 16, '2212200'], ['Main again', 32, '2222222'], ['Outro', 16, '2011101']],
    kick: 'x...x...x...x...', bass: [[0,0],[3,0],[6,12],[8,0],[11,10],[14,7]], open: '..x...x...x...x.', closed: 'x.xxx.xxx.xxx.xx', clap: '....x.......x...', perc: '..x..x....x..x..',
    hook: [[0,0],[6,2],[11,0]],
    tips: ['909 style, tight.', 'Syncopated bassline that jumps octaves.', '909 hats and ride with swing around 54 to 58 percent.', 'Minor 7 chord stab, same shape moved up and down.', 'Quantising everything. Nudge claps and stabs a little late.'] },
  { id: 'acid', name: 'ACID', bpm: 134, feel: 'One squelching line that opens and closes.', key: -3,
    secs: [['Intro', 16, '2011100'], ['Acid closed', 32, '2121110'], ['Acid opens', 32, '2122120'], ['Break', 16, '0010021'], ['Peak', 32, '2222220'], ['Strip back', 16, '2012200'], ['Peak again', 32, '2222221'], ['Outro', 16, '2011110']],
    kick: 'x...x...x...x...', bass: [[2,0],[6,0],[10,0],[14,0]], open: '..x...x...x...x.', closed: 'x.x.x.x.x.x.x.x.', clap: '....x.......x...', perc: '...x..x....x..x.',
    hook: [[0,0],[1,0],[3,12],[4,0],[6,3],[8,0],[10,12],[11,10],[13,0],[14,1]],
    tips: ['Punchy 909 with a little drive.', 'Quiet offbeat sub, or none. The acid line owns the low mids.', 'Open hat offbeat, 16th closed hats, clap on 2 and 4.', 'Saw into a resonant low-pass, with accents and slides. Record cutoff by hand in one take.', 'Hunting for a perfect 303 pattern. Random notes and a moving filter win.'] },
  { id: 'peak', name: 'PEAK TIME', bpm: 136, feel: 'Big room, driving, clear break and drop.', key: -7,
    secs: [['Intro', 32, '2011100'], ['Groove', 32, '2221101'], ['Build', 16, '2222111'], ['Break', 16, '0000022'], ['Drop', 32, '2222222'], ['Strip back', 16, '2212201'], ['Drop again', 32, '2222222'], ['Outro', 16, '2011100']],
    kick: 'x...x...x...x...', bass: [[2,0],[3,0],[6,0],[7,0],[10,0],[11,0],[14,0],[15,0]], open: '..x...x...x...x.', closed: 'x.x.x.x.x.x.x.x.', clap: '....x.......x...', perc: '...x..x..x....x.',
    hook: [[0,0],[3,0],[6,1],[8,0],[11,0],[14,3]],
    tips: ['Strong, long enough to carry the room.', 'Rumble or rolling 16ths between kicks, mono.', 'Loud offbeat hat, ride added only in the drops.', 'A 2 or 3 note stab or vocal chop, big reverb in the break.', 'A break that is too long. 16 bars is plenty.'] },
  { id: 'industrial', name: 'INDUSTRIAL', bpm: 142, feel: 'Raw, metallic, broken around the edges.', key: -7,
    secs: [['Intro', 16, '2010201'], ['Groove', 32, '2210201'], ['Noise in', 32, '2221212'], ['Break', 16, '0000222'], ['Drop', 32, '2222222'], ['Strip back', 16, '2110200'], ['Drop again', 32, '2222222'], ['Outro', 16, '2010101']],
    kick: 'x...x...x..xx...', bass: [[2,0],[6,0],[9,1],[14,0]], open: '..x...x...x...x.', closed: 'xx.xxx.xxx.xxx.x', clap: '....x.......x..x', perc: 'x..x..x...x..x..',
    hook: [[0,0],[7,1],[10,-5]],
    tips: ['Distorted, then EQ the harshness out after the drive.', 'Distorted rumble, mono, ducked hard.', 'Metal hits, noise bursts, crushed hats.', 'A scraped or resampled sound, not a melody.', 'Everything distorted. Keep two parts clean so the dirt reads.'] },
  { id: 'hard', name: 'HARD', bpm: 150, feel: 'Fast, distorted kick, short sections, no patience.', key: -7,
    secs: [['Intro', 16, '2010100'], ['Groove', 32, '2221101'], ['Break', 16, '0001022'], ['Drop', 32, '2222222'], ['Switch', 16, '2212200'], ['Break two', 16, '0001022'], ['Drop two', 32, '2222222'], ['Outro', 16, '2011100']],
    kick: 'x...x...x...x...', bass: [[2,0],[6,0],[10,0],[14,0]], open: '..x...x...x...x.', closed: 'x.x.x.x.x.x.x.x.', clap: '....x.......x...', perc: '..xx..xx..xx..xx',
    hook: [[0,0],[2,0],[3,3],[6,0],[8,7],[10,0],[11,3],[14,1]],
    tips: ['The lead instrument. Clip it in stages, then tune its tail.', 'The kick tail is the bass. Often nothing else is needed.', 'Bright offbeat hat, ride, screechy loop.', 'Rave stab, vocal shout or trance-like riff, kept short.', 'Spending the whole night on the kick. Give it one sprint, then pick one.'] },];
export const styleOf = id => STYLES.find(s => s.id === id) || STYLES[5];

// ---------- building (pure functions on the project data) ----------
const clone = x => JSON.parse(JSON.stringify(x));

// Guess what each track does from its sample name; the user can correct it before building.
export function guessRoles(p, part, pattern) {
  const rules = [[0, /kick|kik|\bbd|_bd|bassdrum/], [3, /clap|snare|\bsd|_sd|\bcp|_cp|rim/], [2, /hat|\bhh|_hh|\boh|\bch\b|cym|ride|shak/],
    [1, /bass|sub|303|rumble/], [6, /pad|atmo|drone|noise|amb|texture|wind/], [5, /stab|lead|synth|chord|vox|voc|acid|melo|arp|key/]];
  const roles = part.tracks.map((tr, t) => {
    if (!Object.keys(pattern.tracks[t].steps).length) return KEEP;
    const s = p.samples[tr.sample];
    const hit = s && rules.find(r => r[1].test(s.name.toLowerCase()));
    return hit ? hit[0] : 4;
  });
  if (!roles.includes(0) && roles[0] === 4) roles[0] = 0;
  return roles;
}

// A bank nobody has touched yet, or -1
export function freeBank(p) {
  const blank = JSON.stringify(newBank(!p.empty));
  return p.banks.findIndex(b => !b || JSON.stringify(b) === blank);
}

// One section from the main loop: silence, thin out or keep each track.
function sectionPattern(main, part, roles, mask, hasNext) {
  const out = clone(main);
  const lv = roles.map(r => (r === KEEP ? 2 : Number(mask[r])));
  const has = t => Object.keys(main.tracks[t].steps).length > 0;
  // a break without its own sounds would be silent: keep the upper parts, quietly
  if (!lv.some((l, t) => l && has(t))) {
    roles.forEach((r, t) => { if (r > 1) lv[t] = 1; });
    if (!lv.some((l, t) => l && has(t))) lv.fill(1);
  }
  out.tracks.forEach((tr, t) => {
    if (!lv[t]) { tr.steps = {}; delete tr.rec; return; }
    const len = out.scaleMode ? tr.len : out.length;
    for (const [i, st] of Object.entries(tr.steps)) {
      if (st.kind !== 'trig') continue;
      if (lv[t] === 1) st.locks[VOL] = Math.max(0, (st.locks[VOL] ?? getParam(part.tracks[t], VOL)) - 18);
      // with FILL on, the kick drops out before the next section
      if (roles[t] === 0 && hasNext && !st.cond && Number(i) >= len * 0.75) st.cond = 2;
    }
  });
  return out;
}

export const playsOf = (bars, pt) => Math.max(1, Math.round((bars * 16 * SCALES[pt.scale].f) / pt.length));

// Write all sections of the style into the finisher's bank, from its main loop.
export function spread(p) {
  const { style, bank, roles } = p.fin, secs = styleOf(style).secs, bk = ensureBank(p, bank);
  const main = bk.patterns[MAIN], part = bk.parts[main.part];
  for (let i = 0; i < 8; i++) bk.patterns[i] = secs[i] ? sectionPattern(main, part, roles, secs[i][2], i < secs.length - 1) : newPattern();
  p.fin.reps = secs.map(s => playsOf(s[1], main));
}

const newFin = (style, bank, roles) => ({ style, bank, step: 0, status: 'active', roles, reps: [], fixes: [], next: '' });

// Build around an existing pattern: it is copied (with its bank's parts) into a free bank.
export function buildFromPattern(p, b, i, style, roles) {
  const to = freeBank(p);
  if (to < 0) return false;
  const src = ensureBank(p, b), bk = newBank(false);
  bk.parts = clone(src.parts);
  bk.patterns[MAIN] = clone(src.patterns[i]);
  p.banks[to] = bk;
  p.fin = newFin(style, to, roles);
  spread(p);
  return true;
}

// Build a new project's track from the style. Samples 0–8 are the factory kit plus the pad.
export function buildFromStyle(p, styleId) {
  const st = styleOf(styleId), bk = p.banks[0] = newBank(true), pt = bk.patterns[MAIN], tr = bk.parts[0].tracks;
  const put = (t, i, x = {}) => { pt.tracks[t].steps[i] = { ...newStep(), ...x }; };
  const pitch = n => { const k = Math.max(-12, Math.min(12, st.key + n)); return k ? { 0: 64 + k * 5 } : {}; };
  const each = (s, f) => [...s].forEach((c, i) => c === 'x' && f(i));
  [0, 5, 3, 2, 7, 4, styleId === 'acid' ? 5 : 6, 8].forEach((smp, t) => { tr[t].sample = smp; });
  // T1 kick, T2 bass, T3 open hat, T4 closed hat, T5 perc, T6 clap, T7 hook, T8 atmos
  each(st.kick, i => put(0, i));
  st.bass.forEach(([i, n]) => put(1, i, { locks: pitch(n) }));
  each(st.open, i => put(2, i));
  each(st.closed, i => { if (st.open[i] !== 'x') put(3, i); });
  if (st.open[15] !== 'x') put(3, 15, { cond: 64 }); // 8:8, a small turn
  each(st.perc, i => put(4, i, { locks: { 1: styleId === 'industrial' || styleId === 'hard' ? 3 : 1 } }));
  each(st.clap, i => put(5, i));
  [13, 14, 15].forEach(i => { if (st.clap[i] !== 'x') put(5, i, { cond: 1 }); }); // FILL roll
  st.hook.forEach(([i, n]) => put(6, i, { locks: pitch(n) }));
  put(7, 0, { cond: 35, locks: pitch(0) }); // 1:4, the pad is four bars long
  [112, 92, 74, 56, 70, 86, 78, 64].forEach((l, t) => { tr[t].level = l; });
  tr[4].sliceMode = true;
  const set = (t, i, v) => setParam(tr[t], i, v);
  set(1, 19, styleId === 'melodic' ? 80 : 60);                    // bass: darker
  set(6, 24, 47); set(6, 25, 50); set(6, 29, styleId === 'dub' ? 80 : 40); // hook: delay
  set(6, 19, 85);
  if (styleId === 'acid') { set(6, 20, 95); set(6, 19, 55); tr[6].lfo[0] = { pmtr: 19, wave: 1, mult: 0, trig: 0 }; set(6, 6, 8); set(6, 9, 40); }
  // crossfader to the right: close the filters, more delay on the hook
  const B = bk.parts[0].scenes[8];
  [1, 4, 7].forEach(t => { B.tracks[t][19] = 40; });
  B.tracks[6][29] = 115;
  p.bpm = st.bpm;
  p.fin = newFin(styleId, 0, [0, 1, 2, 2, 4, 3, 5, 6]);
  spread(p);
}

// Progress read from storage or a backup: drop it if it doesn't fit (never trust its contents)
export function checkFin(p) {
  const f = p.fin;
  if (!f) return;
  const int = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
  const ok = STYLES.some(s => s.id === f.style) && int(f.bank, 0, 15) && p.banks[f.bank] && int(f.step, 0, STEPS.length - 1)
    && ['active', 'parked', 'done'].includes(f.status) && Array.isArray(f.roles) && f.roles.length === TRACKS && f.roles.every(r => int(r, 0, KEEP))
    && Array.isArray(f.reps) && f.reps.length === styleOf(f.style).secs.length && f.reps.every(r => int(r, 1, 999));
  if (!ok) { delete p.fin; return; }
  f.fixes = (Array.isArray(f.fixes) ? f.fixes : []).slice(0, 5).map(x => ({ t: String(x.t || '').slice(0, 120), ok: !!x.ok }));
  f.next = String(f.next || '').slice(0, 160);
}

// ---------- steps ----------
// a: action buttons (main = open the main loop, spread = rebuild sections, song = play all, export, table)
const STEPS = [
  { t: 'Hear the whole track', m: 5, how: ['Tap PLAY TRACK and let it run once.', 'Judge nothing. It is a skeleton with placeholder sounds.'], done: 'You heard the end.', a: ['song'] },
  { t: 'Kick and bass', m: 25, tip: [0, 1], how: ['Open the main loop. Everything is built from this one pattern.', 'Try at most 5 kicks from the library, then keep one.', 'Change the bass sound or its steps until it leaves room for the kick.'], done: 'Kick and bass alone make you nod.', a: ['main'] },
  { t: 'Drum groove', m: 25, tip: [2], how: ['Swap the hat, clap and perc samples.', 'Hold a step for µTIME: move a clap or perc slightly late.', 'Give two or three hits a % condition.'], done: 'The drums can loop for a minute without annoying you.', a: ['main'] },
  { t: 'One hook', m: 25, tip: [3], how: ['One sound on the hook track, chosen in 5 minutes.', 'Delete half of its trigs, then listen again.', 'Lock the filter on two steps.'], done: 'You know it when it comes back.', a: ['main'] },
  { t: 'Finish or park', m: 5, tip: [4], how: ['Does the kick and bass make you move?', 'Is there one sound you would recognise?', 'Would you play it to a friend after a mix?'], done: 'Two times yes: finish it. Otherwise park it without guilt.', gate: 1, a: ['main'] },
  { t: 'Spread it out', m: 5, how: ['Tap UPDATE SECTIONS. Your main loop is copied into every section, following the map.', 'Then listen to the track once.'], done: 'All sections use your sounds.', a: ['spread', 'song'] },
  { t: 'Carve', m: 25, how: ['Tap a section on the map to open its pattern.', 'Remove one more thing than feels right.', 'From here on, edit the sections and not the main loop.'], done: 'Every section differs from the one before.', a: ['song'] },
  { t: 'Transitions', m: 25, how: ['PLAY TRACK turns FILL on for the last round of each section. The kick already drops out there.', 'Add one or two trigs with the FILL condition: a roll, a noise, a crash.', 'Copy them to the other sections.'], done: 'You hear every change coming.', a: ['song'] },
  { t: 'Movement', m: 25, how: ['Set scene B: closed filters, more delay.', 'Move the crossfader through the breaks while the track plays.', 'Put one slow LFO on the hook filter.'], done: 'Three things move over the track.', a: ['song'] },
  { t: 'Listen, hands off', m: 10, how: ['Play the track and put the phone down.', 'Write at most 5 problems below. Fix nothing yet.'], done: 'The list has 5 lines or fewer.', fixes: 1, a: ['song'] },
  { t: 'Fix the list', m: 25, how: ['Take the first line, fix it, tick it.', 'If a fix takes over 5 minutes, delete that part.'], done: 'Every line is ticked or removed.', fixes: 1, a: ['song'] },
  { t: 'Levels', m: 15, how: ['MIX page: turn every track down, then bring up kick, bass, clap, hats, hook, atmos.', 'Check it quietly on the phone speaker, then on headphones.'], done: 'Nothing jumps out and nothing is missing.', a: ['song'] },
  { t: 'Load it on the Octatrack', m: 20, how: ['Export the project and copy it to the card.', 'In the ARRANGER, make one row per section from the table below. Use REP to reach the bar count.', 'Play the arrangement from the start and watch the bar counter.'], done: 'The Octatrack plays the whole track.', table: 1, a: ['export'] },
  { t: 'Record it', m: 20, how: ['Record the main outputs into Ableton or the MPC in one take, moving the crossfader by hand.', 'Second take only if something went wrong.', 'Export a 24 bit WAV and send it to one person.'], done: 'The WAV exists. The track is finished.', table: 1, a: [] },
];
const STUCK = [
  ['I cannot start', 'Press play, then START 5 MIN. You may stop when it rings.'],
  ['I am bored of it', 'You heard the loop hundreds of times, a listener has not. Take a day off this track, not a new track.'],
  ['I want to start a new one', 'Write one line in the idea box, then do one more step here.'],
  ['I do not know what to add', 'Nothing. Mute one part for a section and bring it back.'],
  ['I keep tweaking one sound', 'Resample it on the REC page and use the recording. Now it is decided.'],
];
const LIMIT = 2; // tracks in progress at the same time

const ls = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('octatrick.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('octatrick.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---------- user interface ----------
export function setupFinisher(app) {
  const { S, engine, $, esc, openSheet, closeSheet, toast, save, patName } = app;
  const V = { style: 'peak', roles: null, more: '' };
  let timer = ls.get('finTimer', null), root = null;
  const fin = () => S.project && S.project.fin;
  const names = () => ({ s: styleOf(fin().style), f: fin() });
  const list = () => names().s.secs.map((x, i) => ({ bank: fin().bank, pattern: i, plays: fin().reps[i] }));
  const secs = (plays, pt) => (plays * pt.length * 15) / (S.project.bpm * SCALES[pt.scale].f);
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;

  const mine = () => timer && fin() && timer.id === S.project.id && timer.step === fin().step;
  const left = () => Math.max(0, timer.left ?? Math.ceil((timer.end - Date.now()) / 1000));
  const setTimer = t => { timer = t; ls.set('finTimer', t); };

  function map(style, bankIdx) {
    return `<div class="finmap" id="finMap">${style.secs.map(([n, b, m], i) => `<button data-sec="${i}" ${bankIdx === undefined ? 'disabled' : ''} style="flex:${b} 1 0" aria-label="${n}, ${b} bars">${[...m].map(x => `<i class="l${x}"></i>`).join('')}<b>${b}</b></button>`).join('')}</div>`;
  }
  const mapNames = `<div class="finnames">${LAYERS.map(l => `<span>${l}</span>`).join('')}<span>BARS</span></div>`;

  // ---- choosing a style ----
  async function openStart() {
    const src = app.pat(), can = !app.patternEmpty(src), style = styleOf(V.style);
    if (!V.roles) V.roles = guessRoles(S.project, app.part(), src);
    const open = (await app.listProjects()).filter(m => m.fin === 'active' && m.id !== S.project.id);
    const full = open.length >= LIMIT;
    root = openSheet('FINISH A TRACK', `
      <p class="note">Pick a style. You get a full arrangement first, then 14 short steps to the finished track.</p>
      <div class="patgrid finstyles">${STYLES.map(s => `<button data-style="${s.id}" class="${s.id === V.style ? 'on' : ''}">${s.name}<small>${s.bpm} BPM</small></button>`).join('')}</div>
      <p class="note"><b>${style.feel}</b></p>
      <div class="finrow">${mapNames}${map(style)}</div>
      ${full ? `<p class="note"><b>Two tracks are already in progress:</b> ${open.map(m => esc(m.name)).join(', ')}. Finish or park one of them first (☰ › Projects).</p>` : `
      ${can ? `<button class="big key accent" id="finUse">FINISH ${patName(S.bank, S.pattern)} AS ${style.name}</button>
      <p class="note">Copies this pattern into an empty bank and builds the sections there. The original and your tempo (${S.project.bpm} BPM) stay as they are. Check what each track does:</p>
      <div class="finroles">${V.roles.map((r, t) => `<label>T${t + 1} ${esc(app.trackLabel(app.part().tracks[t]))}<select data-role="${t}">${[...LAYERS, 'ALWAYS ON'].map((l, i) => `<option value="${i}"${i === r ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`).join('')}</div>` : ''}
      <button class="big ${can ? '' : 'key accent'}" id="finNew" style="margin-top:12px">NEW ${style.name} PROJECT, ${style.bpm} BPM</button>`}`);
    root.querySelector('.finstyles').onclick = e => { const x = e.target.closest('[data-style]'); if (x) { V.style = x.dataset.style; openStart(); } };
    root.onchange = e => { if (e.target.dataset.role) V.roles[e.target.dataset.role] = Number(e.target.value); };
    if (full) return;
    if (can) $('finUse').onclick = () => {
      if (engine.playing) engine.stop();
      if (!buildFromPattern(S.project, S.bank, S.pattern, V.style, V.roles)) { toast('All 16 banks are in use. Duplicate the project and clear a bank first.', 5000); return; }
      V.roles = null; app.goTo(fin().bank, MAIN); save(); openStep();
    };
    $('finNew').onclick = async () => {
      if (app.busyRecording()) { toast('Stop the recording first'); return; }
      $('finNew').disabled = true;
      try { await app.styleProject(V.style); V.roles = null; app.goTo(0, MAIN); openStep(); toast(`${S.project.name} created`); } catch (e) { console.error(e); toast('Could not create the project: ' + e.message, 5000); }
    };
  }

  // ---- the current step ----
  function openStep() {
    const { s, f } = names(), st = STEPS[f.step], bk = S.project.banks[f.bank], on = mine();
    const btn = { main: `<button data-act="main">OPEN MAIN LOOP ${patName(f.bank, MAIN)}</button>`, spread: '<button data-act="spread">UPDATE SECTIONS</button>', song: `<button data-act="song" id="finSong">${engine.song ? '■ STOP' : '▶ PLAY TRACK'}</button>`, export: '<button data-act="export">EXPORT</button>' };
    const total = f.reps.reduce((a, r, i) => a + secs(r, bk.patterns[i]), 0);
    const ideas = ls.get('ideas', []);
    root = openSheet(`${s.name} · STEP ${f.step + 1} OF ${STEPS.length}`, f.status === 'active' ? `
      <div class="finprog">${STEPS.map((_, i) => `<i class="${i < f.step ? 'd' : i === f.step ? 'c' : ''}"></i>`).join('')}</div>
      <div class="finhead"><h3>${st.t}</h3><b id="finClock">${mmss(on ? left() : st.m * 60)}</b></div>
      ${f.next ? `<p class="note finnext"><b>You left yourself this:</b> ${esc(f.next)}</p>` : ''}
      <ol class="finhow">${st.how.map(h => `<li>${h}</li>`).join('')}${(st.tip || []).map(i => `<li>${s.name}: ${s.tips[i]}</li>`).join('')}</ol>
      <p class="finhow"><b>Done when:</b> ${st.done}</p>
      <div class="row">${on && left() ? `<button data-act="pause">${timer.left != null ? 'RESUME' : 'PAUSE'}</button><button data-act="reset">RESET TIMER</button>` : `<button data-act="t">START ${st.m} MIN</button>${st.m > 5 ? '<button data-act="t5">START 5 MIN</button>' : ''}`}${st.a.map(k => btn[k]).join('')}</div>
      ${st.fixes ? `<ul class="samples">${f.fixes.map((x, i) => `<li><input type="checkbox" id="fx${i}" data-fix="${i}"${x.ok ? ' checked' : ''}><label class="nm" for="fx${i}">${esc(x.t)}</label><button data-unfix="${i}" aria-label="Remove">✕</button></li>`).join('')}</ul>${f.fixes.length < 5 ? '<form class="finform" data-form="fix"><input maxlength="120" aria-label="Problem" placeholder="Hats too loud after the break"><button>ADD</button></form>' : ''}` : ''}
      <div class="finrow">${mapNames}${map(s, f.bank)}</div>
      <p class="note" id="finSec">${mmss(total)} at ${S.project.bpm} BPM. Bright = full, dim = light. Tap a section to open it.</p>
      ${st.table ? table() : ''}
      <div class="row"><button class="key accent" data-act="next">${st.gate ? 'FINISH IT' : f.step === STEPS.length - 1 ? 'TRACK IS FINISHED' : 'DONE, NEXT STEP'}</button>${f.step ? '<button data-act="back">BACK</button>' : ''}<button data-act="park">PARK IT</button></div>
      <form class="finform" data-form="next"><input maxlength="160" value="${esc(f.next)}" aria-label="Next time I start with" placeholder="Next time I start with…"><button>KEEP</button></form>
      <details${V.more === 'stuck' ? ' open' : ''}><summary>Stuck?</summary>${STUCK.map(x => `<p class="note"><b>${x[0]}.</b> ${x[1]}</p>`).join('')}</details>
      <details${V.more === 'ideas' ? ' open' : ''}><summary>Idea box (${ideas.length})</summary><form class="finform" data-form="idea"><input maxlength="160" aria-label="New idea" placeholder="One line, then back to work"><button>SAVE</button></form>
      <ul class="samples">${ideas.map((x, i) => `<li><span class="nm">${esc(x)}</span><button data-unidea="${i}" aria-label="Delete idea">✕</button></li>`).join('')}</ul></details>` : `
      <p class="finhow">${f.status === 'done' ? 'This track is finished. Leave it alone and start the next one.' : `Parked at step ${f.step + 1}, ${st.t}. Everything is kept.`}</p>
      <div class="finrow">${mapNames}${map(s, f.bank)}</div>${table()}
      <div class="row">${btn.song}<button data-act="reopen">CONTINUE THIS TRACK</button><button data-act="other">START ANOTHER ONE</button></div>`);
    root.onclick = click; root.onsubmit = submit;
    root.onchange = e => { const i = e.target.dataset.fix; if (i !== undefined) { f.fixes[i].ok = e.target.checked; save(); } };
    tick();
  }
  function table() {
    const { s, f } = names(); let bar = 1;
    return `<div class="fintable"><b>ROW</b><b>PATTERN</b><b>SECTION</b><b>BARS</b>${s.secs.map(([n, b], i) => { const r = `<span>${i}</span><span>${patName(f.bank, i)}</span><span>${n}, from bar ${bar}</span><span>${b}</span>`; bar += b; return r; }).join('')}</div>`;
  }

  function playSong(from = 0) {
    if (engine.playing) engine.stop();
    const l = list();
    app.goTo(l[from].bank, l[from].pattern);
    engine.startSong(l, from);
    app.renderHeader();
  }

  async function click(e) {
    const x = e.target.closest('button'), f = fin();
    if (!x || !f) return;
    const d = x.dataset;
    if (d.sec !== undefined) {
      const i = Number(d.sec);
      if (engine.song) { playSong(i); tick(); } else { if (engine.playing) engine.stop(); app.goTo(f.bank, i); closeSheet(); toast(`${patName(f.bank, i)}: ${names().s.secs[i][0]}`); }
      return;
    }
    if (d.unfix !== undefined) { f.fixes.splice(Number(d.unfix), 1); save(); openStep(); return; }
    if (d.unidea !== undefined) { const l = ls.get('ideas', []); l.splice(Number(d.unidea), 1); ls.set('ideas', l); V.more = 'ideas'; openStep(); return; }
    V.more = '';
    const start = m => { setTimer({ id: S.project.id, step: f.step, end: Date.now() + m * 6e4 }); openStep(); };
    switch (d.act) {
      case 't': start(STEPS[f.step].m); break;
      case 't5': start(5); break;
      case 'pause': setTimer(timer.left != null ? { id: timer.id, step: timer.step, end: Date.now() + timer.left * 1000 } : { ...timer, left: left() }); openStep(); break;
      case 'reset': setTimer(null); openStep(); break;
      case 'main': if (engine.playing) engine.stop(); app.goTo(f.bank, MAIN); closeSheet(); break;
      case 'song': if (engine.song) { engine.stop(); app.renderHeader(); } else playSong(); tick(); break;
      case 'export': app.openExport(); break;
      case 'spread':
        if (!confirm(`Rebuild all sections from ${patName(f.bank, MAIN)}? Changes you made inside the sections are replaced. You can undo it with ↶ in the pattern sheet.`)) return;
        if (engine.playing) engine.stop();
        app.snapshot('update sections', f.bank, () => spread(S.project)); toast('All sections updated'); openStep(); break;
      case 'next':
        if (mine()) setTimer(null);
        f.next = '';
        if (f.step === STEPS.length - 1) f.status = 'done'; else f.step++;
        save(); openStep(); $('sheet').firstElementChild.scrollTop = 0; break;
      case 'back': if (mine()) setTimer(null); f.step--; save(); openStep(); break;
      case 'park': if (mine()) setTimer(null); f.status = 'parked'; save(); openStep(); break;
      case 'reopen': {
        const n = (await app.listProjects()).filter(m => m.fin === 'active' && m.id !== S.project.id).length;
        if (n >= LIMIT) { toast('Two tracks are already in progress. Finish or park one first.', 5000); return; }
        f.status = 'active'; save(); openStep(); break;
      }
      case 'other': V.roles = null; openStart(); break;
    }
  }
  function submit(e) {
    e.preventDefault();
    const v = e.target.querySelector('input').value.trim(), f = fin(), k = e.target.dataset.form;
    if (k === 'next') { f.next = v; save(); toast('Kept for next time'); return; }
    if (!v) return;
    if (k === 'fix') { f.fixes.push({ t: v, ok: false }); save(); }
    if (k === 'idea') { ls.set('ideas', [v, ...ls.get('ideas', [])].slice(0, 50)); V.more = 'ideas'; }
    openStep();
  }

  // clock, song position and the button in the transport row
  function tick() {
    const f = fin(), b = $('finBtn'), on = mine();
    b.classList.toggle('hidden', !f || f.status !== 'active');
    if (f && f.status === 'active') b.textContent = on ? mmss(left()) : `${f.step + 1}/${STEPS.length}`;
    b.classList.toggle('on', !!(on && left() && timer.left == null));
    if (on && !left() && !timer.rung) {
      setTimer({ ...timer, rung: true });
      toast('Time is up. Good enough is done.', 5000);
      if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
      if (engine.ctx) [0, 0.2, 0.4].forEach(d => engine.tick(engine.ctx.currentTime + d, true));
    }
    if (!root || !root.querySelector('#finMap')) return;
    if (on && $('finClock')) $('finClock').textContent = mmss(left());
    if ($('finSong')) $('finSong').textContent = engine.song ? '■ STOP' : '▶ PLAY TRACK';
    [...$('finMap').children].forEach((c, i) => c.classList.toggle('play', !!engine.song && engine.bank === f?.bank && engine.patternIndex === i));
  }
  setInterval(tick, 400);
  $('finBtn').onclick = () => openStep();

  return { open: () => { V.roles = null; if (fin()) openStep(); else openStart(); }, tick };
}
