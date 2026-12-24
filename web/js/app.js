import { Engine } from './engine.js';
import { factoryKit, padSound } from './kit.js';
import {
  BANK_LETTERS, CONDITIONS, COND_BY_ID, FX, FX1_TYPES, FX2_TYPES, LFO_MULTS, LFO_TRIGS, LFO_WAVES,
  MACHINES, MACHINE_KEYS, MAX_SLOTS, PAGES, PARTS, SCALES, SCENES, TRACKS,
  AMP_SETUP, FX_SETUP, PICKUP_SETUP, SRC_SETUP,
  demoGroove, ensureBank, sliceSteps, getParam, migrate, newPattern, newProject, newStep, normalizeSample, paramInfo, paramName,
  setFxType, setParam, REC_BASE, REC_SOURCES, REC_TRIG, QUANT_MODES, sampleAt,
} from './model.js';
import { openEditor } from './editor.js';
import * as store from './store.js';
import { decodeTo44k, startRecording, trimSilence } from './importer.js';
import { buildExport, encodeWav, otName } from './export.js';
import * as lib from './library.js';
import { bindKnobs, knobSvg } from './knob.js';
import { makeBackup, openBackup } from './backup.js';
import { L, setupLive } from './live.js';
import { setupTuner } from './tuner.js';
import { buildFromStyle, checkFin, setupFinisher, styleOf } from './finisher.js';
import { bindPad, closePad, openPad, padOpen } from './valuepad.js';

// Shown in the menu so you can check which version is running
const BUILD = '2026-12-24 · v17';

const $ = id => document.getElementById(id);
const engine = new Engine();
const audioCache = new Map();

const S = {
  project: null,
  bank: 0,
  pattern: 0,
  track: 0,
  page: 0,
  tab: 'SRC',
  sel: null,        // selected step (p-lock edit)
  setup: false,     // showing the SETUP page of the current tab (double-tap a tab)
  scn: null,        // scene edit: 'A' | 'B' | null
  follow: localStorage.getItem('octatrick.follow') === '1', // grid page follows the playhead
  trigPaste: null,  // copied trig (JSON) while paste mode is on
  pageClip: null,   // copied page: {offset: step}
  trigUndo: null,   // {b, p, t, steps} before the last page paste / clear / trig paste
  clip: null,       // {pattern, track, part} copies (JSON) for paste
};

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const bank = () => ensureBank(S.project, S.bank);
const pat = () => bank().patterns[S.pattern];
const part = () => bank().parts[pat().part];
const trk = () => part().tracks[S.track];
const patTrack = () => pat().tracks[S.track];
const patName = (b, i) => `${BANK_LETTERS[b]}${String(i + 1).padStart(2, '0')}`;
const trackLen = () => (pat().scaleMode ? patTrack().len : pat().length);
const editScene = () => (S.scn ? part().scenes[S.scn === 'A' ? part().sceneA : part().sceneB] : null);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- persistence ----------
let saveTimer;
function save() {
  S.project.changed = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 400);
}
// write pending changes right now (the app is being hidden or reloaded)
function flushSave() {
  if (!saveTimer) return Promise.resolve();
  clearTimeout(saveTimer);
  saveTimer = null;
  return store.saveProject(S.project).catch(e => toast('Save failed: ' + e.message));
}

async function channelsFor(id) {
  if (!audioCache.has(id)) audioCache.set(id, await store.loadAudio(id));
  return audioCache.get(id);
}

// the open project no longer uses this audio; a duplicate of the project may still need it
async function dropAudio(id) {
  await flushSave();
  if (S.project.sharesAudio) await store.releaseAudio([id]); else await store.deleteAudio(id);
}

async function addSample(name, channels, slices) {
  if (S.project.samples.length >= MAX_SLOTS) throw new Error('All 128 sample slots are used');
  const id = uid();
  await store.saveAudio(id, channels);
  audioCache.set(id, channels);
  engine.setBuffer(id, channels);
  S.project.samples.push(normalizeSample({ id, name, frames: channels[0].length, channels: channels.length, slices: slices || [] }));
  save();
  return S.project.samples.length - 1;
}

// copies and undo steps refer to sample slots and patterns, so they end with a project / slot change
function resetClips() {
  Object.assign(S, { clip: null, trigPaste: null, pageClip: null, trigUndo: null });
  Object.assign(PS, { undo: null, tool: 'select' });
}

// Make p the open project. Its audio is loaded from the phone's storage.
async function adopt(p) {
  if (engine.playing) engine.stop();
  live.arm(false);
  L.take = null;
  resetClips();
  Object.assign(S, { project: p, bank: 0, pattern: 0, track: 0, sel: null, scn: null, page: 0 });
  Object.assign(engine, { project: p, bank: 0, patternIndex: 0 });
  engine.ensure(); // only now: its timers need a project
  audioCache.clear();
  engine.clearBuffers();
  let missing = 0;
  for (const s of [...p.samples, ...p.rec.filter(Boolean)]) {
    const ch = await channelsFor(s.id);
    if (ch) engine.setBuffer(s.id, ch); else missing++;
  }
  await store.setCurrent(p.id);
  if (missing) toast(`${missing} sample${missing === 1 ? ' is' : 's are'} missing on this phone`, 5000);
}

async function freeName(name) {
  const used = new Set((await store.listProjects()).map(m => m.name));
  let n = 2, out = name;
  while (used.has(out)) out = `${name.slice(0, 20)} ${n++}`;
  return out;
}

async function freshProject(withDemo) {
  await flushSave();
  const p = newProject([], !withDemo);
  p.id = uid();
  p.name = await freeName(withDemo ? 'OCTATRICK DEMO' : p.name);
  await adopt(p);
  if (withDemo) {
    for (const k of factoryKit()) p.samples[await addSample(k.name, [k.data], k.slices)].lib = 'factory:' + k.name;
    demoGroove(p);
  }
  save();
  await flushSave();
}

// a new project with a full arrangement in the given style (track finisher)
async function styleProject(style) {
  await flushSave();
  const p = newProject([], false);
  p.id = uid();
  p.name = await freeName(styleOf(style).name);
  await adopt(p);
  for (const k of [...factoryKit(), padSound()]) p.samples[await addSample(k.name, [k.data], k.slices)].lib = 'factory:' + k.name;
  buildFromStyle(p, style);
  save();
  await flushSave();
}

const busyRecording = () => engine.st.some((_, n) => engine.recState(n) === 'rec');

async function openProject(id) {
  if (busyRecording()) { toast('Stop the recording first'); return false; }
  await flushSave();
  let p = null;
  try { p = migrate(await store.loadProject(id)); } catch (e) { console.warn(e); }
  if (!p) { toast('This project cannot be read. It was left unchanged.', 5000); return false; }
  checkFin(p);
  await adopt(p);
  return true;
}

function syncEngine() {
  if (!engine.playing) { engine.bank = S.bank; engine.patternIndex = S.pattern; }
}

