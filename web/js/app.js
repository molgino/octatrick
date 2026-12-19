import { Engine } from './engine.js';
import { factoryKit } from './kit.js';
import {
  CONDITIONS, COND_BY_ID, LOCKABLE, MAX_SLOTS, PARAMS, TRACKS,
  demoGroove, newPattern, newProject, stepValue,
} from './model.js';
import * as store from './store.js';
import { decodeTo44k, gridSlices, startRecording, trimSilence } from './importer.js';
import { buildExport, otName } from './export.js';

const $ = id => document.getElementById(id);
const engine = new Engine();
const audioCache = new Map(); // sampleId -> Float32Array[]

const S = {
  project: null,
  track: 0,
  pattern: 0,
  page: 0,
  tab: 'SRC',
  sel: null,        // selected step index (p-lock edit mode)
  followPage: true,
  clipboard: null,
};

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const pat = () => S.project.patterns[S.pattern];
const trk = () => S.project.tracks[S.track];
const patTrack = () => pat().tracks[S.track];
const patName = i => `A${String(i + 1).padStart(2, '0')}`;

// ---------- persistence ----------
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.saveProject(S.project).catch(e => toast('Save failed: ' + e.message)), 400);
}

async function channelsFor(id) {
  if (!audioCache.has(id)) audioCache.set(id, await store.loadAudio(id));
  return audioCache.get(id);
}

async function addSample(name, channels, slices) {
  if (S.project.samples.length >= MAX_SLOTS) throw new Error('All 128 Flex slots are used');
  const id = uid();
  await store.saveAudio(id, channels);
  audioCache.set(id, channels);
  engine.setBuffer(id, channels);
  const s = { id, name, frames: channels[0].length, channels: channels.length, slices: slices || [] };
  S.project.samples.push(s);
  save();
  return S.project.samples.length - 1;
}

async function freshProject(withDemo) {
  await store.clearAudio();
  audioCache.clear();
  S.project = newProject([]);
  engine.project = S.project;
  for (const k of factoryKit()) await addSample(k.name, [k.data], k.slices);
  S.project.tracks.forEach((t, i) => { t.sample = i; });
  if (withDemo) { demoGroove(S.project); S.project.name = 'OCTATRICK DEMO'; }
  S.pattern = 0; S.track = 0; S.sel = null; S.page = 0;
  engine.patternIndex = 0;
  save();
}

async function boot() {
  let p = null;
  try { p = await store.loadProject(); } catch (e) { console.warn(e); }
  if (p && p.version === 1) {
    S.project = p;
    engine.project = p;
    engine.ensure();
    for (const s of p.samples) {
      const ch = await channelsFor(s.id);
      if (ch) engine.setBuffer(s.id, ch);
    }
  } else {
    engine.ensure();
    await freshProject(true);
  }
  engine.onPatternChange = i => { S.pattern = i; S.sel = null; renderAll(); };
  buildStatic();
  renderAll();
  requestAnimationFrame(frame);
}

// ---------- rendering ----------
function buildStatic() {
  $('condSel').innerHTML = CONDITIONS.map(c => `<option value="${c.id}">${c.id === 0 ? 'NO COND' : c.label}</option>`).join('');
  $('tabs').innerHTML = ['SRC', 'AMP', 'FX1', 'MIX'].map(t => `<button data-tab="${t}">${t}</button>`).join('');
  $('pages').innerHTML = [0, 1, 2, 3].map(i => `<button data-page="${i}">${i + 1}</button>`).join('');
  $('tracks').innerHTML = Array.from({ length: TRACKS }, (_, i) => `<button data-track="${i}"><b>T${i + 1}</b><small></small></button>`).join('');
  $('grid').innerHTML = Array.from({ length: 16 }, (_, i) => `<button class="step" data-step="${i}"><span class="n"></span><span class="c"></span></button>`).join('');
}

function renderAll() {
  renderHeader();
  renderTracks();
  renderGrid();
  renderStepbar();
  renderParams();
}

