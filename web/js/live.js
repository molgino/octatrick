// Playing and live recording: the step area can turn into pads for the 8 tracks, for notes (PTCH of
// the current track) or for its slices. With ● on and the sequencer running, hits become trigs
// with locks, and turning a knob writes parameter locks to the steps that pass by.
import { PTCH_SEMI, TRACKS, getParam, newStep, sampleAt } from './model.js';

export const MODES = [['steps', 'STEPS'], ['tracks', 'TRACKS'], ['notes', 'NOTES'], ['slices', 'SLICES']];
const WHITE = [0, 2, 4, 5, 7, 9, 11, 12], BLACK = [[1, 2], [3, 4], [6, 8], [8, 10], [10, 12]]; // [semitone, half column]
const signed = n => (n > 0 ? `+${n}` : String(n).replace('-', '−'));

export const L = {
  mode: 'steps',
  armed: false,      // ● live recording
  quant: localStorage.getItem('octatrick.quant') !== '0',
  low: false,        // NOTES: lower octave
  slicePage: 0,
  take: null,        // Map 'bank:pattern' → tracks before this take (JSON)
  turn: null,        // knob being recorded {t, i, v, step}
};

// deps: { S, engine, $, trk, save, toast, trackLabel, onSteps() }
export function setupLive(d) {
  const { S, engine, $ } = d;
  const recording = () => L.armed && engine.playing;
  const pitched = t => ['flex', 'static', 'pickup'].includes(t.machine);
  const slices = () => {
    const t = d.trk(), s = sampleAt(S.project, t.sample);
    return (t.machine === 'flex' || t.machine === 'static') && s && s.slices ? s.slices.length : 0;
  };

  // ---------- recording ----------
  function patternOf(c) {
    const p = S.project.banks[c.bank].patterns[c.pattern];
    if (!L.take) L.take = new Map();
    const key = `${c.bank}:${c.pattern}`;
    if (!L.take.has(key)) L.take.set(key, JSON.stringify(p.tracks));
    return p;
  }
  function hit(t, locks = {}) {
    const c = recording() ? engine.liveStep(t) : null; // where it belongs, before the sound changes anything
    engine.padHit(t, locks);
    if (!c) return;
    const tr = patternOf(c).tracks[t];
    const st = tr.steps[c.step] || newStep();
    st.kind = 'trig';
    st.micro = L.quant ? 0 : c.micro;
    Object.assign(st.locks, locks);
    tr.steps[c.step] = st;
    engine.skipStep(t, c);
    d.save(); d.onSteps(); renderTools();
  }
  // knobs: true if the change was recorded as locks instead of changing the track
  function knob(i, v) {
    if (!recording()) return false;
    const t = S.track;
    if (!L.turn || L.turn.t !== t || L.turn.i !== i) L.turn = { t, i, v, step: -1 };
    L.turn.v = v;
    engine.st[t].live = { [i]: v };
    writeKnob(true);
    return true;
  }
  function writeKnob(force) {
    const k = L.turn;
    if (!k) return;
    if (!recording()) { knobEnd(); return; }
    const step = engine.currentSteps()[k.t];
    if (step < 0 || (step === k.step && !force)) return;
    k.step = step;
    const tr = patternOf({ bank: engine.bank, pattern: engine.patternIndex }).tracks[k.t];
    if (!tr.steps[step]) tr.steps[step] = newStep('lock');
    tr.steps[step].locks[k.i] = k.v;
    d.save(); d.onSteps();
  }
  function knobEnd() {
    if (!L.turn) return false;
    engine.st[L.turn.t].live = null;
    L.turn = null;
    renderTools();
    return true;
  }
  function arm(on) {
    L.armed = on;
    if (on) L.take = null; // a new take: ↶ goes back to here
    else knobEnd();
    render();
  }
  function undoTake() {
    for (const [key, json] of L.take || []) {
      const [b, p] = key.split(':').map(Number);
      S.project.banks[b].patterns[p].tracks = JSON.parse(json);
    }
    L.take = null;
    d.save(); d.onSteps(); render();
    d.toast('Take removed');
  }

  // ---------- drawing ----------
  function render() {
    $('liveBtn').classList.toggle('on', L.armed);
    $('modes').innerHTML = MODES.map(([k, l]) => `<button data-mode="${k}" class="${L.mode === k ? 'on' : ''}">${l}</button>`).join('');
    const pads = L.mode !== 'steps';
    $('grid').classList.toggle('hidden', pads);
    $('pages').classList.toggle('hidden', pads);
    $('pads').classList.toggle('hidden', !pads);
    $('strip').classList.toggle('hidden', !pads);
    renderNav();
    if (pads) renderPads();
    renderTools();
  }
  function renderNav() {
    const el = $('padnav');
    el.classList.toggle('hidden', L.mode === 'steps' || L.mode === 'tracks');
    if (L.mode === 'notes') el.innerHTML = `<button data-oct="1" class="${L.low ? 'on' : ''}">−12…0</button><button data-oct="0" class="${L.low ? '' : 'on'}">0…+12</button>`;
    else if (L.mode === 'slices') {
      const n = Math.max(1, Math.ceil(slices() / 16));
      L.slicePage = Math.min(L.slicePage, n - 1);
      el.innerHTML = Array.from({ length: n }, (_, i) => `<button data-sl="${i}" class="${i === L.slicePage ? 'on' : ''}">${i * 16 + 1}–${Math.min(slices(), i * 16 + 16)}</button>`).join('');
      if (!slices()) el.innerHTML = '';
    }
  }
  function renderPads() {
    const el = $('pads');
    const t = d.trk();
    el.className = `pads ${L.mode}`;
    if (L.mode === 'tracks') {
      const tracks = d.part().tracks;
      el.innerHTML = Array.from({ length: TRACKS }, (_, i) => `<button data-pad="${i}" class="${i === S.track ? 'cur' : ''}"><b>T${i + 1}</b><small></small></button>`).join('');
      el.querySelectorAll('small').forEach((x, i) => { x.textContent = d.trackLabel(tracks[i]); });
    } else if (L.mode === 'notes') {
      if (!pitched(t)) { el.innerHTML = '<p class="note">This track\'s machine has no pitch. Choose a FLEX or STATIC track.</p>'; return; }
      const base = L.low ? -12 : 0;
      const pad = (n, col, row) => `<button data-pad="${base + n}" class="${row === 1 ? 'black' : 'white'}" style="grid-column:${col}/span 2;grid-row:${row}">${signed(base + n)}</button>`;
      el.innerHTML = BLACK.map(([n, c]) => pad(n, c, 1)).join('') + WHITE.map((n, k) => pad(n, k * 2 + 1, 2)).join('');
    } else {
      const n = slices();
      if (!n) { el.innerHTML = '<p class="note">This track\'s sample has no slices yet. Make them on SRC › ✂.</p>'; return; }
      el.innerHTML = Array.from({ length: Math.min(16, n - L.slicePage * 16) }, (_, k) => `<button data-pad="${L.slicePage * 16 + k}">${L.slicePage * 16 + k + 1}</button>`).join('');
    }
  }
  // the row below the pads; in STEPS mode the trig tools are shown there instead
  function renderTools() {
    if (L.mode === 'steps') { d.renderTrigTools(); return; }
    $('hint').innerHTML = `<button id="lvQuant" class="key ${L.quant ? 'on' : ''}">QUANTIZE</button>
      <button id="lvClick" class="key ${engine.click ? 'on' : ''}">CLICK</button>
      <button id="lvUndo" ${L.take && L.take.size ? '' : 'disabled'}>↶ TAKE</button>`;
  }

  // ---------- events ----------
  $('liveBtn').onclick = () => {
    arm(!L.armed);
    if (L.armed) d.toast(engine.playing ? 'Recording: play the pads or turn knobs' : 'Ready to record: press ▶, then play the pads or turn knobs');
  };
  $('modes').onclick = e => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    L.mode = b.dataset.mode;
    if (L.mode !== 'steps') d.leaveStep();
    render(); d.onSteps();
  };
  $('padnav').onclick = e => {
    const x = e.target.dataset;
    if (x.oct !== undefined) L.low = x.oct === '1';
    else if (x.sl !== undefined) L.slicePage = Number(x.sl);
    else return;
    renderNav(); renderPads();
  };
  $('pads').addEventListener('pointerdown', e => { // several fingers at once
    const b = e.target.closest('[data-pad]');
    if (!b) return;
    e.preventDefault();
    b.classList.add('hit');
    setTimeout(() => b.classList.remove('hit'), 120);
    const n = Number(b.dataset.pad);
    if (L.mode === 'tracks') hit(n);
    else if (L.mode === 'notes') hit(S.track, { 0: 64 + n * PTCH_SEMI });
    else {
      const t = d.trk();
      if (!t.sliceMode) { t.sliceMode = true; if (getParam(t, 1) >= slices()) t.mp[t.machine][1] = 0; d.save(); }
      hit(S.track, { 1: n });
    }
  });
  $('pads').addEventListener('contextmenu', e => e.preventDefault());
  $('hint').addEventListener('click', e => {
    const id = e.target.id;
    if (id === 'lvQuant') { L.quant = !L.quant; localStorage.setItem('octatrick.quant', L.quant ? '1' : '0'); d.toast(L.quant ? 'Hits snap to the steps' : 'Hits keep their timing (µTIME)'); }
    else if (id === 'lvClick') engine.click = !engine.click;
    else if (id === 'lvUndo') { undoTake(); return; }
    else return;
    renderTools();
  });
  return { render, renderTools, knob, knobEnd, writeKnob, arm };
}