async function boot() {
  // Never overwrite a stored project just because it could not be read this time.
  let raw, legacy = false, list;
  try {
    list = await store.listProjects();
    const id = await store.currentId();
    raw = id && await store.loadProject(id);
    if (!list.length) { // first start, or coming from a build with a single project
      raw = await store.loadLegacy();
      legacy = !!raw;
    }
  } catch (e) {
    console.error(e);
    openSheet('STORAGE NOT AVAILABLE', `<p class="note">The phone did not let Octatrick open its storage (${esc(e.message || e)}). Your projects have not been changed. Close the app completely and open it again.</p><div class="row"><button id="bootRetry" class="key accent">TRY AGAIN</button></div>`);
    $('bootRetry').onclick = () => location.reload();
    return;
  }
  let p = null;
  try { p = migrate(raw); } catch (e) { console.warn(e); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (p) {
    checkFin(p);
    if (legacy) { p.id = uid(); p.changed = Date.now(); await store.saveProject(p); }
    await adopt(p);
  } else {
    await freshProject(!list.length); // the demo only on the very first start
    if (raw) toast('Your project could not be read. It was left unchanged; a new one is open instead.', 9000);
    else if (list.length) toast('Pick a project in ☰ › Projects');
  }
  syncEngine();
  engine.onPatternChange = (b, i) => { S.bank = b; S.pattern = i; S.sel = null; renderAll(); };
  engine.onSongEnd = () => { renderHeader(); finisher.tick(); };
  engine.onRecorded = (n, ch) => storeRecording(n, ch).catch(e => toast('Recording failed: ' + e.message));
  engine.onRecState = () => { renderTracks(); if (S.tab === 'REC' && !S.setup) renderPageExtra(); };
  engine.onRecTrig = (t, time) => {
    const set = engine.track(t).rec;
    // a sequenced recording with RLEN MAX records one pattern length
    const len = set.rlen >= 64 ? engine.pattern().length : null;
    recStart(t, time, len);
  };
  buildStatic();
  renderAll();
  setupTuner($('tuner'), engine, () => S.track);
  requestAnimationFrame(frame);
  window.octatrick = { S, engine }; // for debugging from the console
}

// ---------- rendering ----------
function buildStatic() {
  $('condSel').innerHTML = CONDITIONS.map(c => `<option value="${c.id}">${c.id === 0 ? 'NO COND' : c.label}</option>`).join('');
  $('countSel').innerHTML = [1, 2, 3, 4, 5, 6, 7, 8].map(n => `<option value="${n}">${n}×</option>`).join('');
  $('tabs').innerHTML = ['SRC', 'AMP', 'LFO', 'FX1', 'FX2', 'MIX', 'REC'].map(t => `<button data-tab="${t}">${t}</button>`).join('');
  $('pages').innerHTML = [0, 1, 2, 3].map(i => `<button data-page="${i}">${i + 1}</button>`).join('');
  $('tracks').innerHTML = Array.from({ length: TRACKS }, (_, i) => `<button data-track="${i}"><b>T${i + 1}</b><small></small></button>`).join('');
  $('grid').innerHTML = Array.from({ length: 16 }, (_, i) => `<button class="step" data-step="${i}"><span class="n"></span><span class="c"></span></button>`).join('');
  const opts = Array.from({ length: SCENES }, (_, i) => `<option value="${i}">${i + 1}</option>`).join('');
  $('sceneA').innerHTML = opts; $('sceneB').innerHTML = opts;
}

function renderAll() {
  closePad();
  renderHeader(); renderTracks(); renderGrid(); renderStepbar(); renderScenes(); renderParams();
  live.render();
}

function renderHeader() {
  $('nameBtn').textContent = S.project.name;
  $('bpmVal').textContent = String(Math.round(S.project.bpm * 10) / 10);
  const np = engine.nextPattern;
  $('patBtn').textContent = `${patName(S.bank, S.pattern)}·P${pat().part + 1}${np ? '›' + patName(np.bank, np.pattern) : ''}`;
  $('lenBtn').textContent = pat().scaleMode ? `${patTrack().len}/${pat().length}` : pat().length;
  $('playBtn').classList.toggle('on', engine.playing);
  $('playBtn').textContent = engine.playing ? '■' : '▶';
  const pages = Math.ceil(trackLen() / 16);
  [...$('pages').children].forEach((b, i) => { b.classList.toggle('on', i === S.page); b.classList.toggle('off', i >= pages); });
  [...$('tabs').children].forEach(b => {
    b.classList.toggle('on', b.dataset.tab === S.tab);
    b.classList.toggle('setup', S.setup && b.dataset.tab === S.tab);
    b.textContent = b.dataset.tab + (S.setup && b.dataset.tab === S.tab ? ' ⚙' : '');
  });
}

function trackLabel(t) {
  if (t.mute) return 'MUTE';
  if (t.machine === 'thru') return 'THRU';
  if (t.machine === 'neighbor') return 'NEIGHB';
  if (t.machine === 'pickup') return 'PICKUP';
  const s = sampleAt(S.project, t.sample);
  return t.sample >= REC_BASE ? `R${t.sample - REC_BASE + 1}${s ? '' : ' (empty)'}` : s ? s.name : '—';
}

function renderTracks() {
  [...$('tracks').children].forEach((b, i) => {
    const t = part().tracks[i];
    b.classList.toggle('on', i === S.track);
    b.classList.toggle('muted', t.mute);
    b.classList.toggle('scnmode', !!S.scn);
    b.classList.toggle('recording', engine.recState(i) === 'rec');
    b.querySelector('small').textContent = trackLabel(t);
  });
}

function renderGrid() {
  const steps = patTrack().steps;
  const len = trackLen();
  [...$('grid').children].forEach((b, k) => {
    const i = S.page * 16 + k;
    const st = steps[i];
    b.className = 'step';
    if (st) {
      b.classList.add(st.kind === 'lock' ? 'lock' : 'trig');
      if (Object.keys(st.locks || {}).length) b.classList.add('haslocks');
    }
    if (i >= len) b.classList.add('beyond');
    if (S.sel === i) b.classList.add('sel');
    if (patTrack().rec && patTrack().rec[i]) b.classList.add('rectrig');
    b.querySelector('.n').textContent = i + 1;
    const tags = [];
    if (st && st.cond) tags.push(COND_BY_ID[st.cond].label);
    if (st && st.count > 1) tags.push(`${st.count}×`);
    if (st && st.slide) tags.push('SL');
    if (st && st.micro) tags.push(st.micro > 0 ? '›' : '‹');
    b.querySelector('.c').textContent = tags.join(' ');
  });
  // all steps in miniature above the pads
  if (L.mode !== 'steps') $('strip').innerHTML = Array.from({ length: len }, (_, i) => `<i class="${steps[i] ? (steps[i].kind === 'lock' ? 'lock' : 'trig') : ''}${i % 4 ? '' : ' beat'}"></i>`).join('');
}

// trig tools under the grid: copy / paste / clear the visible page, undo, paste mode, follow
function snapTrack(tag) {
  S.trigUndo = { tag, b: S.bank, p: S.pattern, t: S.track, steps: JSON.stringify(patTrack().steps), rec: JSON.stringify(patTrack().rec || {}) };
}
function renderTrigTools() {
  if (L.mode !== 'steps') return; // the row shows the pad tools
  const el = $('hint');
  if (S.trigPaste) {
    el.innerHTML = `<span class="tt-msg">Tap steps to paste the trig</span><button id="ttUndo" ${S.trigUndo ? '' : 'disabled'} aria-label="Undo">↶</button><button id="ttDone" class="key accent">DONE</button>`;
    return;
  }
  el.innerHTML = `<span class="tt-lbl">PAGE ${S.page + 1}</span>
    <button id="ttCopy">COPY</button><button id="ttPaste" ${S.pageClip ? '' : 'disabled'}>PASTE</button><button id="ttClear">CLEAR</button>
    <button id="ttUndo" ${S.trigUndo ? '' : 'disabled'} aria-label="Undo">↶</button>
    <button id="ttFollow" class="key ${S.follow ? 'on' : ''}" aria-label="Page follows playhead">FOLLOW</button>`;
}
function pageRange() {
  const a = S.page * 16;
  return [a, Math.min(a + 16, trackLen())];
}
function bindTrigTools() {
  $('hint').addEventListener('click', e => {
    const id = e.target.id;
    const pt = patTrack();
    const [a, b] = pageRange();
    if (id === 'ttCopy') {
      S.pageClip = {};
      for (let i = a; i < b; i++) if (pt.steps[i]) S.pageClip[i - a] = JSON.stringify(pt.steps[i]);
      toast(`Page ${S.page + 1} of T${S.track + 1} copied (${Object.keys(S.pageClip).length} trigs)`);
    } else if (id === 'ttPaste' && S.pageClip) {
      snapTrack('page');
      for (let i = a; i < b; i++) delete pt.steps[i];
      for (const [k, v] of Object.entries(S.pageClip)) if (a + Number(k) < b) pt.steps[a + Number(k)] = JSON.parse(v);
      toast(`Pasted into page ${S.page + 1}`);
    } else if (id === 'ttClear') {
      snapTrack('page');
      for (let i = a; i < b; i++) { delete pt.steps[i]; if (pt.rec) delete pt.rec[i]; }
      toast(`Page ${S.page + 1} of T${S.track + 1} cleared`);
    } else if (id === 'ttUndo' && S.trigUndo) {
      const u = S.trigUndo;
      const tr = S.project.banks[u.b].patterns[u.p].tracks[u.t];
      tr.steps = JSON.parse(u.steps); tr.rec = JSON.parse(u.rec);
      S.trigUndo = null;
      toast('Undone');
    } else if (id === 'ttFollow') {
      S.follow = !S.follow;
      localStorage.setItem('octatrick.follow', S.follow ? '1' : '0');
      toast(S.follow ? 'The grid follows the playhead' : 'The grid stays on the page you choose');
    } else if (id === 'ttDone') {
      S.trigPaste = null;
    } else return;
    save(); renderGrid(); renderTrigTools();
  });
  $('trigCopy').onclick = () => {
    const st = patTrack().steps[S.sel];
    if (!st) { toast('Empty step — nothing to copy'); return; }
    S.trigPaste = JSON.stringify(st);
    S.trigUndo = null;
    S.sel = null;
    toast('Trig copied — tap steps to paste it (any track or page)');
    renderAll();
  };
}

function renderStepbar() {
  $('stepbar').classList.toggle('hidden', S.sel === null);
  $('scenebar').classList.toggle('hidden', S.sel !== null); // scenes can't be edited from a step
  $('hint').classList.toggle('hidden', S.sel !== null || !!S.scn);
  renderTrigTools();
  if (S.sel === null) return;
  const st = patTrack().steps[S.sel];
  $('stepLabel').textContent = `STEP ${S.sel + 1}`;
  $('kindBtn').textContent = st ? (st.kind === 'lock' ? 'LOCK TRIG' : 'TRIG') : 'EMPTY';
  for (const id of ['condSel', 'microIn', 'countSel', 'slideBtn', 'clrLocks']) $(id).disabled = !st;
  $('condSel').value = String(st ? st.cond || 0 : 0);
  $('microIn').value = st ? st.micro || 0 : 0;
  $('microVal').textContent = microLabel(st ? st.micro || 0 : 0);
  $('countSel').value = String(st ? st.count || 1 : 1);
  $('slideBtn').classList.toggle('on', !!(st && st.slide));
  $('recTrigBtn').classList.toggle('on', !!(patTrack().rec && patTrack().rec[S.sel]));
}
const microLabel = n => (n === 0 ? '0' : `${n > 0 ? '+' : '−'}${Math.abs(n)}/384`);

function renderScenes() {
  $('sceneA').value = String(part().sceneA);
  $('sceneB').value = String(part().sceneB);
  $('xfade').value = Math.round(engine.xfade * 127);
  const b = $('sceneEdit');
  b.textContent = S.scn ? `EDIT ${S.scn}` : 'SCN';
  b.classList.toggle('scn', !!S.scn);
}

function sliceCount(t) {
  const s = sampleAt(S.project, t.sample);
  return s && s.slices ? s.slices.length : 0;
}

const sel = (id, options, value, attrs = '') =>
  `<select id="${id}" ${attrs}>${options.map(([v, l]) => `<option value="${v}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

function renderPageExtra() {
  const t = trk();
  const st = S.sel !== null ? patTrack().steps[S.sel] : null;
  const box = $('pageExtra');
  if (S.tab === 'SRC') {
    const sampleMachine = t.machine === 'flex' || t.machine === 'static';
    let sampleBtn = '';
    if (sampleMachine) {
      const s = sampleAt(S.project, t.sample);
      const lock = st && st.locks.slot !== undefined ? sampleAt(S.project, st.locks.slot) : null;
      sampleBtn = `<button id="pickSample">${S.sel !== null
        ? `SAMPLE LOCK: ${st && st.locks.slot !== undefined ? `${slotLabel(st.locks.slot)}: ${esc(lock ? lock.name : 'empty')}` : 'none'}`
        : t.sample >= 0 ? `${slotLabel(t.sample)}: ${esc(s ? s.name : 'empty')}` : 'Choose sample…'}</button>`;
    }
    const smp = sampleAt(S.project, st && st.locks.slot !== undefined ? st.locks.slot : t.sample);
    box.innerHTML = `<div class="r src">${sel('machineSel', MACHINE_KEYS.map(k => [k, MACHINES[k].label]), t.machine, S.sel !== null || S.scn ? 'disabled' : '')}
        ${sampleBtn}${sampleMachine ? `<button id="editSample" aria-label="Audio editor" ${smp ? '' : 'disabled'}>✂</button>` : ''}</div>
      ${sampleMachine && !S.setup && smp && smp.slices.length && S.sel === null ? `<div class="r"><button id="linLocks">LINEAR LOCKS</button><button id="rndLocks">RANDOM LOCKS</button></div>` : ''}
      ${sampleMachine && !S.setup ? `<p class="setupline one">⚙ LOOP ${SRC_SETUP[0].opts[t.loop]} · SLIC ${t.sliceMode ? 'ON' : 'OFF'} · LEN ${SRC_SETUP[2].opts[t.lenMode || 0]} · RATE ${SRC_SETUP[3].opts[t.rateMode]} · TSTR ${SRC_SETUP[4].opts[t.tstr]}</p>` : ''}
      ${t.machine === 'thru' ? '<p class="note">THRU plays the phone\'s microphone/input through this track\'s AMP and FX when a trig fires.</p>' : ''}
      ${t.machine === 'neighbor' ? '<p class="note">NEIGHBOR processes the previous track\'s output with this track\'s AMP and FX.</p>' : ''}
      ${t.machine === 'pickup' ? '<p class="note">PICKUP (looper) is exported to the Octatrack but not playable in Octatrick yet.</p>' : ''}`;
  } else if (S.tab === 'LFO' && !S.setup) {
    box.innerHTML = `<p class="setupline">${t.lfo.map((l, k) => `LFO${k + 1} → ${paramName(t, l.pmtr)}`).join(' · ')} <small>— tap LFO again for setup</small></p>`;
  } else if (S.tab === 'LFO') {
    const dests = Array.from({ length: 30 }, (_, i) => [i, paramName(t, i)]);
    box.innerHTML = [0, 1, 2].map(k => `<div class="r lfo"><span>LFO${k + 1}</span>
      ${sel(`lfoP${k}`, dests, t.lfo[k].pmtr, `class="dst" data-lfo="${k}" data-f="pmtr"`)}
      ${sel(`lfoW${k}`, LFO_WAVES.map((w, i) => [i, w]), t.lfo[k].wave, `data-lfo="${k}" data-f="wave"`)}
      ${sel(`lfoM${k}`, LFO_MULTS.map((m, i) => [i, '×' + m]), t.lfo[k].mult, `class="mlt" data-lfo="${k}" data-f="mult"`)}
      ${sel(`lfoT${k}`, LFO_TRIGS.map((m, i) => [i, m]), t.lfo[k].trig, `data-lfo="${k}" data-f="trig"`)}</div>`).join('');
  } else if (S.tab === 'FX1' || S.tab === 'FX2') {
    const slot = S.tab === 'FX1' ? 1 : 2;
    const types = slot === 1 ? FX1_TYPES : FX2_TYPES;
    box.innerHTML = `<div class="r">${sel('fxSel', types.map(id => [id, FX[id].name]), t[`fx${slot}`], S.sel !== null || S.scn ? 'disabled' : '')}</div>
      ${S.setup ? '' : `<p class="setupline"><small>Tap ${S.tab} again for the effect's setup page</small></p>`}`;
  } else if (S.tab === 'REC') {
    box.innerHTML = S.setup ? '' : recPageHtml();
    drawRecWave();
  } else if (S.tab === 'MIX') {
    box.innerHTML = `<div class="r"><button id="muteBtn" class="toggle key ${t.mute ? 'on' : ''}">${t.mute ? 'MUTED' : 'MUTE'}</button>
      <button id="patSettings">Pattern: length, scale, swing…</button></div>`;
  } else box.innerHTML = '';
}

function renderParams() {
  renderPageExtra();
  const t = trk();
  const st = S.sel !== null ? patTrack().steps[S.sel] : null;
  const sc = editScene();
  let html = '';
  if (S.setup) { $('sliders').innerHTML = setupHtml(t); if (padOpen()) markPad(); return; }
  if (S.tab === 'REC') { $('sliders').innerHTML = ''; return; }
  if (S.tab === 'MIX') {
    const xlv = sc ? sc.xlv[S.track] : undefined;
    const v = sc ? (xlv ?? t.level) : t.level;
    html = sliderHtml('level', 'LEVEL', v, 127, String(v), { scene: !!sc, sceneSet: xlv !== undefined, dim: S.sel !== null, def: 108 });
  } else {
    const base = PAGES[S.tab];
    for (let i = base; i < base + 6; i++) {
      const info = paramInfo(t, i);
      if (!info) continue;
      let v = getParam(t, i), locked = false, sceneSet = false;
      if (st && st.locks[i] !== undefined) { v = st.locks[i]; locked = true; }
      if (sc && sc.tracks[S.track][i] !== undefined) { v = sc.tracks[S.track][i]; sceneSet = true; }
      const { min, max, fmt, sliced } = paramRange(t, i);
      const bip = !sliced && info.d === 64 && String(fmt(64)) === '0';
      html += sliderHtml(i, info.l, Math.min(v, max), max, fmt(Math.min(v, max)), { locked, editing: S.sel !== null, scene: !!sc, sceneSet, def: sliced ? 0 : info.d, bip,
        min, snap: info.snap, ends: [fmt(min), fmt(max)] });
    }
  }
  $('sliders').innerHTML = html;
  if (padOpen()) markPad();
}

// range and display of parameter i on track t (STRT picks a slice in slice mode)
function paramRange(t, i) {
  const info = paramInfo(t, i);
  const sliced = i === 1 && t.sliceMode && sliceCount(t) > 0 && (t.machine === 'flex' || t.machine === 'static');
  if (sliced) return { sliced, min: 0, max: sliceCount(t) - 1, fmt: v => `SL ${v + 1}` };
  return { sliced, min: info.min || 0, max: info.max || 127, fmt: info.f || String };
}

// ---------- exact values (value pad) ----------
let padSel = '';
const padInput = () => $('sliders').querySelector(padSel);
function markPad() {
  const inp = padInput();
  if (!inp) { closePad(); return; }
  $('sliders').querySelectorAll('.padtarget').forEach(x => x.classList.remove('padtarget'));
  inp.parentElement.classList.add('padtarget');
}
function padFor(inp) {
  const setup = inp.dataset.setup;
  const id = inp.dataset.param;
  if (id === 'level' && S.sel !== null) return; // LEVEL can't be locked to a step
  padSel = setup ? `[data-setup="${setup}"]` : `[data-param="${id}"]`;
  const t = trk();
  const isParam = !setup && id !== 'level';
  const info = isParam ? paramInfo(t, Number(id)) : {};
  const { fmt } = isParam ? paramRange(t, Number(id)) : { fmt: String };
  const box = inp.parentElement;
  const kn = box.querySelector('.kn');
  const label = setup ? box.querySelector('span').firstChild.textContent.trim() : box.querySelector('.kname').textContent;
  const where = S.sel !== null ? ` · STEP ${S.sel + 1}` : S.scn ? ` · SCENE ${S.scn}` : '';
  openPad({
    title: `T${S.track + 1} ${label}${where}`, unit: info.unit, fmt,
    min: Number(inp.min || 0), max: Number(inp.max), def: kn && kn.dataset.def !== undefined ? Number(kn.dataset.def) : undefined,
    big: info.snap || 10,
    get: () => { const x = padInput(); return x ? Number(x.value) : 0; },
    set: (v, final) => {
      const x = padInput();
      if (!x) { closePad(); return; }
      x.value = String(v);
      x.dispatchEvent(new Event('input', { bubbles: true }));
      if (final) x.dispatchEvent(new Event('change', { bubbles: true }));
    },
    mark: markPad,
  });
  box.scrollIntoView({ block: 'end' }); // scroll-margin keeps it above the pad
}

// SETUP pages: values live in the part (not lockable), like on the Octatrack
function setupHtml(t) {
  let items = [];
  let note = '';
  if (S.tab === 'SRC') {
    if (t.machine === 'flex' || t.machine === 'static') items = SRC_SETUP.map(d => [`src:${d.k}`, d, d.k === 'sliceMode' ? (t.sliceMode ? 1 : 0) : t[d.k] ?? d.d]);
    else if (t.machine === 'pickup') items = PICKUP_SETUP.map(d => [`src:${d.k}`, d, t[d.k] ?? d.d]);
    else note = `${MACHINES[t.machine].label} has no setup parameters.`;
  } else if (S.tab === 'AMP') items = AMP_SETUP.map((d, i) => [`amp:${i}`, d, t.ampSetup[i]]);
  else if (S.tab === 'FX1' || S.tab === 'FX2') {
    const slot = S.tab === 'FX1' ? 1 : 2;
    const defs = FX_SETUP[t[`fx${slot}`]] || [];
    items = defs.map((d, i) => (d ? [`fx:${slot}:${i}`, d, t[`fx${slot}Setup`][i]] : null)).filter(Boolean);
    if (!items.length) note = `${FX[t[`fx${slot}`]].name} has no setup parameters.`;
  } else if (S.tab === 'LFO') note = 'Destination, waveform, multiplier and trig mode for each LFO are above.';
  else if (S.tab === 'REC') {
    items = REC_SETUP.map(d => [`rec:${d.k}`, d, d.get ? d.get(t.rec) : t.rec[d.k]]);
    note = 'Recording setup is stored in the part and exported. QPL and the INAB/INCD routing are used on the Octatrack only.';
  }
  const ctl = ([key, d, v]) => d.opts
    ? `<label class="sprm"><span>${d.l}</span><select data-setup="${key}">${d.opts.map((o, i) => `<option value="${i}" ${i === v ? 'selected' : ''}>${o}</option>`).join('')}</select>${d.help ? `<small>${esc(d.help)}</small>` : ''}</label>`
    : `<label class="sprm"><span>${d.l} <b>${v}</b></span><input type="range" min="0" max="${d.range}" value="${v}" data-setup="${key}">${d.help ? `<small>${esc(d.help)}</small>` : ''}</label>`;
  return `<div class="setuphead">${S.tab} SETUP<small>tap ${S.tab} to go back</small></div>
    <div class="setupgrid">${items.map(ctl).join('')}</div>${note ? `<p class="note">${note}</p>` : ''}`;
}

function applySetup(el) {
  const t = trk();
  const [kind, a, b] = el.dataset.setup.split(':');
  const v = Number(el.value);
  if (kind === 'src') {
    if (a === 'sliceMode') {
      if (v && !sliceCount(t)) toast('This sample has no slices yet — make them in the audio editor (✂)');
      t.sliceMode = !!v; setParam(t, 1, 0);
    } else t[a] = v;
  } else if (kind === 'amp') t.ampSetup[Number(a)] = v;
  else if (kind === 'fx') t[`fx${a}Setup`][Number(b)] = v;
  else if (kind === 'rec') {
    const d = REC_SETUP.find(x => x.k === a);
    if (d.set) d.set(t.rec, v); else t.rec[a] = v;
    const lbl = el.parentElement.querySelector('b');
    if (lbl) lbl.textContent = d.fmt ? d.fmt(t.rec) : String(v);
    save();
    return;
  }
  const lbl = el.parentElement.querySelector('b');
  if (lbl) lbl.textContent = String(v);
  save();
}

// a parameter knob (drives a hidden range input; see knob.js)
function sliderHtml(id, label, v, max, disp, o) {
  const cls = [o.locked && 'locked', o.editing && 'editing', o.scene && 'scene', o.sceneSet && 'sceneset', o.dim && 'dim'].filter(Boolean).join(' ');
  const x = o.locked || o.sceneSet ? `<span class="x" data-unlock="${id}">✕</span>` : '';
  return `<div class="prm knob ${cls}"><span class="kname">${label}</span>
    <div class="kn" ${o.def !== undefined ? `data-def="${o.def}"` : ''} ${o.snap ? `data-snap="${o.snap}"` : ''} data-bip="${o.bip ? 1 : 0}">${knobSvg((v - (o.min || 0)) / ((max - (o.min || 0)) || 1), o.bip)}</div>
    <span class="kends"><i>${esc((o.ends || [0, max])[0])}</i><i>${esc((o.ends || [0, max])[1])}</i></span>
    <span class="kval"><button class="kv" aria-label="Type ${label}"><b>${esc(disp)}</b></button>${x}</span>
    <input class="kinp" type="range" min="${o.min || 0}" max="${max}" value="${v}" data-param="${id}" tabindex="-1"></div>`;
}

// playhead
let lastKey = '';
const markStrip = cur => { if (L.mode !== 'steps') [...$('strip').children].forEach((x, i) => x.classList.toggle('play', i === cur)); };
function frame() {
  live.writeKnob();
  const steps = engine.currentSteps();
  const playingHere = engine.playing && engine.bank === S.bank && engine.patternIndex === S.pattern;
  const cur = playingHere ? steps[S.track] : -1;
  const key = `${cur}:${S.page}`;
  if (key !== lastKey) {
    lastKey = key;
    if (playingHere && S.follow && S.sel === null && !S.trigPaste && cur >= 0) {
      const pg = Math.floor(cur / 16);
      if (pg !== S.page) { S.page = pg; renderHeader(); renderGrid(); }
    }
    [...$('grid').children].forEach((b, k) => b.classList.toggle('play', S.page * 16 + k === cur));
    [...$('pages').children].forEach((b, i) => b.classList.toggle('playing', cur >= 0 && Math.floor(cur / 16) === i));
    markStrip(cur);
  }
  requestAnimationFrame(frame);
}

// ---------- interaction ----------
function longPress(el, selector, onTap, onHold, ms = 380) {
  let timer = null, target = null, held = false, sx = 0, sy = 0;
  el.addEventListener('pointerdown', e => {
    target = e.target.closest(selector);
    if (!target) return;
    held = false; sx = e.clientX; sy = e.clientY;
    timer = setTimeout(() => { held = true; onHold(target); if (navigator.vibrate) navigator.vibrate(15); }, ms);
  });
  el.addEventListener('pointermove', e => {
    if (timer && (Math.abs(e.clientX - sx) > 12 || Math.abs(e.clientY - sy) > 12)) { clearTimeout(timer); timer = null; target = null; }
  });
  el.addEventListener('pointerup', () => {
    if (!target) return;
    clearTimeout(timer);
    if (!held) onTap(target);
    target = null;
  });
  el.addEventListener('pointercancel', () => { clearTimeout(timer); target = null; });
  el.addEventListener('contextmenu', e => e.preventDefault());
}

function bind() {
  // audio unlock / iOS recovery after the app was in the background
  for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) document.addEventListener(ev, () => engine.wake(), { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') engine.checkAlive(); else flushSave(); });
  window.addEventListener('pagehide', () => flushSave());
  window.addEventListener('pageshow', () => engine.checkAlive());
  engine.onRebuild = () => { if (LIB.previewer) { LIB.previewer.stop(); LIB.previewer = null; } renderHeader(); };

  $('playBtn').onclick = () => {
    if (engine.playing) engine.stop();
    else { engine.bank = S.bank; engine.patternIndex = S.pattern; engine.start(); }
    renderHeader();
  };
  const fillOn = v => { engine.fill = v; $('fillBtn').classList.toggle('on', v); };
  $('fillBtn').addEventListener('pointerdown', () => fillOn(true));
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => $('fillBtn').addEventListener(ev, () => fillOn(false)));

  $('bpmBox').addEventListener('click', e => {
    const d = e.target.dataset.bpm;
    if (d) S.project.bpm = Math.max(30, Math.min(300, Math.round(S.project.bpm) + Number(d)));
    else if (e.target.id === 'bpmVal') {
      const v = parseFloat(String(prompt('Tempo (30–300 BPM)', S.project.bpm) || '').replace(',', '.'));
      if (v >= 30 && v <= 300) S.project.bpm = Math.round(v * 10) / 10;
    }
    renderHeader(); save();
  });

  $('nameBtn').onclick = () => {
    const v = prompt('Project name (A–Z, 0–9, _ and -; this becomes the Octatrack project name)', S.project.name);
    if (v && v.trim()) { S.project.name = otName(v.trim()).replace(/_/g, ' ').trim() || 'OCTATRICK'; renderHeader(); save(); }
  };

  $('pages').onclick = e => {
    const b = e.target.closest('[data-page]');
    if (!b) return;
    const i = Number(b.dataset.page);
    if (i >= Math.ceil(trackLen() / 16)) return;
    S.page = i;
    renderHeader(); renderGrid(); renderTrigTools();
  };
  $('lenBtn').onclick = openPatternSettings;
  $('patBtn').onclick = () => openPatterns();
  $('menuBtn').onclick = openMenu;

  longPress($('tracks'), '[data-track]', b => {
    S.track = Number(b.dataset.track);
    if (!engine.playing && !S.scn && !L.armed) engine.preview(S.track);
    S.sel = null;
    if (S.page >= Math.ceil(trackLen() / 16)) S.page = 0;
    renderAll();
  }, b => {
    const t = part().tracks[Number(b.dataset.track)];
    t.mute = !t.mute;
    renderTracks(); renderParams(); save();
  });

  longPress($('grid'), '[data-step]', b => {
    const i = S.page * 16 + Number(b.dataset.step);
    if (i >= trackLen()) return;
    const steps = patTrack().steps;
    if (S.trigPaste) {
      if (!S.trigUndo || S.trigUndo.tag !== 'paste') snapTrack('paste');
      steps[i] = JSON.parse(S.trigPaste);
      if (!engine.playing) engine.preview(S.track, steps[i]);
      renderGrid(); renderTrigTools(); save(); return;
    }
    if (S.sel !== null) { S.sel = i; renderAll(); return; }
    if (steps[i]) delete steps[i];
    else { steps[i] = newStep(); if (!engine.playing) engine.preview(S.track, steps[i]); }
    renderGrid(); save();
  }, b => {
    const i = S.page * 16 + Number(b.dataset.step);
    if (i >= trackLen()) return;
    S.sel = i; S.scn = null;
    const st = patTrack().steps[i];
    if (st && st.kind === 'trig' && !engine.playing) engine.preview(S.track, st);
    renderAll();
  });

  // step (trig) page
  const curStep = () => patTrack().steps[S.sel];
  $('stepDone').onclick = () => { S.sel = null; renderAll(); };
  $('kindBtn').onclick = () => {
    const steps = patTrack().steps;
    const st = steps[S.sel];
    if (!st) steps[S.sel] = newStep();
    else if (st.kind === 'trig') st.kind = 'lock';
    else delete steps[S.sel];
    renderAll(); save();
  };
  $('condSel').onchange = e => { const st = curStep(); if (st) { st.cond = Number(e.target.value); renderGrid(); save(); } };
  $('countSel').onchange = e => { const st = curStep(); if (st) { st.count = Number(e.target.value); renderGrid(); save(); } };
  $('microIn').oninput = e => {
    const st = curStep();
    if (!st) return;
    st.micro = Number(e.target.value);
    $('microVal').textContent = microLabel(st.micro);
    save();
  };
  $('microIn').onchange = () => renderGrid();
  $('recTrigBtn').onclick = () => {
    const pt = patTrack();
    if (!pt.rec) pt.rec = {};
    if (pt.rec[S.sel]) delete pt.rec[S.sel]; else pt.rec[S.sel] = 1;
    renderStepbar(); renderGrid(); save();
  };
  $('slideBtn').onclick = () => { const st = curStep(); if (st) { st.slide = !st.slide; renderStepbar(); renderGrid(); save(); } };
  $('clrLocks').onclick = () => { const st = curStep(); if (st) { st.locks = {}; renderAll(); save(); } };

  // scenes + crossfader
  $('sceneA').onchange = e => { part().sceneA = Number(e.target.value); save(); renderParams(); };
  $('sceneB').onchange = e => { part().sceneB = Number(e.target.value); save(); renderParams(); };
  $('xfade').oninput = e => { engine.xfade = Number(e.target.value) / 127; };
  $('sceneEdit').onclick = () => {
    S.scn = S.scn === null ? 'A' : S.scn === 'A' ? 'B' : null;
    if (S.scn) S.sel = null;
    if (S.scn) toast(`Editing scene ${S.scn === 'A' ? part().sceneA + 1 : part().sceneB + 1}: turn knobs to lock values to the scene`);
    renderAll();
  };

  $('tabs').onclick = e => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    if (b.dataset.tab === S.tab) S.setup = !S.setup && S.tab !== 'MIX';
    else { S.tab = b.dataset.tab; S.setup = false; }
    closePad();
    renderHeader(); renderParams();
  };

  // sliders
  bindKnobs($('sliders'));
  bindPad();
  $('sliders').addEventListener('input', e => {
    if (e.target.dataset.setup) { applySetup(e.target); return; }
    const id = e.target.dataset.param;
    if (id === undefined) return;
    const v = Number(e.target.value);
    const t = trk();
    const sc = editScene();
    if (id === 'level') {
      if (S.sel !== null) return;
      if (sc) sc.xlv[S.track] = v; else t.level = v;
      e.target.parentElement.querySelector('b').textContent = String(v);
      save();
      return;
    }
    const i = Number(id);
    if (!sc && S.sel === null && live.knob(i, v)) { e.target.parentElement.querySelector('b').textContent = paramRange(t, i).fmt(v); return; }
    if (sc) sc.tracks[S.track][i] = v;
    else if (S.sel !== null) {
      const steps = patTrack().steps;
      if (!steps[S.sel]) steps[S.sel] = newStep('lock');
      steps[S.sel].locks[i] = v;
    } else setParam(t, i, v);
    e.target.parentElement.querySelector('b').textContent = paramRange(t, i).fmt(v);
    if (S.sel !== null) e.target.parentElement.classList.add('locked');
    if (sc) e.target.parentElement.classList.add('sceneset');
    save();
  });
  $('sliders').addEventListener('change', e => {
    if (e.target.dataset.setup) {
      applySetup(e.target);
      if (!engine.playing) engine.preview(S.track, null);
      return;
    }
    if (live.knobEnd()) { renderGrid(); renderParams(); return; } // recorded as locks: the track keeps its own value
    renderGrid(); renderStepbar();
    if (!engine.playing && !S.scn && S.tab !== 'LFO') engine.preview(S.track, S.sel !== null ? patTrack().steps[S.sel] : null);
    renderParams();
  });
  $('sliders').addEventListener('click', e => {
    const typed = e.target.closest('.kv') || (e.target.closest('.sprm b'));
    if (typed) {
      e.preventDefault();
      const inp = typed.closest('.prm, .sprm').querySelector('input[type=range]');
      if (inp) padFor(inp);
      return;
    }
    const id = e.target.dataset && e.target.dataset.unlock;
    if (id === undefined) return;
    e.preventDefault();
    const sc = editScene();
    if (sc) { if (id === 'level') delete sc.xlv[S.track]; else delete sc.tracks[S.track][id]; }
    else { const st = patTrack().steps[S.sel]; if (st) delete st.locks[id]; }
    renderAll(); save();
  });

  // page extras (machine, sample, slice, LFO setup, FX type, mute)
  $('pageExtra').addEventListener('click', e => {
    if (e.target.closest('.setupline') && !S.setup) { S.setup = true; closePad(); renderHeader(); renderParams(); return; }
    if (e.target.closest('#pickSample')) openLibrary(true);
    if (e.target.closest('#editSample')) {
      const st = S.sel !== null ? patTrack().steps[S.sel] : null;
      editSample(st && st.locks.slot !== undefined ? st.locks.slot : trk().sample);
    }
    if (e.target.closest('#linLocks')) placeSliceLocks(trk().sample, 'linear');
    if (e.target.closest('#rndLocks')) placeSliceLocks(trk().sample, 'random');
    if (e.target.closest('#muteBtn')) { trk().mute = !trk().mute; renderTracks(); renderParams(); save(); }
    if (e.target.closest('#patSettings')) openPatternSettings();
  });
  $('pageExtra').addEventListener('change', async e => {
    const t = trk();
    const el = e.target;
    if (el.id === 'machineSel') {
      t.machine = el.value;
      if (t.machine === 'thru') {
        try { await engine.enableInput(); } catch (err) { toast('Microphone not available: ' + err.message); }
      }
      renderTracks();
    } else if (el.id === 'fxSel') setFxType(t, S.tab === 'FX1' ? 1 : 2, Number(el.value));
    else if (el.dataset.lfo !== undefined) t.lfo[Number(el.dataset.lfo)][el.dataset.f] = Number(el.value);
    save(); renderParams();
  });

  bindRec();
  bindTrigTools();
  $('sheetClose').onclick = closeSheet;
  $('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
}

// ---------- sheets ----------
function openSheet(title, html) {
  if (onSheetClose) { const f = onSheetClose; onSheetClose = null; f(); }
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = html;
  $('sheet').classList.remove('hidden');
  return $('sheetBody');
}
let onSheetClose = null;
function closeSheet() {
  if (onSheetClose) { const f = onSheetClose; onSheetClose = null; f(); }
  $('sheet').classList.add('hidden'); $('sheetBody').innerHTML = '';
}

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

const patternEmpty = p => p.tracks.every(t => !Object.keys(t.steps).length);

// Pattern sheet. Tool modes work like the Octatrack's copy/paste: pick a tool, then tap patterns.
// SELECT: switch pattern (cued while playing) · COPY: tap the source (then switches to PASTE) ·
// PASTE: every tapped pattern gets the copy · CLEAR: tapped patterns are cleared. UNDO reverts the last change.
const PS = { tool: 'select', undo: null };
function openPatterns(viewBank = S.bank) {
  if (typeof viewBank !== 'number') viewBank = S.bank;
  const b = S.project.banks[viewBank];
  const np = engine.nextPattern;
  const clip = S.clip || {};
  if (PS.tool === 'paste' && !clip.pattern) PS.tool = 'select';
  const tools = [['select', 'SELECT'], ['copy', 'COPY'], ['paste', 'PASTE'], ['clear', 'CLEAR']];
  const hint = {
    select: engine.playing ? 'Tap a pattern: it starts when the current one ends.' : 'Tap a pattern to open it.',
    copy: 'Tap the pattern to copy.',
    paste: `Tap patterns to paste ${clip.patternName || ''} into them — as many as you like.`,
    clear: 'Tap patterns to clear them.',
  }[PS.tool];
  const body = openSheet('BANKS · PATTERNS · PARTS', `
    <div class="patgrid banks">${[...BANK_LETTERS].map((l, i) => `<button data-bank="${i}" class="${i === viewBank ? 'on' : ''} ${S.project.banks[i] ? '' : 'empty'}">${l}</button>`).join('')}</div>
    <div class="lenrow tools">${tools.map(([k, l]) => `<button data-tool="${k}" class="${PS.tool === k ? 'on' : ''}" ${k === 'paste' && !clip.pattern ? 'disabled' : ''}>${l}</button>`).join('')}
      <button id="pUndo" ${PS.undo ? '' : 'disabled'} aria-label="Undo">↶</button></div>
    <p class="note tool-${PS.tool}">${hint}</p>
    <div class="patgrid pats tool-${PS.tool}">${Array.from({ length: 16 }, (_, i) => {
      const p = b ? b.patterns[i] : null;
      const on = viewBank === S.bank && i === S.pattern;
      const cued = np && np.bank === viewBank && np.pattern === i;
      const empty = !p || patternEmpty(p);
      return `<button data-pat="${i}" class="${on ? 'on' : ''} ${cued ? 'cued' : ''} ${empty ? 'empty' : ''}">${patName(viewBank, i)}<small>${empty ? '' : `P${p.part + 1}`}</small></button>`;
    }).join('')}</div>
    <p class="note">PART for ${patName(S.bank, S.pattern)} (track sounds, FX and scenes are stored in the part):</p>
    <div class="lenrow parts">${Array.from({ length: PARTS }, (_, i) => `<button data-part="${i}" class="${pat().part === i ? 'on' : ''}">PART ${i + 1}</button>`).join('')}</div>
    <div class="row cprow"><span>PART ${pat().part + 1}</span><button id="partCopy">COPY</button><button id="partPaste" ${clip.part ? '' : 'disabled'}>PASTE${clip.part ? ` ${clip.partName}` : ''}</button></div>
    <div class="row cprow"><span>TRACK T${S.track + 1}</span><button id="trkCopy">COPY</button><button id="trkPaste" ${clip.track ? '' : 'disabled'}>PASTE</button><button id="trkClear">CLEAR</button></div>`);
  const reopen = () => openPatterns(viewBank);
  const snapshot = (label, bankIdx, apply) => {
    ensureBank(S.project, bankIdx);
    const bk = S.project.banks[bankIdx];
    PS.undo = { label, bankIdx, patterns: JSON.stringify(bk.patterns), parts: JSON.stringify(bk.parts) };
    apply(bk);
    save(); renderAll();
  };

  body.querySelector('.banks').onclick = e => {
    const x = e.target.closest('[data-bank]');
    if (x) openPatterns(Number(x.dataset.bank));
  };
  body.querySelector('.tools').onclick = e => {
    const x = e.target.closest('[data-tool]');
    if (x) { PS.tool = x.dataset.tool; reopen(); }
  };
  $('pUndo').onclick = () => {
    const u = PS.undo;
    if (!u) return;
    const bk = S.project.banks[u.bankIdx];
    bk.patterns = JSON.parse(u.patterns); bk.parts = JSON.parse(u.parts);
    PS.undo = null;
    toast(`Undone: ${u.label}`);
    save(); renderAll(); reopen();
  };
  body.querySelector('.pats').onclick = e => {
    const x = e.target.closest('[data-pat]');
    if (!x) return;
    const i = Number(x.dataset.pat);
    const name = patName(viewBank, i);
    if (PS.tool === 'copy') {
      ensureBank(S.project, viewBank);
      S.clip = { ...clip, pattern: JSON.stringify(S.project.banks[viewBank].patterns[i]), patternName: name };
      PS.tool = 'paste';
      toast(`${name} copied — tap patterns to paste`);
      reopen(); return;
    }
    if (PS.tool === 'paste') {
      snapshot(`paste into ${name}`, viewBank, bk => { bk.patterns[i] = JSON.parse(clip.pattern); });
      toast(`${clip.patternName} → ${name}`);
      reopen(); return;
    }
    if (PS.tool === 'clear') {
      snapshot(`clear ${name}`, viewBank, bk => { bk.patterns[i] = newPattern(); });
      toast(`${name} cleared`);
      reopen(); return;
    }
    ensureBank(S.project, viewBank);
    if (engine.playing && !(viewBank === engine.bank && i === engine.patternIndex)) engine.nextPattern = { bank: viewBank, pattern: i };
    else { S.bank = viewBank; S.pattern = i; syncEngine(); }
    S.sel = null; S.page = 0;
    save(); closeSheet(); renderAll();
  };
  body.querySelector('.parts').onclick = e => {
    const x = e.target.closest('[data-part]');
    if (!x) return;
    pat().part = Number(x.dataset.part);
    save(); renderAll(); reopen();
  };
  $('partCopy').onclick = () => {
    S.clip = { ...clip, part: JSON.stringify(part()), partName: `${BANK_LETTERS[S.bank]}·P${pat().part + 1}` };
    toast(`Part ${pat().part + 1} copied`); reopen();
  };
  $('partPaste').onclick = () => {
    const k = pat().part;
    snapshot(`paste part ${k + 1}`, S.bank, bk => { bk.parts[k] = JSON.parse(clip.part); });
    toast(`${clip.partName} → part ${k + 1}`); reopen();
  };
  $('trkCopy').onclick = () => {
    S.clip = { ...clip, track: JSON.stringify(patTrack()), trackName: `${patName(S.bank, S.pattern)} T${S.track + 1}` };
    toast(`T${S.track + 1} copied`); reopen();
  };
  $('trkPaste').onclick = () => {
    const pi = S.pattern, t = S.track;
    snapshot(`paste T${t + 1}`, S.bank, bk => { bk.patterns[pi].tracks[t] = JSON.parse(clip.track); });
    toast(`${clip.trackName} → T${t + 1}`); reopen();
  };
  $('trkClear').onclick = () => {
    const pi = S.pattern, t = S.track;
    snapshot(`clear T${t + 1}`, S.bank, bk => { const tr = bk.patterns[pi].tracks[t]; tr.steps = {}; delete tr.rec; });
    toast(`T${t + 1} cleared`); reopen();
  };
}

function openPatternSettings() {
  const p = pat();
  const lens = [8, 12, 16, 24, 32, 48, 64];
  const body = openSheet(`PATTERN ${patName(S.bank, S.pattern)} SETUP`, `
    <p class="note">MODE</p>
    <div class="lenrow"><button data-mode="0" class="${p.scaleMode ? '' : 'on'}">NORMAL</button><button data-mode="1" class="${p.scaleMode ? 'on' : ''}">PER TRACK</button></div>
    <p class="note">${p.scaleMode ? 'MASTER LENGTH' : 'LENGTH'}</p>
    <div class="lenrow" id="mLen">${lens.map(n => `<button data-len="${n}" class="${p.length === n ? 'on' : ''}">${n}</button>`).join('')}<button data-len="custom">…</button></div>
    <p class="note">${p.scaleMode ? 'MASTER SCALE' : 'SCALE'}</p>
    <div class="lenrow" id="mScale">${SCALES.map((s, i) => `<button data-scale="${i}" class="${p.scale === i ? 'on' : ''}">${s.l}</button>`).join('')}</div>
    ${p.scaleMode ? `<p class="note">TRACK ${S.track + 1} LENGTH</p>
    <div class="lenrow" id="tLen">${lens.map(n => `<button data-len="${n}" class="${patTrack().len === n ? 'on' : ''}">${n}</button>`).join('')}<button data-len="custom">…</button></div>
    <p class="note">TRACK ${S.track + 1} SCALE</p>
    <div class="lenrow" id="tScale">${SCALES.map((s, i) => `<button data-scale="${i}" class="${patTrack().scale === i ? 'on' : ''}">${s.l}</button>`).join('')}</div>` : ''}
    <p class="note">SWING <b id="swVal">${50 + p.swing}%</b> (applies to every 2nd step)</p>
    <input type="range" id="swing" min="0" max="30" value="${p.swing}" style="width:100%;accent-color:var(--trig)">`);
  const askLen = cur => { const n = parseInt(prompt('Length (2–64 steps)', cur), 10); return n >= 2 && n <= 64 ? n : null; };
  const done = () => { if (S.page >= Math.ceil(trackLen() / 16)) S.page = 0; save(); renderAll(); openPatternSettings(); };
  body.querySelector('.lenrow').onclick = e => { const x = e.target.closest('[data-mode]'); if (x) { p.scaleMode = Number(x.dataset.mode); done(); } };
  $('mLen').onclick = e => {
    const x = e.target.closest('[data-len]'); if (!x) return;
    const n = x.dataset.len === 'custom' ? askLen(p.length) : Number(x.dataset.len);
    if (n) { p.length = n; if (!p.scaleMode) p.tracks.forEach(t => { t.len = n; }); done(); }
  };
  $('mScale').onclick = e => { const x = e.target.closest('[data-scale]'); if (x) { p.scale = Number(x.dataset.scale); done(); } };
  if (p.scaleMode) {
    $('tLen').onclick = e => {
      const x = e.target.closest('[data-len]'); if (!x) return;
      const n = x.dataset.len === 'custom' ? askLen(patTrack().len) : Number(x.dataset.len);
      if (n) { patTrack().len = n; done(); }
    };
    $('tScale').onclick = e => { const x = e.target.closest('[data-scale]'); if (x) { patTrack().scale = Number(x.dataset.scale); done(); } };
  }
  $('swing').oninput = e => { p.swing = Number(e.target.value); $('swVal').textContent = `${50 + p.swing}%`; save(); };
}

function openMenu() {
  openSheet('OCTATRICK', `<div class="menu">
    <button id="mProjects">▤ Projects<small>${esc(S.project.name)} is open · switch, duplicate, back up, delete</small></button>
    <button id="mFinish">✓ Finish a track<small>${S.project.fin ? 'Continue where you left off' : 'Turn a loop into a full techno track, step by step'}</small></button>
    <button id="mExport">⇪ Export to Octatrack<small>Banks, parts, patterns, scenes, p-locks, samples + slices</small></button>
    <button id="mLibrary">♪ Sample library<small>All your samples, kept across projects · prelisten, import packs</small></button>
    <button id="mSamples">◉ Project samples<small>${S.project.samples.length} / 128 slots · record, slice, loop</small></button>
    <button id="mNew">＋ New project<small>Empty: no samples, no trigs — pick sounds from the library</small></button>
    <button id="mDemo">♫ Load demo project</button>
    <button id="mHelp">? How it works</button>
  </div>
  <p class="note">Octatrick build ${BUILD}</p>`);
  $('mFinish').onclick = () => finisher.open();
  $('mExport').onclick = openExport;
  $('mSamples').onclick = () => openSamples(false);
  $('mLibrary').onclick = () => openLibrary(false);
  $('mProjects').onclick = openProjects;
  const create = async demo => {
    if (busyRecording()) { toast('Stop the recording first'); return; }
    try { await freshProject(demo); closeSheet(); renderAll(); toast(`${S.project.name} created. Your other projects are in ☰ › Projects`, 4000); } catch (e) { toast('Could not create the project: ' + e.message); }
  };
  $('mNew').onclick = () => create(false);
  $('mDemo').onclick = () => create(true);
  $('mHelp').onclick = openHelp;
}

// ---------- projects ----------
async function openProjects() {
  await flushSave();
  const list = await store.listProjects();
  const when = t => (t ? new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  const body = openSheet('PROJECTS', `
    <div class="row"><button id="pjNew">＋ New project</button><button id="pjOpen">⇧ Open backup</button></div>
    <input type="file" id="pjFile" hidden>
    <ul class="samples projects">${list.map(m => `<li data-pid="${esc(m.id)}" class="${m.id === S.project.id ? 'cur' : ''}">
      <span class="nm">${esc(m.name)}<small>${m.id === S.project.id ? 'open now · ' : ''}${Math.round(Number(m.bpm) || 0)} BPM · ${Number(m.samples) || 0} samples · ${m.fin ? { active: 'in progress · ', parked: 'parked · ', done: 'finished · ' }[m.fin] || '' : ''}${when(m.changed)}</small></span>
      <button data-pact="backup">BACKUP</button><button data-pact="copy" aria-label="Duplicate">⧉</button><button data-pact="del" aria-label="Delete">🗑</button></li>`).join('')}</ul>
    <div id="pjOut"></div>
    <p class="note">Tap a project to open it. Changes are saved automatically. BACKUP makes one file with the project and its samples; keep it in Files or iCloud, and open it again here or on another phone. Projects and samples are only on this phone until you do.</p>`);
  const fail = what => e => { console.error(e); toast(`${what}: ${e.message || e}`, 6000); };
  $('pjNew').onclick = async () => {
    if (busyRecording()) { toast('Stop the recording first'); return; }
    await freshProject(false).then(() => { closeSheet(); renderAll(); }, fail('Could not create the project'));
  };
  $('pjOpen').onclick = () => $('pjFile').click();
  $('pjFile').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    toast('Opening backup…', 60000);
    await restoreBackup(f).then(name => { renderAll(); openProjects(); toast(`${name} restored`); }, fail('Could not open the backup'));
  };
  let busy = false;
  body.querySelector('.projects').onclick = async e => {
    const li = e.target.closest('[data-pid]');
    if (!li || busy) return;
    const id = li.dataset.pid, m = list.find(x => x.id === id), act = e.target.dataset.pact;
    busy = true;
    try {
      if (!act) { if (id === S.project.id || await openProject(id)) { closeSheet(); renderAll(); } }
      else if (act === 'copy') { await duplicateProject(id); openProjects(); }
      else if (act === 'backup') await backupProject(id);
      else if (act === 'del') {
        if (!confirm(`Delete "${m.name}" from this phone? This can't be undone. Make a backup first if you may want it again.`)) return;
        if (await removeProject(id, list)) { renderAll(); openProjects(); }
      }
    } catch (err) { fail('That did not work')(err); } finally { busy = false; }
  };
}

const storedProject = async id => (id === S.project.id ? S.project : store.loadProject(id));

async function duplicateProject(id) {
  const src = await storedProject(id);
  src.sharesAudio = true; // both use the same audio: it is kept until neither needs it
  const copy = JSON.parse(JSON.stringify(src));
  copy.id = uid();
  copy.name = await freeName(src.name);
  copy.changed = Date.now();
  await store.saveProject(src);
  await store.saveProject(copy);
  toast(`${copy.name} created`);
}

async function removeProject(id, list) {
  const gone = await storedProject(id);
  if (id === S.project.id) {
    if (busyRecording()) { toast('Stop the recording first'); return false; }
    const next = list.find(m => m.id !== id);
    if (!next || !await openProject(next.id)) await freshProject(false);
  }
  await store.deleteProject(id);
  if (gone && Array.isArray(gone.samples)) await store.releaseAudio([...gone.samples, ...(gone.rec || [])].filter(Boolean).map(s => s.id));
  toast('Project deleted');
  return true;
}

async function backupProject(id) {
  toast('Making the backup…', 60000);
  const p = migrate(JSON.parse(JSON.stringify(await storedProject(id))));
  if (!p) throw new Error('the project cannot be read');
  const blob = await makeBackup(p, store.loadAudio);
  const file = new File([blob], `${otName(p.name)}_${new Date().toISOString().slice(0, 10)}.octatrick.zip`, { type: 'application/zip' });
  const out = $('pjOut');
  if (!out) return;
  const canShare = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
  out.innerHTML = `<div class="row"><a class="key big" style="text-align:center;text-decoration:none" id="pjDl" href="${URL.createObjectURL(blob)}" download="${file.name}">⬇ ${esc(p.name)} (${(blob.size / 1048576).toFixed(1)} MB)</a>${canShare ? '<button class="big" id="pjShare">Save to Files / Share…</button>' : ''}</div>`;
  if (canShare) $('pjShare').onclick = () => navigator.share({ files: [file] }).catch(() => {});
  toast('Backup ready: save it below');
  out.scrollIntoView({ block: 'nearest' });
}

async function restoreBackup(file) {
  if (busyRecording()) throw new Error('stop the recording first');
  const { project, audio } = await openBackup(file);
  const p = migrate(project);
  const okTrack = t => MACHINES[t.machine] && FX[t.fx1] && FX[t.fx2];
  if (!p || !p.banks[0] || !(p.bpm >= 30 && p.bpm <= 300) || !p.banks.every(b => !b || b.parts.every(x => x.tracks.every(okTrack)))) throw new Error('the project data is damaged');
  const ids = new Map(); // new audio ids, so nothing on this phone is touched
  try {
    for (const a of audio) { const id = uid(); ids.set(a.id, id); await store.saveAudio(id, await a.load()); }
    const inLib = new Set((await lib.list()).map(m => m.id));
    for (const s of [...p.samples, ...p.rec.filter(Boolean)]) {
      if (!ids.has(s.id)) throw new Error(`the audio of "${s.name}" is not in the backup`);
      s.id = ids.get(s.id);
      if (s.lib && !inLib.has(s.lib)) delete s.lib;
    }
    delete p.sharesAudio;
    p.id = uid();
    p.name = await freeName(String(p.name || 'BACKUP').slice(0, 24));
    p.changed = Date.now();
    await store.saveProject(p);
  } catch (e) {
    for (const id of ids.values()) await store.deleteAudio(id).catch(() => {});
    throw e;
  }
  await openProject(p.id);
  return p.name;
}

function openHelp() {
  openSheet('HOW IT WORKS', `<div class="note">
    <p><b>Structure</b> like the Octatrack: 16 <b>banks</b> (A–P), each with 16 <b>patterns</b> and 4 <b>parts</b>. A pattern holds the trigs; the part it uses holds the track sounds, FX settings and scenes.</p>
    <p><b>Tracks T1–T8</b>: tap to select, hold to mute. Machines: <b>FLEX</b> / <b>STATIC</b> (samples), <b>THRU</b> (microphone input), <b>NEIGHBOR</b> (processes the previous track).</p>
    <p><b>Pages</b>: SRC (PTCH, STRT, LEN, RATE, RTRG, RTIM), AMP (ATK, HOLD, REL, VOL, BAL), LFO (3 LFOs with destination, wave, multiplier, trig mode), FX1/FX2 (filter, EQ, DJ EQ, phaser, flanger, chorus, spatializer, comb filter, compressor, lo-fi; FX2 also has delay and plate, spring and dark reverbs), MIX (level, mute).</p>
    <p><b>Knobs</b>: drag up/down, slowly for fine steps; double-tap = default. <b>Tap the value</b> under a knob to type it or step it with − / +. PTCH goes from −12 to +12 semitones: dragging moves in whole semitones, the value pad in steps of 0.2.</p>
    <p><b>Steps</b>: tap = trig. <b>Hold a step</b> to edit it: knobs now set <b>parameter locks</b> (green), plus trig type (TRIG / LOCK TRIG), <b>condition</b>, <b>µTIME</b> (micro timing), trig <b>count</b> and <b>SLIDE</b>.</p>
    <p><b>Scenes</b>: pick scene A and B, then move the <b>crossfader</b>. Tap <b>SCN</b> to edit scene A (again for B): knobs then lock values into the scene (purple); MIX › LEVEL sets the scene volume (XLV).</p>
    <p><b>Setup pages</b>: tap the active page (SRC, AMP, LFO, FX1, FX2) again — like double-pressing it on the Octatrack — for its SETUP: LOOP, SLIC, LEN, RATE, TSTR, TSNS; AMP envelope; LFO destinations; effect setups.</p>
    <p><b>Playing and recording</b>: TRACKS, NOTES and SLICES turn the steps into pads. Tap <b>●</b> and ▶, then play: hits become trigs (NOTES and SLICES with a pitch or slice lock). Turning a knob while recording writes parameter locks to the steps that pass. QUANTIZE off keeps your timing as µTIME, CLICK is a metronome, ↶ TAKE removes everything since you tapped ●.</p>
    <p><b>Tuner</b> (top display): the note the selected track is playing, before effects. The needle shows how far it is off: left is flat, right is sharp, green is in tune. <b>~</b> before a note means it is the strongest note in a chord or a busy sound. A dimmed note is the last one heard, <b>···</b> is sound without a note, and <b>—</b> means no sound from this track. It also follows prelisten, and the input of a THRU track.</p>
    <p><b>Projects</b> (☰ › Projects): keep several, duplicate them, and make backup files you can open again.</p>
    <p><b>Audio editor</b> (✂ on SRC, or ✂ in Project samples): TRIM start/end/loop point, SLICE (grid, add, delete, auto, drag markers), ATTRIBUTES (loop mode, timestretch, trig quant, gain, original tempo).</p>
    <p><b>REC</b> page: record the mic, a track or MAIN (resampling) into the track's buffer R1–R8. USE plays it, SAVE keeps it (project + library). Recorder trigs: select a step, tap ● REC in the step bar. Tap REC again for REC SETUP.</p>
    <p><b>Sample library</b> (☰ › Sample library, or the sample button on SRC): import files, folders or ZIP packs once; tap a sample to prelisten, <b>USE</b> to put it on the track.</p>
    <p><b>FILL</b>: hold while playing. Pattern settings (length, per-track mode, scale, swing): tap the length button.</p>
    <p><b>Finish a track</b> (☰): pick a techno style and turn the open pattern into a full arrangement, or start a new project with one. Pattern 16 of its bank is the main loop, patterns 1–8 are the sections. 14 short timed steps lead to the export; the button next to FILL shows the step or the time left.</p>
    <p><b>Export</b> writes a complete Octatrack project to a ZIP. Octatrick's sound engine is an approximation of the Octatrack, so effects sound similar, not identical.</p>
  </div>`);
}

function openSamples(assign) {
  const t = trk();
  const st = S.sel !== null ? patTrack().steps[S.sel] : null;
  const lockMode = assign && S.sel !== null;
  const cur = lockMode ? (st && st.locks.slot !== undefined ? st.locks.slot : -1) : t.sample;
  const body = openSheet(lockMode ? `SAMPLE LOCK · STEP ${S.sel + 1}` : assign ? `SAMPLE FOR T${S.track + 1}` : 'SAMPLES', `
    <div class="tabs sheettabs"><button id="toLib">♪ LIBRARY</button><button class="on">◉ PROJECT ${S.project.samples.length}/128</button></div>
    <div class="row"><button id="sAdd">＋ Import audio</button><button id="sRec">● Record</button></div>
    <input type="file" id="sFile" accept="audio/*,.wav,.aif,.aiff,.mp3,.m4a,.flac,.ogg" multiple hidden>
    ${lockMode ? '<div class="row"><button id="sNoLock">No sample lock (use track sample)</button></div>' : ''}
    ${assign && S.project.rec.some(Boolean) ? `<ul class="samples recbufs">${S.project.rec.map((r, n) => (r ? `
      <li class="${REC_BASE + n === cur ? 'cur' : ''}" data-r="${n}"><span class="slot">R${n + 1}</span>
        <span class="nm">Recorder buffer ${n + 1}<small>${(r.frames / 44100).toFixed(2)} s · temporary until saved</small></span>
        <button data-ract="play" aria-label="Preview">▶</button><button data-ract="use">USE</button></li>` : '')).join('')}</ul>` : ''}
    <ul class="samples">${S.project.samples.map((s, i) => `
      <li class="${i === cur ? 'cur' : ''}" data-i="${i}">
        <span class="slot">${i + 1}</span>
        <span class="nm">${esc(s.name)}<small>${((s.trim[1] - s.trim[0]) / 44100).toFixed(2)} s · ${s.channels === 2 ? 'stereo' : 'mono'}${s.slices.length ? ` · ${s.slices.length} slices` : ''}${s.loopMode ? ` · loop ${s.loopMode === 2 ? 'pipo' : ''}` : ''}${s.tstr ? ' · tstr' : ''}</small></span>
        <button data-act="play" aria-label="Preview">▶</button>
        <button data-act="edit" aria-label="Audio editor">✂</button>
        ${assign ? '<button data-act="use">USE</button>' : `${s.lib ? '' : '<button data-act="star" aria-label="Save to library">★</button>'}<button data-act="ren" aria-label="Rename">✎</button><button data-act="del" aria-label="Delete">🗑</button>`}
      </li>`).join('')}</ul>
    <p class="note">Samples are converted to 44.1 kHz. ✂ opens the audio editor: trim, loop point, slices, loop mode, timestretch, gain and tempo — all exported to the Octatrack.</p>`);

  $('toLib').onclick = () => openLibrary(assign);
  $('sAdd').onclick = () => $('sFile').click();
  $('sFile').onchange = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    let last = -1;
    for (const f of files) {
      try {
        toast(`Loading ${f.name}…`, 10000);
        const ch = await decodeTo44k(engine.ensure(), await f.arrayBuffer());
        last = await addSample(f.name.replace(/\.[^.]+$/, ''), ch);
      } catch (err) { toast(`Could not read ${f.name}: ${err.message}`); }
    }
    if (last >= 0 && assign) assignSample(last, lockMode);
    toast(files.length > 1 ? `${files.length} samples added` : 'Sample added');
    openSamples(assign);
  };

  let rec = null;
  $('sRec').onclick = async () => {
    try {
      if (!rec) {
        rec = await startRecording();
        $('sRec').textContent = '■ Stop';
        $('sRec').classList.add('rec');
      } else {
        const blob = await rec.stop();
        rec = null;
        const ch = trimSilence(await decodeTo44k(engine.ensure(), await blob.arrayBuffer()));
        const n = S.project.samples.filter(s => s.name.startsWith('rec')).length + 1;
        const i = await addSample(`rec${n}`, ch);
        if (assign) assignSample(i, lockMode);
        openSamples(assign);
      }
    } catch (err) { toast('Recording failed: ' + err.message); }
  };

  if (lockMode) $('sNoLock').onclick = () => {
    const s = patTrack().steps[S.sel];
    if (s) delete s.locks.slot;
    save(); closeSheet(); renderAll();
  };

  const rb = body.querySelector('.recbufs');
  if (rb) rb.addEventListener('click', e => {
    const li = e.target.closest('li'), act = e.target.dataset.ract;
    if (!li || !act) return;
    const i = REC_BASE + Number(li.dataset.r);
    if (act === 'play') engine.previewSample(i);
    if (act === 'use') { assignSample(i, lockMode); closeSheet(); renderAll(); }
  });
  body.querySelector('.samples:not(.recbufs)').addEventListener('click', e => {
    const li = e.target.closest('li');
    const act = e.target.dataset.act;
    if (!li || !act || act === 'slices') return;
    const i = Number(li.dataset.i);
    const s = S.project.samples[i];
    if (act === 'play') engine.previewSample(i);
    if (act === 'edit') { editSample(i, () => openSamples(assign)); return; }
    if (act === 'star') {
      channelsFor(s.id).then(ch => lib.addDecoded(s.name, ch, encodeWav(ch).buffer))
        .then(m => { s.lib = m.id; save(); toast(`"${s.name}" saved to the library (${m.folder})`); openSamples(assign); })
        .catch(err => toast('Could not save: ' + err.message));
    }
    if (act === 'use') { assignSample(i, lockMode); closeSheet(); renderAll(); }
    if (act === 'ren') {
      const v = prompt('Sample name', s.name);
      if (v && v.trim()) { s.name = v.trim().slice(0, 40); save(); openSamples(assign); renderTracks(); }
    }
    if (act === 'del') {
      if (!confirm(`Delete "${s.name}"? Tracks and locks using it will be cleared.`)) return;
      deleteSample(i).then(() => { openSamples(assign); renderAll(); });
    }
  });
}