function renderHeader() {
  $('nameBtn').textContent = S.project.name;
  $('bpmVal').textContent = fmtBpm(S.project.bpm);
  $('patBtn').textContent = patName(S.pattern) + (engine.nextPattern !== null ? '›' + patName(engine.nextPattern) : '');
  $('lenBtn').textContent = pat().length;
  $('playBtn').classList.toggle('on', engine.playing);
  $('playBtn').textContent = engine.playing ? '■' : '▶';
  const pages = Math.ceil(pat().length / 16);
  [...$('pages').children].forEach((b, i) => {
    b.classList.toggle('on', i === S.page);
    b.classList.toggle('off', i >= pages);
  });
  [...$('tabs').children].forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
}

const fmtBpm = b => (Math.round(b * 10) / 10).toString();

function renderTracks() {
  [...$('tracks').children].forEach((b, i) => {
    const t = S.project.tracks[i];
    const s = S.project.samples[t.sample];
    b.classList.toggle('on', i === S.track);
    b.classList.toggle('muted', t.mute);
    b.querySelector('small').textContent = t.mute ? 'MUTE' : (s ? s.name : '—');
  });
}

function renderGrid() {
  const steps = patTrack().steps;
  const len = pat().length;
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
    b.querySelector('.n').textContent = i + 1;
    b.querySelector('.c').textContent = st && st.cond ? COND_BY_ID[st.cond].label : '';
  });
}

function renderStepbar() {
  const bar = $('stepbar');
  bar.classList.toggle('hidden', S.sel === null);
  $('hint').classList.toggle('hidden', S.sel !== null);
  if (S.sel === null) return;
  const st = patTrack().steps[S.sel];
  $('stepLabel').textContent = `STEP ${S.sel + 1}`;
  $('kindBtn').textContent = st ? (st.kind === 'lock' ? 'LOCK TRIG' : 'TRIG') : 'EMPTY';
  $('condSel').value = st ? String(st.cond || 0) : '0';
  $('condSel').disabled = !st;
}

function sliceCount(t) {
  const s = S.project.samples[t.sample];
  return s && s.slices ? s.slices.length : 0;
}