// ---------- sample library ----------
const LIB = { dir: '', q: '', sel: null, auto: true, loop: false, previewer: null, moving: false };
const LIB_MAX_ROWS = 250;

function previewer() {
  if (!LIB.previewer) LIB.previewer = new lib.Previewer(engine.ensure(), engine.preBus);
  return LIB.previewer;
}

const waveSvg = (peaks, cls = 'wave') => {
  const n = peaks.length, h = 24;
  let d = '';
  peaks.forEach((v, i) => { const y = Math.max(0.5, v * h / 2); d += `M${i * 2 + 1} ${h / 2 - y}V${h / 2 + y}`; });
  return `<svg class="${cls}" viewBox="0 0 ${n * 2} ${h}" preserveAspectRatio="none"><path d="${d}"/></svg>`;
};
const fmtDur = s => (s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${s.toFixed(s < 10 ? 2 : 1)} s`);
const fmtMB = b => (b / 1048576 >= 1024 ? `${(b / 1073741824).toFixed(1)} GB` : `${(b / 1048576).toFixed(0)} MB`);

async function openLibrary(assign) {
  const lockMode = assign && S.sel !== null;
  const title = lockMode ? `SAMPLE LOCK · STEP ${S.sel + 1}` : assign ? `SAMPLE FOR T${S.track + 1}` : 'SAMPLE LIBRARY';
  let items = await lib.list();
  const dirSupported = 'webkitdirectory' in document.createElement('input');
  const body = openSheet(title, `
    <div class="tabs sheettabs"><button class="on">♪ LIBRARY</button><button id="toProj">◉ PROJECT ${S.project.samples.length}/128</button></div>
    <div class="row libimport">
      <button id="libAdd">＋ Files / ZIP</button>
      ${dirSupported ? '<button id="libDir">＋ Import folder</button>' : ''}
      <button id="libNew">📁＋ New folder</button>
    </div>
    <div class="crumbs" id="libCrumbs"></div>
    <input type="search" id="libQ" class="libq" placeholder="Search…" value="${esc(LIB.q)}" autocomplete="off">
    <div class="libprev" id="libPrev"></div>
    <ul class="samples lib" id="libList"></ul>
    <input type="file" id="libFile" accept="audio/*,.wav,.aif,.aiff,.mp3,.m4a,.flac,.ogg,.zip,application/zip" multiple hidden>
    ${dirSupported ? '<input type="file" id="libDirIn" webkitdirectory multiple hidden>' : ''}
    <p class="note" id="libNote">Tap a folder to open it, a sample to hear it. Imports go into the folder you are in;
    imported folders and ZIP packs keep their own folder structure. The library stays on this phone for every project. <span id="libUsage"></span></p>`);

  const inProject = id => S.project.samples.findIndex(s => s.lib === id);
  let folders = await lib.allFolders(items);
  const refresh = async () => { items = await lib.list(); folders = await lib.allFolders(items); };
  const countIn = p => items.filter(m => lib.isUnder(lib.fullPath(m), p)).length;
  const nSamples = n => `${n} sample${n === 1 ? '' : 's'}`;
  const rel = p => (LIB.dir ? p.slice(LIB.dir.length + 1) : p);
  // search: everything below the current folder; otherwise just this folder's samples
  const visible = () => {
    const q = LIB.q.trim().toLowerCase();
    if (q) return items.filter(m => lib.isUnder(lib.fullPath(m), LIB.dir) && `${m.name} ${lib.fullPath(m)}`.toLowerCase().includes(q));
    return items.filter(m => lib.fullPath(m) === LIB.dir);
  };

  function renderCrumbs() {
    if (LIB.dir && !folders.includes(LIB.dir)) LIB.dir = '';
    const parts = LIB.dir ? LIB.dir.split('/') : [];
    const editable = LIB.dir && parts[0] !== 'Factory';
    $('libCrumbs').innerHTML = `
      ${LIB.dir ? '<button data-dir-up aria-label="Up one folder">‹</button>' : ''}
      <span class="path"><button data-dir="">⌂ Library</button>${parts.map((p, i) => `<i>›</i><button data-dir="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`).join('')}</span>
      ${editable ? '<button id="dirRen" aria-label="Rename folder">✎</button><button id="dirDel" aria-label="Delete folder">🗑</button>' : ''}`;
    $('libQ').placeholder = `Search ${LIB.dir ? `in ${LIB.dir.split('/').pop()}` : 'all'} (${nSamples(countIn(LIB.dir))})…`;
  }

  function renderList() {
    const q = LIB.q.trim();
    const sub = q ? [] : lib.childFolders(folders, LIB.dir);
    const v = visible();
    const rows = v.slice(0, LIB_MAX_ROWS);
    const folderRows = sub.map(f => `<li class="dir" data-dir="${esc(f)}"><span class="ico">📁</span>
        <span class="nm">${esc(f.split('/').pop())}<small>${nSamples(countIn(f))}${lib.childFolders(folders, f).length ? ` · ${lib.childFolders(folders, f).length} folder${lib.childFolders(folders, f).length === 1 ? '' : 's'}` : ''}</small></span><span class="chev">›</span></li>`).join('');
    const sampleRows = rows.map(m => {
      const slot = inProject(m.id);
      const where = q && lib.fullPath(m) !== LIB.dir ? `${esc(rel(lib.fullPath(m)))} · ` : '';
      return `<li data-id="${esc(m.id)}" class="${m.id === LIB.sel ? 'cur' : ''}">
        ${waveSvg(m.peaks || [])}
        <span class="nm">${esc(m.name)}<small>${where}${fmtDur(m.dur || 0)}${m.ch === 2 ? ' · st' : ''}${slot >= 0 ? ` · <b class="inproj">slot ${slot + 1}</b>` : ''}</small></span>
        <button data-act="use" class="${assign ? 'key accent' : ''}">${assign ? 'USE' : slot >= 0 ? '✓' : '＋'}</button>
      </li>`;
    }).join('');
    $('libList').innerHTML = folderRows + sampleRows
      || `<li class="empty">${q ? 'No samples match.' : items.length || folders.length ? 'This folder is empty — import here with ＋ Files / ZIP.' : 'No samples yet.'}</li>`;
    if (v.length > rows.length) $('libList').insertAdjacentHTML('beforeend', `<li class="empty">Showing ${rows.length} of ${v.length} — search to narrow down.</li>`);
  }
  const goDir = d => { LIB.dir = d; LIB.q = ''; $('libQ').value = ''; renderCrumbs(); renderList(); };

  function renderPreview() {
    const m = items.find(x => x.id === LIB.sel);
    const pv = previewer();
    const playing = m && pv.id === m.id;
    $('libPrev').innerHTML = `
      <div class="pvwave">${m ? waveSvg(m.peaks || [], 'wave big') : '<span class="note">Tap a sample below to prelisten</span>'}<i id="pvHead"></i></div>
      <div class="pvbar">
        <button id="pvPlay" class="key ${playing ? 'on' : ''}" ${m ? '' : 'disabled'}>${playing ? '■' : '▶'}</button>
        <button id="pvLoop" class="key ${LIB.loop ? 'on' : ''}" aria-label="Loop preview">⟲</button>
        <button id="pvAuto" class="key ${LIB.auto ? 'on' : ''}">AUTO</button>
        <span class="pvname">${m ? esc(m.name) : ''}</span>
        ${m && !m.factory ? '<button id="pvRen" aria-label="Rename">✎</button><button id="pvMove" aria-label="Move to folder">⇄</button><button id="pvDel" aria-label="Delete from library">🗑</button>' : ''}
      </div>
      ${LIB.moving && m && !m.factory ? `<div class="pvmove"><span>Move to</span><select id="pvMoveSel">${folders.filter(f => !f.startsWith('Factory')).map(f => `<option value="${esc(f)}" ${f === lib.fullPath(m) ? 'selected' : ''}>${esc(f)}</option>`).join('')}<option value="__new">New folder…</option></select><button id="pvMoveOk" class="key accent">MOVE</button></div>` : ''}`;
  }

  async function play(m) {
    try {
      const buf = await lib.previewBuffer(engine.ensure(), m);
      if (LIB.sel === m.id) { previewer().play(m.id, buf, LIB.loop); renderPreview(); }
    } catch (err) { toast('Cannot play: ' + err.message); }
  }

  async function use(m) {
    try {
      let i = inProject(m.id);
      if (i < 0) {
        toast(`Adding ${m.name}…`, 10000);
        const { channels, slices } = await lib.channels44k(engine.ensure(), m);
        i = await addSample(m.name, channels, slices);
        S.project.samples[i].lib = m.id;
        save();
      }
      if (assign) {
        assignSample(i, lockMode);
        toast(`${lockMode ? `Step ${S.sel + 1} locked to` : `T${S.track + 1} ←`} ${m.name} (slot ${i + 1})`);
        closeSheet(); renderAll();
      } else {
        toast(`${m.name} is in project slot ${i + 1}`);
        renderList();
      }
    } catch (err) { toast(err.message); }
  }

  // playhead animation while the sheet is open
  let raf = 0;
  const tick = () => {
    const h = $('pvHead');
    if (!h) return;
    const pv = previewer();
    const pos = pv.position();
    h.style.display = pos < 0 ? 'none' : 'block';
    if (pos >= 0) h.style.left = `${pos * 100}%`;
    if (pos < 0 && $('pvPlay') && $('pvPlay').classList.contains('on')) renderPreview();
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  onSheetClose = () => { cancelAnimationFrame(raf); if (LIB.previewer) LIB.previewer.stop(); };

  renderCrumbs(); renderList(); renderPreview();
  lib.usage().then(u => { if (u && $('libUsage')) $('libUsage').textContent = `Storage: ${fmtMB(u.used)} used of ${fmtMB(u.quota)}.`; });

  $('toProj').onclick = () => openSamples(assign);
  $('libQ').addEventListener('input', e => { LIB.q = e.target.value; renderList(); });
  $('libCrumbs').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.dirUp !== undefined) { goDir(LIB.dir.includes('/') ? LIB.dir.slice(0, LIB.dir.lastIndexOf('/')) : ''); return; }
    if (b.dataset.dir !== undefined) { goDir(b.dataset.dir); return; }
    if (b.id === 'dirRen') {
      const v = prompt('Folder name (use / to move it into another folder)', LIB.dir);
      if (!v || !v.trim()) return;
      try { await lib.renameFolder(LIB.dir, v); await refresh(); goDir(lib.cleanPath(v)); } catch (err) { toast(err.message); }
    }
    if (b.id === 'dirDel') {
      const n = countIn(LIB.dir);
      if (!confirm(`Delete folder "${LIB.dir}"${n ? ` and its ${n} samples` : ''} from the library? Projects that use them keep their copies.`)) return;
      previewer().stop();
      await lib.deleteFolder(LIB.dir);
      await refresh();
      goDir(LIB.dir.includes('/') ? LIB.dir.slice(0, LIB.dir.lastIndexOf('/')) : '');
    }
  });
  $('libNew').onclick = async () => {
    const v = prompt(`New folder${LIB.dir ? ` in ${LIB.dir}` : ''}`, '');
    if (!v || !v.trim()) return;
    const path = lib.cleanPath(LIB.dir ? `${LIB.dir}/${v}` : v);
    if (!path || path.startsWith('Factory')) { toast('Choose another name'); return; }
    await lib.createFolder(path);
    await refresh();
    goDir(path);
  };
  $('libList').addEventListener('click', e => {
    const d = e.target.closest('li[data-dir]');
    if (d) { goDir(d.dataset.dir); return; }
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const m = items.find(x => x.id === li.dataset.id);
    if (e.target.closest('[data-act="use"]')) { use(m); return; }
    const same = LIB.sel === m.id;
    LIB.sel = m.id;
    body.querySelectorAll('#libList li.cur').forEach(x => x.classList.remove('cur'));
    li.classList.add('cur');
    if (same && previewer().id === m.id) { previewer().stop(); renderPreview(); return; }
    if (LIB.auto || same) play(m); else { previewer().stop(); renderPreview(); }
  });
  $('libPrev').addEventListener('click', async e => {
    const id = e.target.id;
    const m = items.find(x => x.id === LIB.sel);
    if (id === 'pvPlay' && m) { if (previewer().id === m.id) { previewer().stop(); renderPreview(); } else play(m); }
    if (id === 'pvLoop') { LIB.loop = !LIB.loop; previewer().setLoop(LIB.loop); renderPreview(); }
    if (id === 'pvAuto') { LIB.auto = !LIB.auto; renderPreview(); }
    if (!m || m.factory) return;
    if (id === 'pvRen') {
      const v = prompt('Sample name', m.name);
      if (v && v.trim()) { await lib.rename(m, v.trim().slice(0, 60)); renderList(); renderPreview(); }
    }
    if (id === 'pvMove') { LIB.moving = !LIB.moving; renderPreview(); }
    if (id === 'pvMoveOk') {
      let to = $('pvMoveSel').value;
      if (to === '__new') {
        const v = prompt('New folder (use / for subfolders)', LIB.dir);
        if (!v || !v.trim()) return;
        to = lib.cleanPath(v);
      }
      if (!to || to.startsWith('Factory')) { toast('Choose another folder'); return; }
      await lib.moveTo(m, to);
      await refresh();
      LIB.moving = false;
      toast(`${m.name} → ${to}`);
      renderCrumbs(); renderList(); renderPreview();
    }
    if (id === 'pvDel') {
      if (!confirm(`Delete "${m.name}" from the library? (Projects that already use it keep their copy.)`)) return;
      previewer().stop();
      await lib.remove(m);
      await refresh();
      LIB.sel = null;
      renderCrumbs(); renderList(); renderPreview();
    }
  });

  const runImport = async (files, fallback) => {
    if (!files.length) return;
    try {
      const res = await lib.importFiles(engine.ensure(), files, fallback, (d, n, name) => {
        if (d < n) toast(`Importing ${d + 1}/${n} · ${name.replace(/^.*\//, '')}`, 60000);
      });
      await refresh();
      if (!$('libList')) return;
      renderCrumbs(); renderList();
      const parts = [`${res.added} added`];
      if (res.skipped) parts.push(`${res.skipped} already in library`);
      if (res.failed.length) parts.push(`${res.failed.length} could not be read`);
      toast((res.full ? 'Phone storage is full. ' : '') + parts.join(' · '), 5000);
      lib.usage().then(u => { if (u && $('libUsage')) $('libUsage').textContent = `Storage: ${fmtMB(u.used)} used of ${fmtMB(u.quota)}.`; });
    } catch (err) { toast('Import failed: ' + err.message); }
  };
  $('libAdd').onclick = () => $('libFile').click();
  const takeFiles = e => { const f = [...e.target.files]; e.target.value = ''; return f; }; // allow picking the same file again
  $('libFile').onchange = e => runImport(takeFiles(e), LIB.dir.startsWith('Factory') ? '' : LIB.dir);
  if (dirSupported) {
    $('libDir').onclick = () => $('libDirIn').click();
    $('libDirIn').onchange = e => runImport(takeFiles(e), LIB.dir.startsWith('Factory') ? '' : LIB.dir);
  }
}

// ---------- track recorders (REC page) ----------
const RLEN_OPTS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 63, 64];
const QOPTS = QUANT_MODES.map(([v, l]) => [v, v === 255 ? 'OFF' : v === 0 ? 'PLEN' : l]);
const optIdx = (list, v) => Math.max(0, list.findIndex(x => (Array.isArray(x) ? x[0] : x) === v));
const REC_SETUP = [
  { k: 'src', l: 'SOURCE', opts: REC_SOURCES.map(x => x[1]), get: r => optIdx(REC_SOURCES, r.src), set: (r, v) => { r.src = REC_SOURCES[v][0]; },
    help: 'What the recorder hears: the mic, a track\'s output (resampling) or the main mix' },
  { k: 'rlen', l: 'RLEN', opts: RLEN_OPTS.map(n => (n === 64 ? 'MAX' : `${n} st`)), get: r => optIdx(RLEN_OPTS, r.rlen), set: (r, v) => { r.rlen = RLEN_OPTS[v]; },
    help: 'Recording length in steps. MAX: until you stop it (up to 60 s); a recorder trig then records one pattern length' },
  { k: 'trig', l: 'TRIG', opts: REC_TRIG, help: 'HOLD records while you hold ● REC' },
  { k: 'loop', l: 'LOOP', opts: ['OFF', 'ON'], help: 'Recordings play looped' },
  { k: 'qrec', l: 'QREC', opts: QOPTS.map(x => x[1]), get: r => optIdx(QOPTS, r.qrec), set: (r, v) => { r.qrec = QOPTS[v][0]; },
    help: 'While playing, manual recordings start on this step grid' },
  { k: 'qpl', l: 'QPL', opts: QOPTS.map(x => x[1]), get: r => optIdx(QOPTS, r.qpl), set: (r, v) => { r.qpl = QOPTS[v][0]; },
    help: 'Quantized manual playback (Octatrack only)' },
  { k: 'fin', l: 'FIN', range: 16, help: 'Fade-in in steps' },
  { k: 'fout', l: 'FOUT', range: 16, help: 'Fade-out in steps' },
];
const slotLabel = i => (i >= REC_BASE ? `R${i - REC_BASE + 1}` : String(i + 1));
const recHold = { up: false };