function renderParams() {
  const t = trk();
  const st = S.sel !== null ? patTrack().steps[S.sel] : null;
  const extra = $('srcExtra');
  if (S.tab === 'SRC') {
    const s = S.project.samples[t.sample];
    const lockSlot = st && st.locks && st.locks.slot !== undefined ? S.project.samples[st.locks.slot] : null;
    extra.innerHTML = `
      <button id="pickSample">${S.sel !== null
        ? `SAMPLE LOCK: ${lockSlot ? `${st.locks.slot + 1}: ${esc(lockSlot.name)}` : 'none'}`
        : s ? `${t.sample + 1}: ${esc(s.name)}` : 'Choose sample…'}</button>
      <button id="sliceBtn" class="toggle key ${t.sliceMode ? 'on' : ''}" ${S.sel !== null ? 'disabled' : ''}>SLICE</button>`;
  } else extra.innerHTML = '';

  const list = PARAMS.filter(p => p.page === S.tab);
  $('sliders').innerHTML = list.map(p => {
    const editing = S.sel !== null && p.lockable !== false;
    const locked = st && st.locks && st.locks[p.id] !== undefined;
    const v = editing ? stepValue(t, st, p.id) : t[p.id];
    const max = p.id === 'strt' && t.sliceMode && sliceCount(t) ? sliceCount(t) - 1 : 127;
    const disp = p.fmt ? p.fmt(v, t, sliceCount(t)) : String(v);
    return `<label class="prm ${locked ? 'locked' : ''} ${editing ? 'editing' : ''}">
      <span class="lbl">${p.label}<span><b>${disp}</b>${locked ? `<span class="x" data-unlock="${p.id}">✕</span>` : ''}</span></span>
      <input type="range" min="0" max="${max}" value="${Math.min(v, max)}" data-param="${p.id}">
    </label>`;
  }).join('') + (S.tab === 'MIX' ? `<div class="note">LEVEL is the track's main volume in Part 1. Hold a track button to mute it.</div>` : '');
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// playhead
let lastPlay = -1;
function frame() {
  const cur = engine.currentStep();
  if (cur !== lastPlay) {
    lastPlay = cur;
    if (engine.playing && S.followPage && S.sel === null && cur >= 0) {
      const pg = Math.floor(cur / 16);
      if (pg !== S.page) { S.page = pg; renderHeader(); renderGrid(); }
    }
    [...$('grid').children].forEach((b, k) => b.classList.toggle('play', S.page * 16 + k === cur && engine.patternIndex === S.pattern));
    [...$('pages').children].forEach((b, i) => b.classList.toggle('playing', cur >= 0 && Math.floor(cur / 16) === i));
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
  const end = () => {
    if (!target) return;
    clearTimeout(timer);
    if (!held) onTap(target);
    target = null;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', () => { clearTimeout(timer); target = null; });
  el.addEventListener('contextmenu', e => e.preventDefault());
}

function bind() {
  document.addEventListener('pointerdown', () => engine.ensure(), { once: false, passive: true });

  $('playBtn').onclick = () => {
    if (engine.playing) engine.stop();
    else { engine.patternIndex = S.pattern; engine.start(); }
    renderHeader();
  };
  const fillOn = v => { engine.fill = v; $('fillBtn').classList.toggle('on', v); };
  $('fillBtn').addEventListener('pointerdown', () => fillOn(true));
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => $('fillBtn').addEventListener(ev, () => fillOn(false)));

  $('bpmBox').addEventListener('click', e => {
    const d = e.target.dataset.bpm;
    if (d) S.project.bpm = Math.max(30, Math.min(300, Math.round(S.project.bpm) + Number(d)));
    else if (e.target.id === 'bpmVal') {
      const v = parseFloat(prompt('Tempo (30–300 BPM)', S.project.bpm));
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
    if (i >= Math.ceil(pat().length / 16)) return;
    S.page = i; S.followPage = !engine.playing;
    renderHeader(); renderGrid();
  };

  $('lenBtn').onclick = openLength;
  $('patBtn').onclick = openPatterns;
  $('menuBtn').onclick = openMenu;

  longPress($('tracks'), '[data-track]', b => {
    S.track = Number(b.dataset.track);
    if (!engine.playing) engine.preview(S.track);
    if (S.sel !== null) S.sel = null;
    renderAll();
  }, b => {
    const t = S.project.tracks[Number(b.dataset.track)];
    t.mute = !t.mute;
    renderTracks(); save();
  });

  longPress($('grid'), '[data-step]', b => {
    const i = S.page * 16 + Number(b.dataset.step);
    if (i >= pat().length) return;
    const steps = patTrack().steps;
    if (S.sel !== null) { S.sel = i; renderAll(); return; }
    if (steps[i]) delete steps[i];
    else {
      steps[i] = { kind: 'trig', cond: 0, locks: {} };
      if (!engine.playing) engine.preview(S.track, steps[i]);
    }
    renderGrid(); save();
  }, b => {
    const i = S.page * 16 + Number(b.dataset.step);
    if (i >= pat().length) return;
    S.sel = i;
    const st = patTrack().steps[i];
    if (st && st.kind === 'trig' && !engine.playing) engine.preview(S.track, st);
    renderAll();
  });

  $('stepDone').onclick = () => { S.sel = null; renderAll(); };
  $('kindBtn').onclick = () => {
    const steps = patTrack().steps;
    const st = steps[S.sel];
    if (!st) steps[S.sel] = { kind: 'trig', cond: 0, locks: {} };
    else if (st.kind === 'trig') st.kind = 'lock';
    else delete steps[S.sel];
    renderAll(); save();
  };
  $('condSel').onchange = e => {
    const st = patTrack().steps[S.sel];
    if (st) { st.cond = Number(e.target.value); renderGrid(); save(); }
  };
  $('clrLocks').onclick = () => {
    const st = patTrack().steps[S.sel];
    if (st) { st.locks = {}; renderAll(); save(); }
  };

  $('tabs').onclick = e => {
    const b = e.target.closest('[data-tab]');
    if (b) { S.tab = b.dataset.tab; renderHeader(); renderParams(); }
  };

  $('sliders').addEventListener('input', e => {
    const id = e.target.dataset.param;
    if (!id) return;
    const v = Number(e.target.value);
    if (S.sel !== null && LOCKABLE.includes(id)) {
      const steps = patTrack().steps;
      if (!steps[S.sel]) steps[S.sel] = { kind: 'lock', cond: 0, locks: {} };
      steps[S.sel].locks[id] = v;
    } else trk()[id] = v;
    // update the label without rebuilding (keeps the slider drag alive)
    const p = PARAMS.find(x => x.id === id);
    const lbl = e.target.parentElement.querySelector('b');
    lbl.textContent = p.fmt ? p.fmt(v, trk(), sliceCount(trk())) : String(v);
    if (S.sel !== null) e.target.parentElement.classList.add('locked');
    save();
  });
  $('sliders').addEventListener('change', () => {
    renderGrid(); renderStepbar();
    if (!engine.playing) engine.preview(S.track, S.sel !== null ? patTrack().steps[S.sel] : null);
    renderParams();
  });
  $('sliders').addEventListener('click', e => {
    const id = e.target.dataset && e.target.dataset.unlock;
    if (!id) return;
    e.preventDefault();
    const st = patTrack().steps[S.sel];
    if (st) delete st.locks[id];
    renderAll(); save();
  });

  $('srcExtra').addEventListener('click', e => {
    if (e.target.closest('#pickSample')) openSamples(true);
    if (e.target.closest('#sliceBtn')) {
      const t = trk();
      if (!t.sliceMode && !sliceCount(t)) { toast('This sample has no slices yet — set them in SAMPLES'); }
      t.sliceMode = !t.sliceMode;
      t.strt = 0;
      renderParams(); save();
    }
  });

  $('sheetClose').onclick = closeSheet;
  $('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
}

// ---------- sheets ----------
function openSheet(title, html) {
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = html;
  $('sheet').classList.remove('hidden');
  return $('sheetBody');
}
function closeSheet() { $('sheet').classList.add('hidden'); $('sheetBody').innerHTML = ''; }

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

function patternEmpty(p) { return p.tracks.every(t => !Object.keys(t.steps).length); }

function openPatterns() {
  const body = openSheet('PATTERNS · BANK A', `
    <div class="patgrid">${S.project.patterns.map((p, i) => `<button data-pat="${i}" class="${i === S.pattern ? 'on' : ''} ${engine.nextPattern === i ? 'cued' : ''} ${patternEmpty(p) ? 'empty' : ''}">${patName(i)}</button>`).join('')}</div>
    <div class="row"><button id="pCopy">COPY ${patName(S.pattern)}</button><button id="pPaste" ${S.clipboard ? '' : 'disabled'}>PASTE</button><button id="pClear">CLEAR</button></div>
    <p class="note">While playing, the next pattern starts when the current one ends (like the Octatrack).</p>`);
  body.querySelector('.patgrid').onclick = e => {
    const b = e.target.closest('[data-pat]');
    if (!b) return;
    const i = Number(b.dataset.pat);
    if (engine.playing && i !== engine.patternIndex) engine.nextPattern = i;
    else { S.pattern = i; engine.patternIndex = i; }
    if (!engine.playing) S.pattern = i;
    S.sel = null; S.page = 0;
    closeSheet(); renderAll();
  };
  $('pCopy').onclick = () => { S.clipboard = JSON.stringify(pat()); toast(`${patName(S.pattern)} copied`); closeSheet(); };
  $('pPaste').onclick = () => { S.project.patterns[S.pattern] = JSON.parse(S.clipboard); save(); closeSheet(); renderAll(); };
  $('pClear').onclick = () => {
    if (confirm(`Clear pattern ${patName(S.pattern)}?`)) { S.project.patterns[S.pattern] = newPattern(); save(); closeSheet(); renderAll(); }
  };
}

function openLength() {
  const body = openSheet('PATTERN LENGTH', `
    <div class="lenrow">${[8, 12, 16, 24, 32, 48, 64].map(n => `<button data-len="${n}" class="${pat().length === n ? 'on' : ''}">${n}</button>`).join('')}<button data-len="custom">…</button></div>
    <p class="note">Steps beyond the length are kept but not played.</p>`);
  body.querySelector('.lenrow').onclick = e => {
    const b = e.target.closest('[data-len]');
    if (!b) return;
    let n = b.dataset.len === 'custom' ? parseInt(prompt('Length (2–64 steps)', pat().length), 10) : Number(b.dataset.len);
    if (!(n >= 2 && n <= 64)) return;
    pat().length = n;
    if (S.page >= Math.ceil(n / 16)) S.page = 0;
    save(); closeSheet(); renderAll();
  };
}

function openMenu() {
  openSheet('OCTATRICK', `<div class="menu">
    <button id="mExport">⇪ Export to Octatrack<small>Real project: banks, patterns, p-locks, samples + slices</small></button>
    <button id="mSamples">◉ Samples<small>${S.project.samples.length} / 128 Flex slots · import, record, slice</small></button>
    <button id="mNew">＋ New project<small>Start over with the factory kit</small></button>
    <button id="mDemo">♫ Load demo project</button>
    <button id="mHelp">? How it works</button>
  </div>`);
  $('mExport').onclick = openExport;
  $('mSamples').onclick = () => openSamples(false);
  $('mNew').onclick = async () => {
    if (!confirm('Start a new project? The current one will be replaced (export it first if you want to keep it).')) return;
    engine.stop(); await freshProject(false); closeSheet(); renderAll();
  };
  $('mDemo').onclick = async () => {
    if (!confirm('Replace the current project with the demo?')) return;
    engine.stop(); await freshProject(true); closeSheet(); renderAll();
  };
  $('mHelp').onclick = openHelp;
}

function openHelp() {
  openSheet('HOW IT WORKS', `<div class="note">
    <p><b>Tracks T1–T8</b> are like the Octatrack's audio tracks with Flex machines. Tap to select (and hear) a track, hold to mute.</p>
    <p><b>Steps:</b> tap to add/remove a trig. <b>Hold a step</b> to edit it: every slider now sets a <b>parameter lock</b> for that step (green). Change TRIG ⇄ LOCK TRIG (trigless) and set a <b>trig condition</b> (FILL, PRE, NEI, 1ST, %, A:B).</p>
    <p><b>SRC</b> page: sample, pitch, start. Turn on <b>SLICE</b> for a sliced sample — then STRT picks the slice. A step can also lock a different sample (sample lock).</p>
    <p><b>AMP</b>: envelope, volume, balance. <b>FX1</b>: multimode filter (BASE = high-pass, WIDTH = low-pass, Q). <b>MIX</b>: track level.</p>
    <p><b>FILL</b>: hold while playing to activate FILL conditions.</p>
    <p><b>Export</b> creates a ZIP with a real Octatrack project (Bank A, Part 1, Flex slots, markers, .ot files). Unzip it into a Set folder on the CF card and load the project.</p>
    <p>Everything is saved on this device automatically. Add Octatrick to your home screen for a full-screen app.</p>
  </div>`);
}

function openSamples(assign) {
  const t = trk();
  const st = S.sel !== null ? patTrack().steps[S.sel] : null;
  const lockMode = assign && S.sel !== null;
  const cur = lockMode ? (st && st.locks && st.locks.slot !== undefined ? st.locks.slot : -1) : t.sample;
  const sliceOpts = [0, 2, 4, 8, 16, 32, 64];
  const body = openSheet(lockMode ? `SAMPLE LOCK · STEP ${S.sel + 1}` : assign ? `SAMPLE FOR T${S.track + 1}` : 'SAMPLES', `
    <div class="row">
      <button id="sAdd">＋ Import audio</button>
      <button id="sRec">● Record</button>
    </div>
    <input type="file" id="sFile" accept="audio/*,.wav,.aif,.aiff,.mp3,.m4a,.flac,.ogg" multiple hidden>
    ${lockMode ? `<div class="row"><button id="sNoLock">No sample lock (use track sample)</button></div>` : ''}
    <ul class="samples">${S.project.samples.map((s, i) => `
      <li class="${i === cur ? 'cur' : ''}" data-i="${i}">
        <span class="slot">${i + 1}</span>
        <span class="nm">${esc(s.name)}<small>${(s.frames / 44100).toFixed(2)} s · ${s.channels === 2 ? 'stereo' : 'mono'}${s.slices && s.slices.length ? ` · ${s.slices.length} slices` : ''}</small></span>
        <button data-act="play" aria-label="Preview">▶</button>
        <select data-act="slices" aria-label="Slices">${sliceOpts.map(n => `<option value="${n}" ${((s.slices || []).length === n) ? 'selected' : ''}>${n ? n + ' sl' : 'no sl'}</option>`).join('')}${s.slices && s.slices.length && !sliceOpts.includes(s.slices.length) ? `<option selected>${s.slices.length} sl</option>` : ''}</select>
        ${assign ? `<button data-act="use">USE</button>` : `<button data-act="ren" aria-label="Rename">✎</button><button data-act="del" aria-label="Delete">🗑</button>`}
      </li>`).join('')}</ul>
    <p class="note">Samples are converted to 44.1 kHz. Slices are an equal grid (perfect for drum chains); they are exported to the Octatrack as slice markers.</p>`);

  $('sAdd').onclick = () => $('sFile').click();
  $('sFile').onchange = async e => {
    const files = [...e.target.files];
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

  body.querySelector('.samples').addEventListener('click', e => {
    const li = e.target.closest('li');
    const act = e.target.dataset.act;
    if (!li || !act || act === 'slices') return;
    const i = Number(li.dataset.i);
    const s = S.project.samples[i];
    if (act === 'play') engine.previewSample(i);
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
  body.querySelector('.samples').addEventListener('change', e => {
    if (e.target.dataset.act !== 'slices') return;
    const i = Number(e.target.closest('li').dataset.i);
    const s = S.project.samples[i];
    s.slices = gridSlices(s.frames, Number(e.target.value));
    S.project.tracks.forEach(t => { if (t.sample === i) { t.sliceMode = s.slices.length > 0; t.strt = 0; } });
    save(); openSamples(assign); renderParams();
  });
}

function assignSample(i, lockMode) {
  if (lockMode) {
    const steps = patTrack().steps;
    if (!steps[S.sel]) steps[S.sel] = { kind: 'trig', cond: 0, locks: {} };
    steps[S.sel].locks.slot = i;
  } else {
    const t = trk();
    t.sample = i;
    t.sliceMode = (S.project.samples[i].slices || []).length > 0;
    t.strt = 0;
  }
  save();
}

async function deleteSample(i) {
  const s = S.project.samples[i];
  S.project.samples.splice(i, 1);
  await store.deleteAudio(s.id);
  audioCache.delete(s.id);
  const fix = v => (v === i ? -1 : v > i ? v - 1 : v);
  S.project.tracks.forEach(t => { t.sample = fix(t.sample); });
  for (const p of S.project.patterns) for (const tr of p.tracks) for (const st of Object.values(tr.steps)) {
    if (st.locks && st.locks.slot !== undefined) {
      const n = fix(st.locks.slot);
      if (n < 0) delete st.locks.slot; else st.locks.slot = n;
    }
  }
  save();
}

function openExport() {
  const name = otName(S.project.name);
  const canShare = !!(navigator.canShare && navigator.share);
  openSheet('EXPORT TO OCTATRACK', `
    <p class="note">Creates <b>${name}.zip</b> containing a complete Octatrack project:</p>
    <p class="note">• <b>${name}/</b> — project.work, markers.work, bank01–16, arr01–08<br>
    • <b>AUDIO/${name}/</b> — ${S.project.samples.length} WAV files (44.1 kHz / 16‑bit) with .ot slice files</p>
    <button class="big key accent" id="xGo">Build ${name}.zip</button>
    <div id="xOut"></div>
    <p class="note"><b>On the Octatrack:</b> unzip, then copy both folders into your Set folder on the CF card (merge AUDIO, don't replace it) — via a card reader or USB DISK MODE. Then PROJECT › LOAD PROJECT › ${name}.<br>
    Patterns go to <b>Bank A</b> (A01–A16), track sounds to <b>Part 1</b>, samples to <b>Flex slots 1–${Math.max(1, S.project.samples.length)}</b>.</p>`);
  $('xGo').onclick = async () => {
    $('xGo').disabled = true;
    $('xGo').textContent = 'Building…';
    try {
      const { blob } = await buildExport(S.project, channelsFor);
      const file = new File([blob], `${name}.zip`, { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      $('xOut').innerHTML = `<div class="row">
        <a class="key big" style="text-align:center;text-decoration:none" href="${url}" download="${name}.zip">⬇ Download (${(blob.size / 1048576).toFixed(1)} MB)</a>
        ${canShare && navigator.canShare({ files: [file] }) ? `<button class="big" id="xShare">Share / Save to Files…</button>` : ''}</div>`;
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
bind();
boot().catch(e => { console.error(e); toast('Startup failed: ' + e.message, 10000); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