function recPageHtml() {
  const n = S.track, t = trk(), r = S.project.rec[n], set = t.rec;
  const state = engine.recState(n);
  const st = S.sel !== null;
  const srcLabel = REC_SOURCES[optIdx(REC_SOURCES, set.src)][1];
  const status = state === 'rec' ? '● recording…' : r ? `${(r.frames / 44100).toFixed(2)} s · ${r.channels === 2 ? 'stereo' : 'mono'}` : 'empty';
  return `<div class="recbox">
      <div class="recwave"><canvas id="recCv"></canvas><span class="recst"><b>R${n + 1}</b> ${status}</span></div>
      <div class="r">
        <button id="recBtn" class="key recbtn ${state === 'rec' ? 'on' : ''}">${state === 'rec' ? '■ STOP' : set.trig === 2 ? '● HOLD' : '● REC'}</button>
        <button id="recPlay" ${r ? '' : 'disabled'}>▶</button>
        <button id="recUse">${st ? `LOCK R${n + 1}` : `USE R${n + 1}`}</button>
        <button id="recSave" ${r ? '' : 'disabled'}>SAVE</button>
      </div>
      <div class="r">${sel('recSrc', REC_SOURCES.map(([v, l], i) => [i, `SRC ${l}`]), optIdx(REC_SOURCES, set.src))}
        ${sel('recLen', RLEN_OPTS.map((v, i) => [i, `RLEN ${v === 64 ? 'MAX' : v}`]), optIdx(RLEN_OPTS, set.rlen))}</div>
      <p class="setupline">TRIG ${REC_TRIG[set.trig]} · QREC ${QOPTS[optIdx(QOPTS, set.qrec)][1]} · LOOP ${set.loop ? 'ON' : 'OFF'} · FIN ${set.fin} · FOUT ${set.fout} <small>— tap REC again for setup</small></p>
      <p class="note">Records ${esc(srcLabel)} into buffer R${n + 1}. Use a track or MAIN as source to resample. Sequenced recording: select a step and tap ● in the step bar. SAVE copies the buffer into the project pool and Library › Recordings.</p>
    </div>`;
}

function drawRecWave() {
  const cv = $('recCv');
  if (!cv) return;
  const r = S.project.rec[S.track];
  const w = cv.clientWidth || 300, h = cv.clientHeight || 56, dpr = window.devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  if (!r) return;
  const ch = audioCache.get(r.id);
  if (!ch) { channelsFor(r.id).then(c => { if (c) drawRecWave(); }); return; }
  g.fillStyle = '#e0533d';
  const d = ch[0], step = Math.max(1, Math.floor(d.length / w));
  for (let x = 0; x < w; x++) {
    let m = 0;
    for (let i = x * step, e = Math.min(d.length, i + step); i < e; i += 8) for (const c of ch) m = Math.max(m, Math.abs(c[i]));
    const y = Math.max(0.5, Math.min(1, m) * h / 2);
    g.fillRect(x, h / 2 - y, 1, y * 2);
  }
}

async function recStart(n, at = null, lenSteps = null) {
  try { await engine.recStart(n, at, lenSteps); } catch (err) { toast('Cannot record: ' + err.message); }
}

async function storeRecording(n, ch) {
  if (!ch[0].length) { toast('Nothing recorded'); return; }
  const old = S.project.rec[n];
  const id = `rec${n + 1}-${uid()}`;
  await store.saveAudio(id, ch);
  audioCache.set(id, ch);
  engine.setBuffer(id, ch);
  if (old) { audioCache.delete(old.id); engine.dropBuffer(old.id); }
  const set = engine.track(n).rec;
  S.project.rec[n] = normalizeSample({ id, name: `R${n + 1}`, frames: ch[0].length, channels: ch.length, slices: [], loopMode: set.loop ? 1 : 0 });
  save();
  if (old) dropAudio(old.id).catch(() => {});
  renderTracks();
  if (S.tab === 'REC' && !S.setup) renderPageExtra();
  toast(`R${n + 1}: ${(ch[0].length / 44100).toFixed(2)} s recorded`);
}

async function saveRecording(n) {
  const r = S.project.rec[n];
  if (!r) { toast('Record something first'); return; }
  const ch = await channelsFor(r.id);
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const name = `${S.project.name.slice(0, 14)} R${n + 1} ${stamp}`;
  const i = await addSample(name, ch);
  S.project.samples[i].loopMode = r.loopMode;
  try {
    const m = await lib.addDecoded(name, ch, encodeWav(ch).buffer, 'Recordings');
    S.project.samples[i].lib = m.id;
  } catch (err) { toast('Saved to the project, but not the library: ' + err.message); }
  save();
  toast(`Saved as slot ${i + 1} and in Library › Recordings`);
}

function bindRec() {
  const box = $('pageExtra');
  box.addEventListener('pointerdown', e => {
    if (!e.target.closest('#recBtn')) return;
    const n = S.track;
    if (trk().rec.trig !== 2) return; // HOLD only
    recHold.up = false;
    const stop = () => { recHold.up = true; engine.recStop(n); document.removeEventListener('pointerup', stop); document.removeEventListener('pointercancel', stop); };
    document.addEventListener('pointerup', stop);
    document.addEventListener('pointercancel', stop);
    recStart(n).then(() => { if (recHold.up) engine.recStop(n); });
  });
  box.addEventListener('click', e => {
    const n = S.track;
    if (e.target.closest('#recBtn')) {
      if (trk().rec.trig === 2) return;
      if (engine.recState(n) === 'rec') engine.recStop(n); else recStart(n);
    }
    if (e.target.closest('#recPlay')) engine.previewSample(REC_BASE + n);
    if (e.target.closest('#recUse')) {
      assignSample(REC_BASE + n, S.sel !== null);
      toast(S.sel !== null ? `Step ${S.sel + 1} plays R${n + 1}` : `T${n + 1} now plays recorder buffer R${n + 1}`);
      renderAll();
    }
    if (e.target.closest('#recSave')) saveRecording(n).catch(err => toast('Could not save: ' + err.message));
  });
  box.addEventListener('change', e => {
    const set = trk().rec;
    if (e.target.id === 'recSrc') set.src = REC_SOURCES[Number(e.target.value)][0];
    else if (e.target.id === 'recLen') set.rlen = RLEN_OPTS[Number(e.target.value)];
    else return;
    if (set.src === 'in') engine.enableInput().catch(err => toast('Microphone not available: ' + err.message));
    save(); renderPageExtra();
  });
}

// Audio editor for project sample i; back() reopens where we came from
function editSample(i, back) {
  if (i >= REC_BASE) { toast('Recorder buffers are temporary — SAVE the recording on the REC page, then edit it'); return; }
  if (i < 0 || !S.project.samples[i]) { toast('No sample on this track'); return; }
  openEditor(i, S.project, {
    openSheet, engine, channelsFor, save, toast,
    trackName: `T${S.track + 1} in ${patName(S.bank, S.pattern)}`,
    onSliceLocks: (idx, mode) => placeSliceLocks(idx, mode),
    setOnClose: f => { onSheetClose = f; },
    onSlicesChanged: (idx, before, after) => {
      forEachTrack(t => {
        if (t.sample !== idx) return;
        if (!before && after) t.sliceMode = true;
        if (!after) t.sliceMode = false;
        if (t.mp.flex) { t.mp.flex[1] = 0; t.mp.static[1] = 0; }
      });
    },
    onDone: () => { renderAll(); if (back) setTimeout(back, 0); },
  });
}

// LINEAR / RANDOM LOCKS (Octatrack audio editor slice menu): a trig with a STRT (slice) lock for
// every slice on the current track; puts the sample on the track and turns slice mode on.
function placeSliceLocks(idx, mode) {
  const smp = sampleAt(S.project, idx);
  if (!smp || !smp.slices.length) { toast('No slices yet'); return; }
  const steps = patTrack().steps;
  const has = Object.keys(steps).length;
  if (has && !confirm(`Replace the ${has} trig${has === 1 ? '' : 's'} on T${S.track + 1} in ${patName(S.bank, S.pattern)}?`)) return;
  const t = trk();
  if (t.sample !== idx) assignSample(idx, false);
  t.sliceMode = true;
  const len = trackLen();
  const { steps: at, mode: how } = sliceSteps(smp, len);
  const order = at.map((_, i) => i);
  if (mode === 'random') {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  }
  patTrack().steps = {};
  at.forEach((st, k) => {
    const step = newStep();
    step.locks[1] = order[k]; // STRT = slice number in slice mode
    patTrack().steps[st] = step;
  });
  save(); renderAll();
  const dropped = smp.slices.length - at.length;
  toast(`${at.length} ${mode} slice locks on T${S.track + 1}${how === 'even' ? ' (spread evenly — slices did not fit the grid)' : ' (on the grid)'}${dropped > 0 ? ` · ${dropped} slices beyond ${len} steps` : ''}`, 4000);
}

function forEachTrack(fn) {
  for (const b of S.project.banks) if (b) for (const p of b.parts) p.tracks.forEach(fn);
}

function assignSample(i, lockMode) {
  if (lockMode) {
    const steps = patTrack().steps;
    if (!steps[S.sel]) steps[S.sel] = newStep();
    steps[S.sel].locks.slot = i;
  } else {
    const t = trk();
    t.sample = i;
    if (t.machine !== 'flex' && t.machine !== 'static') t.machine = 'flex';
    t.sliceMode = ((sampleAt(S.project, i) || {}).slices || []).length > 0;
    setParam(t, 1, 0);
  }
  save();
}

async function deleteSample(i) {
  const s = S.project.samples[i];
  resetClips(); // they hold the old slot numbers
  S.project.samples.splice(i, 1);
  const fix = v => (v >= REC_BASE ? v : v === i ? -1 : v > i ? v - 1 : v);
  forEachTrack(t => { t.sample = fix(t.sample); });
  for (const b of S.project.banks) if (b) for (const p of b.patterns) for (const tr of p.tracks) for (const st of Object.values(tr.steps)) {
    if (st.locks && st.locks.slot !== undefined) {
      const n = fix(st.locks.slot);
      if (n < 0) delete st.locks.slot; else st.locks.slot = n;
    }
  }
  save();
  audioCache.delete(s.id);
  engine.dropBuffer(s.id);
  await dropAudio(s.id);
}

function openExport() {
  const name = otName(S.project.name);
  const canShare = !!(navigator.canShare && navigator.share);
  const used = S.project.banks.map((b, i) => (b ? BANK_LETTERS[i] : null)).filter(Boolean).join(', ');
  openSheet('EXPORT TO OCTATRACK', `
    <p class="note">Creates <b>${name}.zip</b> with a complete Octatrack project:</p>
    <p class="note">• <b>${name}/</b> — project.work, markers.work, bank01–16, arr01–08 (banks with content: <b>${used}</b>)<br>
    • <b>AUDIO/${name}/</b> — ${S.project.samples.length} WAV files (44.1 kHz / 16‑bit) with .ot files</p>
    <button class="big key accent" id="xGo">Build ${name}.zip</button>
    <div id="xOut"></div>
    <p class="note"><b>On the Octatrack:</b> unzip, then copy both folders into your Set folder on the CF card (merge AUDIO, don't replace it). Then PROJECT › LOAD PROJECT › ${name}. Samples are in Flex and Static slots 1–${Math.max(1, S.project.samples.length)}.</p>`);
  $('xGo').onclick = async () => {
    $('xGo').disabled = true;
    $('xGo').textContent = 'Building…';
    try {
      const { blob } = await buildExport(S.project, channelsFor);
      const file = new File([blob], `${name}.zip`, { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      $('xOut').innerHTML = `<div class="row">
        <a class="key big" style="text-align:center;text-decoration:none" href="${url}" download="${name}.zip">⬇ Download (${(blob.size / 1048576).toFixed(1)} MB)</a>
        ${canShare && navigator.canShare({ files: [file] }) ? '<button class="big" id="xShare">Share / Save to Files…</button>' : ''}</div>`;
      const sh = $('xShare');
      if (sh) sh.onclick = () => navigator.share({ files: [file], title: `${name}.zip` }).catch(() => {});
      $('xGo').textContent = 'Built ✓';
    } catch (err) {
      console.error(err);
      $('xOut').innerHTML = `<p class="note" style="color:#ff7b7b">Export failed: ${esc(err.message || err)}</p>`;
      $('xGo').disabled = false; $('xGo').textContent = 'Try again';
    }
  };
}

// ---------- start ----------
const live = setupLive({
  S, engine, $, trk, part, save, toast, trackLabel, renderTrigTools,
  onSteps: () => { renderGrid(); lastKey = ''; },
  leaveStep: () => { if (S.sel !== null || S.trigPaste) { S.sel = null; S.trigPaste = null; renderStepbar(); renderParams(); } },
});
const finisher = setupFinisher({
  S, engine, $, esc, openSheet, closeSheet, toast, save, patName, pat, part, trackLabel, patternEmpty, renderHeader, busyRecording, styleProject, openExport,
  listProjects: async () => { await flushSave(); return store.listProjects(); },
  goTo: (b, i) => { ensureBank(S.project, b); Object.assign(S, { bank: b, pattern: i, sel: null, page: 0 }); syncEngine(); renderAll(); },
  snapshot: (label, b, apply) => {
    const bk = ensureBank(S.project, b);
    PS.undo = { label, bankIdx: b, patterns: JSON.stringify(bk.patterns), parts: JSON.stringify(bk.parts) };
    apply(); save(); renderAll();
  },
});
bind();
boot().catch(e => { console.error(e); toast('Startup failed: ' + e.message, 10000); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // when a new version takes over, reload once so the new code runs right away
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    // don't interrupt playing or recording; the update then loads at the next start
    if (engine.playing || engine.st.some((_, n) => engine.recState(n) === 'rec')) { toast('Update ready — it loads the next time you open the app', 5000); return; }
    reloaded = true;
    flushSave().finally(() => location.reload());
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
}
