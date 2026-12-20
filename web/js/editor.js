// Audio editor, modelled on the Octatrack's: TRIM (start, end, loop point), SLICE (grid, add,
// delete, move, transient detection) and ATTRIBUTES (loop, timestretch, trig quantization, gain,
// original tempo). All positions are sample frames at 44.1 kHz.
import { LOOP_MODES, QUANT_MODES, TSTR_MODES, guessBpm, normalizeSample, musicalPos } from './model.js';

const SR = 44100;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ED = { tab: 'TRIM', zero: true, auditionLoop: false, snap: 0 }; // snap: 0 off, else 16ths per grid line // remembered between openings

// deps: { openSheet, setOnClose, engine, channelsFor, save, toast, onSlicesChanged, onDone }
export async function openEditor(index, project, deps) {
  const s = normalizeSample(project.samples[index]);
  const ch = await deps.channelsFor(s.id);
  if (!ch) { deps.toast('Sample audio missing'); return; }
  const engine = deps.engine;
  const ctx = engine.ensure();
  const N = s.frames;
  const view = { a: 0, len: N };       // visible range
  let cursor = s.trim[0];              // tap position (used by ADD and play-from)
  let selSlice = 0;
  let player = null;                   // {src, t0, a, b, loop}

  const body = deps.openSheet(`AUDIO EDITOR · SLOT ${index + 1}`, `
    <div class="edhead"><b>${esc(s.name)}</b><small>${(N / SR).toFixed(3)} s · ${s.channels === 2 ? 'stereo' : 'mono'} · 44.1 kHz</small></div>
    <div class="tabs sheettabs" id="edTabs">${['TRIM', 'SLICE', 'ATTR'].map(t => `<button data-t="${t}">${t === 'ATTR' ? 'ATTRIBUTES' : t}</button>`).join('')}</div>
    <div class="edwave"><canvas id="edCv"></canvas></div>
    <div class="edinfo" id="edInfo"></div>
    <div class="edbar">
      <button id="edPlay" class="key">▶</button>
      <button id="edLoopA" class="key" aria-label="Loop playback">⟲</button>
      <span class="edsp"></span>
      <button id="edZo" aria-label="Zoom out">−</button><button id="edZi" aria-label="Zoom in">＋</button><button id="edFit">FIT</button>
    </div>
    <div id="edPage"></div>`);
  const cv = body.querySelector('#edCv');
  const g2 = cv.getContext('2d');

  // ---------- helpers ----------
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const fmt = f => `${(f / SR).toFixed(3)} s`;
  // BEAT SNAP: the sample's musical grid (ORIG. TEMPO, from the trim start)
  const sixF = () => (SR * 60) / s.bpm / 4;
  const gridSnap = f => {
    if (!ED.snap) return f;
    const g = sixF() * ED.snap;
    return s.trim[0] + Math.round((f - s.trim[0]) / g) * g;
  };
  const posLabel = f => { const m = musicalPos(s, f); return `${m.bar}.${m.beat}.${m.six}`; };
  const zeroSnap = f0 => {
    let f = gridSnap(f0);
    if (!ED.zero) return Math.round(f);
    const d = ch[0];
    f = Math.round(f);
    for (let r = 0; r < 600; r++) {
      for (const q of [f - r, f + r]) if (q > 0 && q < N && (d[q - 1] <= 0) !== (d[q] <= 0)) return q;
    }
    return f;
  };
  const changed = () => { deps.save(); draw(); renderInfo(); };
  const bars = frames => (frames / SR) * (s.bpm / 60) / 4;
  const slicesChanged = (before) => {
    if (before !== s.slices.length) deps.onSlicesChanged(index, before, s.slices.length);
    selSlice = clamp(selSlice, 0, Math.max(0, s.slices.length - 1));
  };

  // ---------- drawing ----------
  function size() {
    const r = cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(r.width * dpr));
    cv.height = Math.max(1, Math.round(r.height * dpr));
  }
  const xOf = f => ((f - view.a) / view.len) * cv.width;
  const fOf = x => view.a + (x / cv.width) * view.len;

  function draw() {
    const W = cv.width, H = cv.height, dpr = window.devicePixelRatio || 1;
    g2.clearRect(0, 0, W, H);
    // trim shading
    g2.fillStyle = '#0006';
    g2.fillRect(0, 0, xOf(s.trim[0]), H);
    g2.fillRect(xOf(s.trim[1]), 0, W - xOf(s.trim[1]), H);
    // slices
    if (ED.tab === 'SLICE') {
      s.slices.forEach((sl, i) => {
        const x0 = xOf(sl[0]), x1 = xOf(sl[1]);
        if (x1 < 0 || x0 > W) return;
        g2.fillStyle = i === selSlice ? '#4aa3ff40' : i % 2 ? '#ffffff0d' : '#ffffff1a';
        g2.fillRect(x0, 0, x1 - x0, H);
        g2.fillStyle = i === selSlice ? '#4aa3ff' : '#888';
        g2.fillRect(x0, 0, Math.max(1, dpr), H);
        g2.font = `${10 * dpr}px monospace`;
        const lab = x1 - x0 > 52 * dpr ? `${i + 1} · ${posLabel(sl[0])}` : String(i + 1);
        if (x1 - x0 > 14 * dpr) g2.fillText(lab, x0 + 3 * dpr, 12 * dpr);
      });
    }
    // waveform (min/max per column, all channels mixed)
    g2.fillStyle = '#4aa3ff';
    const mid = H / 2;
    const step = view.len / W;
    for (let x = 0; x < W; x++) {
      const f0 = Math.floor(view.a + x * step), f1 = Math.min(N, Math.max(f0 + 1, Math.floor(view.a + (x + 1) * step)));
      let lo = 0, hi = 0;
      const inc = Math.max(1, Math.floor((f1 - f0) / 64));
      for (const c of ch) for (let i = f0; i < f1; i += inc) { const v = c[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      g2.fillRect(x, mid - hi * mid * 0.95, 1, Math.max(1, (hi - lo) * mid * 0.95));
    }
    // ruler: bars.beats at the sample's tempo, from the trim start (where the trigs would land)
    const six = sixF();
    if (six > 0 && isFinite(six)) {
      const pxSix = (six / view.len) * W;
      const lvl = pxSix > 18 * dpr ? 1 : pxSix * 4 > 18 * dpr ? 4 : pxSix * 16 > 18 * dpr ? 16 : 64;
      const first = Math.ceil((view.a - s.trim[0]) / six / lvl) * lvl;
      g2.font = `${9 * dpr}px monospace`;
      for (let k = first; ; k += lvl) {
        const f = s.trim[0] + k * six;
        if (f > view.a + view.len) break;
        const x = xOf(f);
        const isBar = k % 16 === 0, isBeat = k % 4 === 0;
        g2.fillStyle = isBar ? '#ffd23f' : isBeat ? '#ffd23f99' : '#ffd23f44';
        g2.fillRect(x, H - (isBar ? 22 : isBeat ? 14 : 7) * dpr, Math.max(1, dpr * (isBar ? 1.5 : 1)), (isBar ? 22 : isBeat ? 14 : 7) * dpr);
        if (k >= 0 && (isBeat || lvl === 1)) {
          const bar = Math.floor(k / 16) + 1, beat = Math.floor((k % 16) / 4) + 1;
          const label = lvl === 1 && !isBeat ? `.${(k % 4) + 1}` : `${bar}.${beat}`;
          if (lvl <= 4 || isBar) g2.fillText(label, x + 2 * dpr, H - 16 * dpr);
        }
      }
    }
    // markers
    const mark = (f, col, label, top) => {
      const x = xOf(f);
      if (x < -2 || x > W + 2) return;
      g2.fillStyle = col;
      g2.fillRect(x - dpr, 0, 2 * dpr, H);
      g2.font = `bold ${10 * dpr}px monospace`;
      const tw = g2.measureText(label).width + 6 * dpr;
      const tx = clamp(x - tw / 2, 0, W - tw);
      g2.fillRect(tx, top ? 0 : H - 14 * dpr, tw, 14 * dpr);
      g2.fillStyle = '#000';
      g2.fillText(label, tx + 3 * dpr, top ? 11 * dpr : H - 3 * dpr);
    };
    if (ED.tab === 'SLICE') {
      const sl = s.slices[selSlice];
      if (sl) { mark(sl[0], '#4aa3ff', 'S', true); mark(sl[1], '#4aa3ff', 'E', false); }
    } else {
      mark(s.trim[0], '#ff5a1f', 'START', true);
      mark(s.trim[1], '#ff5a1f', 'END', false);
      if (s.loopMode) mark(s.loopPt, '#3ddc84', 'LOOP', false);
    }
    // cursor
    g2.fillStyle = '#fff8';
    g2.fillRect(xOf(cursor), 0, dpr, H);
    // playhead
    const ph = playhead();
    if (ph >= 0) { g2.fillStyle = '#fff'; g2.fillRect(xOf(ph) - dpr, 0, 2 * dpr, H); }
  }

  // ---------- playback (audition) ----------
  function region() {
    if (ED.tab === 'SLICE' && s.slices[selSlice]) return [s.slices[selSlice][0], s.slices[selSlice][1], s.slices[selSlice][0]];
    return [s.trim[0], s.trim[1], s.loopMode ? s.loopPt : s.trim[0]];
  }
  function stop() {
    if (player) { try { player.src.stop(); } catch { /* stopped */ } player = null; }
    renderTransport();
  }
  function play(from) {
    stop();
    if (ctx.state !== 'running') ctx.resume();
    const [a, b, lp] = region();
    const st = from !== undefined ? clamp(from, a, b - 1) : a;
    const buf = engine.buffers.get(s.id);
    if (!buf || b - st < 32) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const loop = ED.auditionLoop || (ED.tab !== 'SLICE' && s.loopMode === 1);
    if (loop) { src.loop = true; src.loopStart = (ED.auditionLoop ? a : lp) / SR; src.loopEnd = b / SR; }
    const gn = ctx.createGain();
    gn.gain.value = Math.pow(10, (s.gain - 48) / 40);
    src.connect(gn).connect(engine.master);
    if (loop) src.start(0, st / SR); else src.start(0, st / SR, (b - st) / SR);
    player = { src, gn, t0: ctx.currentTime, st, a: loop ? (ED.auditionLoop ? a : lp) : a, b, loop };
    src.onended = () => { if (player && player.src === src) { player = null; renderTransport(); } };
    renderTransport();
  }
  function playhead() {
    if (!player) return -1;
    let f = player.st + (ctx.currentTime - player.t0) * SR;
    if (player.loop && f >= player.b) f = player.a + ((f - player.b) % Math.max(1, player.b - player.a));
    return Math.min(f, player.b);
  }
  function renderTransport() {
    const b = body.querySelector('#edPlay');
    if (!b) return;
    b.textContent = player ? '■' : '▶';
    b.classList.toggle('on', !!player);
    body.querySelector('#edLoopA').classList.toggle('on', ED.auditionLoop);
  }

  // ---------- pages ----------
  const num = (id, label, val, hint = '') => `<label class="ednum"><span>${label}</span>
      <button data-nudge="${id}" data-d="-1">◀</button><input id="${id}" type="number" step="0.001" value="${(val / SR).toFixed(3)}"><button data-nudge="${id}" data-d="1">▶</button>${hint}</label>`;
  const selHtml = (id, opts, cur) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;

  function renderPage() {
    body.querySelectorAll('#edTabs button').forEach(b => b.classList.toggle('on', b.dataset.t === ED.tab));
    const pg = body.querySelector('#edPage');
    if (ED.tab === 'TRIM') {
      pg.innerHTML = `
        ${num('edStart', 'START', s.trim[0])}
        ${num('edEnd', 'END', s.trim[1])}
        ${num('edLoop', 'LOOP', s.loopPt)}
        <div class="row edrow">
          <label class="edsel"><span>LOOP MODE</span>${selHtml('edLoopMode', LOOP_MODES.map((l, i) => [i, l]), s.loopMode)}</label>
          <button id="edZero" class="key ${ED.zero ? 'on' : ''}">ZERO SNAP</button>
          <label class="edsel"><span>BEAT SNAP</span>${selHtml('edSnap', [[0, 'OFF'], [1, '1/16'], [2, '1/8'], [4, '1/4'], [16, 'BAR']], ED.snap)}</label>
        </div>
        <div class="row edrow"><button id="edTrimSel">TRIM TO VIEW</button><button id="edReset">RESET TRIM</button></div>
        <p class="note">Drag the START / END / LOOP markers on the waveform, or use ◀ ▶ for fine steps (zoom in for finer). Tap the waveform to play from there. LOOP only shows when the loop mode is on.</p>`;
    } else if (ED.tab === 'SLICE') {
      const sl = s.slices[selSlice];
      pg.innerHTML = `
        <div class="row edrow slnav">
          <button id="edPrev">‹</button><span class="slcount">${s.slices.length ? `SLICE ${selSlice + 1} / ${s.slices.length}` : 'NO SLICES'}</span><button id="edNext">›</button>
        </div>
        ${sl ? num('edSlS', 'START', sl[0]) + num('edSlE', 'END', sl[1]) : ''}
        <div class="row edrow">
          <button id="edAdd">＋ ADD AT CURSOR</button>
          <button id="edDel" ${sl ? '' : 'disabled'}>🗑 DELETE</button>
        </div>
        <div class="row edrow">
          <label class="edsel"><span>GRID</span>${selHtml('edGrid', [['', 'create…'], ...[2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64].map(n => [n, `${n} slices`])], '')}</label>
          <button id="edAuto">AUTO (TRANSIENTS)</button>
        </div>
        <div class="row edrow"><button id="edClear" ${s.slices.length ? '' : 'disabled'}>CLEAR ALL SLICES</button><button id="edZero" class="key ${ED.zero ? 'on' : ''}">ZERO SNAP</button>
          <label class="edsel"><span>BEAT SNAP</span>${selHtml('edSnap', [[0, 'OFF'], [1, '1/16'], [2, '1/8'], [4, '1/4'], [16, 'BAR']], ED.snap)}</label></div>
        ${deps.onSliceLocks ? `<div class="row edrow"><button id="edLinLocks" ${s.slices.length ? '' : 'disabled'}>LINEAR LOCKS</button><button id="edRndLocks" ${s.slices.length ? '' : 'disabled'}>RANDOM LOCKS</button></div>
        <p class="note">LINEAR / RANDOM LOCKS put a trig with a slice lock on ${esc(deps.trackName || 'the track')} for every slice — on the step where the slice starts (the yellow ruler: bar.beat at ORIG. TEMPO ${s.bpm} BPM), or spread evenly if they don't fit the pattern. RANDOM shuffles which slice plays on each trig.</p>` : ''}
        <p class="note">Tap a slice to select and hear it. Drag its S / E markers to move them. Grid and auto slicing work inside the trim range. Up to 64 slices; on the Octatrack, STRT picks the slice when SLIC is on (SRC setup).</p>`;
    } else {
      const trimLen = s.trim[1] - s.trim[0];
      const loopLen = s.trim[1] - s.loopPt;
      pg.innerHTML = `
        <div class="edgrid">
          <label class="edsel"><span>LOOP</span>${selHtml('edLoopMode', LOOP_MODES.map((l, i) => [i, l]), s.loopMode)}</label>
          <label class="edsel"><span>TIMESTRETCH</span>${selHtml('edTstr', TSTR_MODES, s.tstr)}</label>
          <label class="edsel"><span>TRIG QUANT</span>${selHtml('edQuant', QUANT_MODES, s.quant)}</label>
          <label class="edsel"><span>GAIN</span><span class="edgain"><input id="edGain" type="range" min="0" max="96" value="${s.gain}"><b id="edGainV">${((s.gain - 48) / 2).toFixed(1)} dB</b></span></label>
        </div>
        <label class="ednum"><span>ORIG. TEMPO</span><button id="edBpmH">÷2</button><input id="edBpm" type="number" step="0.01" min="30" max="300" value="${s.bpm}"><button id="edBpmD">×2</button></label>
        <label class="ednum"><span>TRIM LEN</span><input id="edBars" type="number" step="0.25" min="0.06" value="${bars(trimLen).toFixed(2)}"><small>bars</small></label>
        <p class="note">LOOP LEN ${bars(loopLen).toFixed(2)} bars. Changing TRIM LEN or ORIG. TEMPO changes the other, like on the Octatrack. Timestretch follows the project tempo (${'' + project.bpm} BPM) when the track's TSTR is AUTO or on. <button id="edGuess" class="inline">GUESS TEMPO</button></p>`;
    }
    renderInfo();
  }

  function renderInfo() {
    const el = body.querySelector('#edInfo');
    if (!el) return;
    if (ED.tab === 'SLICE' && s.slices[selSlice]) {
      const sl = s.slices[selSlice];
      el.textContent = `at ${posLabel(sl[0])} · step ${musicalPos(s, sl[0]).step + 1} · ${fmt(sl[1] - sl[0])}`;
    } else el.textContent = `len ${fmt(s.trim[1] - s.trim[0])} · ${bars(s.trim[1] - s.trim[0]).toFixed(2)} bars · cursor ${posLabel(cursor)}`;
    const setV = (id, f) => { const i = body.querySelector('#' + id); if (i && document.activeElement !== i) i.value = (f / SR).toFixed(3); };
    setV('edStart', s.trim[0]); setV('edEnd', s.trim[1]); setV('edLoop', s.loopPt);
    if (s.slices[selSlice]) { setV('edSlS', s.slices[selSlice][0]); setV('edSlE', s.slices[selSlice][1]); }
  }

  // ---------- editing operations ----------
  const minLen = 64;
  function setTrim(which, f) {
    if (which === 0) s.trim[0] = clamp(zeroSnap(f), 0, s.trim[1] - minLen);
    else s.trim[1] = clamp(zeroSnap(f), s.trim[0] + minLen, N);
    s.loopPt = clamp(s.loopPt, s.trim[0], s.trim[1] - minLen);
    changed();
  }
  function setLoopPt(f) { s.loopPt = clamp(zeroSnap(f), s.trim[0], s.trim[1] - minLen); changed(); }
  function setSliceEdge(which, f) {
    const sl = s.slices[selSlice];
    if (!sl) return;
    if (which === 0) sl[0] = clamp(zeroSnap(f), 0, sl[1] - minLen);
    else sl[1] = clamp(zeroSnap(f), sl[0] + minLen, N);
    if (sl[2] !== undefined) sl[2] = clamp(sl[2], sl[0], sl[1]);
    changed();
  }
  function sortSlices() {
    const cur = s.slices[selSlice];
    s.slices.sort((x, y) => x[0] - y[0]);
    selSlice = Math.max(0, s.slices.indexOf(cur));
  }
  function addSlice() {
    if (s.slices.length >= 64) { deps.toast('Maximum 64 slices'); return; }
    const before = s.slices.length;
    const f = zeroSnap(cursor);
    const inside = s.slices.findIndex(sl => f > sl[0] + minLen && f < sl[1] - minLen);
    if (inside >= 0) {
      // split the slice under the cursor
      const sl = s.slices[inside];
      s.slices.splice(inside + 1, 0, [f, sl[1]]);
      sl[1] = f;
      selSlice = inside + 1;
    } else {
      // new slice from the cursor to the next slice start (or the trim end)
      const next = s.slices.filter(sl => sl[0] > f).map(sl => sl[0]);
      const end = Math.min(s.trim[1], ...next);
      if (end - f < minLen) { deps.toast('No room for a slice here'); return; }
      s.slices.push([f, end]);
      sortSlices();
      selSlice = s.slices.findIndex(sl => sl[0] === f);
    }
    slicesChanged(before);
    changed(); renderPage();
  }
  function gridSlice(n) {
    const before = s.slices.length;
    const [a, b] = s.trim;
    s.slices = [];
    for (let i = 0; i < n; i++) {
      const x0 = i === 0 ? a : zeroSnap(a + ((b - a) * i) / n);
      s.slices.push([x0, b]);
      if (i > 0) s.slices[i - 1][1] = x0;
    }
    selSlice = 0;
    slicesChanged(before);
    changed(); renderPage();
  }
  // simple onset detection: rises in short-term energy
  function autoSlice() {
    const before = s.slices.length;
    const [a, b] = s.trim;
    const hop = 256, win = 1024;
    const env = [];
    for (let i = a; i + win < b; i += hop) {
      let e = 0;
      for (const c of ch) for (let k = 0; k < win; k += 2) e += c[i + k] * c[i + k];
      env.push(Math.sqrt(e / (win / 2) / ch.length));
    }
    const peak = Math.max(...env, 1e-6);
    const onsets = [a];
    let last = a;
    for (let j = 2; j < env.length; j++) {
      const rise = env[j] - Math.max(env[j - 1], env[j - 2]);
      const pos = a + j * hop;
      if (rise > peak * 0.12 && env[j] > peak * 0.08 && pos - last > SR * 0.06) { onsets.push(zeroSnap(pos - hop)); last = pos; }
      if (onsets.length >= 64) break;
    }
    s.slices = onsets.map((o, i) => [o, i + 1 < onsets.length ? onsets[i + 1] : b]);
    selSlice = 0;
    slicesChanged(before);
    deps.toast(`${s.slices.length} slices found`);
    changed(); renderPage();
  }
  function zoom(f, centre) {
    const c = centre ?? (view.a + view.len / 2);
    view.len = clamp(Math.round(view.len * f), 256, N);
    view.a = clamp(Math.round(c - view.len / 2), 0, N - view.len);
    draw();
  }

  // ---------- events ----------
  body.querySelector('#edTabs').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    ED.tab = b.dataset.t; stop(); renderPage(); draw();
  });
  body.querySelector('#edPlay').onclick = () => (player ? stop() : play());
  body.querySelector('#edLoopA').onclick = () => { ED.auditionLoop = !ED.auditionLoop; if (player) play(); else renderTransport(); };
  body.querySelector('#edZi').onclick = () => zoom(0.5, cursor);
  body.querySelector('#edZo').onclick = () => zoom(2, cursor);
  body.querySelector('#edFit').onclick = () => { view.a = 0; view.len = N; draw(); };

  // waveform: drag markers, pan when zoomed, tap to set cursor / select slice and play
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    const x = (e.clientX - r.left) * dpr;
    const near = f => Math.abs(xOf(f) - x) < 16 * dpr;
    let target = null;
    if (ED.tab === 'SLICE') {
      const sl = s.slices[selSlice];
      if (sl && near(sl[1])) target = 'se'; else if (sl && near(sl[0])) target = 'ss';
    } else if (s.loopMode && near(s.loopPt) && (e.clientY - r.top) > r.height / 2) target = 'lp';
    else if (near(s.trim[0])) target = 'ts';
    else if (near(s.trim[1])) target = 'te';
    else if (s.loopMode && near(s.loopPt)) target = 'lp';
    drag = { target, x0: x, a0: view.a, moved: false };
  });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    const x = (e.clientX - r.left) * dpr;
    if (Math.abs(x - drag.x0) > 4 * dpr) drag.moved = true;
    if (!drag.moved) return;
    const f = clamp(fOf(x), 0, N);
    if (drag.target === 'ts') setTrim(0, f);
    else if (drag.target === 'te') setTrim(1, f);
    else if (drag.target === 'lp') setLoopPt(f);
    else if (drag.target === 'ss') setSliceEdge(0, f);
    else if (drag.target === 'se') setSliceEdge(1, f);
    else if (view.len < N) { // pan
      view.a = clamp(Math.round(drag.a0 - ((x - drag.x0) / cv.width) * view.len), 0, N - view.len);
      draw();
    }
  });
  cv.addEventListener('pointerup', e => {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.moved) { if (d.target === 'ss' || d.target === 'se') sortSlices(); renderPage(); draw(); return; }
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    const f = clamp(Math.round(fOf((e.clientX - r.left) * dpr)), 0, N - 1);
    cursor = f;
    if (ED.tab === 'SLICE') {
      const i = s.slices.findIndex(sl => f >= sl[0] && f < sl[1]);
      if (i >= 0) { selSlice = i; renderPage(); play(); } else { stop(); renderInfo(); }
    } else play(f);
    draw();
  });
  cv.addEventListener('pointercancel', () => { drag = null; });
  cv.addEventListener('dblclick', e => {
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    zoom(0.5, fOf((e.clientX - r.left) * dpr));
  });

  const page = body.querySelector('#edPage');
  page.addEventListener('click', e => {
    const t = e.target;
    const nudge = t.dataset.nudge;
    if (nudge) {
      const stepF = Math.max(1, Math.round(view.len / 400)) * Number(t.dataset.d);
      const wasZero = ED.zero; ED.zero = false; // fine steps ignore zero snap
      const sl = s.slices[selSlice];
      if (nudge === 'edStart') setTrim(0, s.trim[0] + stepF);
      if (nudge === 'edEnd') setTrim(1, s.trim[1] + stepF);
      if (nudge === 'edLoop') setLoopPt(s.loopPt + stepF);
      if (nudge === 'edSlS' && sl) setSliceEdge(0, sl[0] + stepF);
      if (nudge === 'edSlE' && sl) setSliceEdge(1, sl[1] + stepF);
      ED.zero = wasZero;
      return;
    }
    switch (t.id) {
      case 'edZero': ED.zero = !ED.zero; t.classList.toggle('on', ED.zero); break;
      case 'edTrimSel': s.trim = [view.a, view.a + view.len]; s.loopPt = clamp(s.loopPt, s.trim[0], s.trim[1] - minLen); changed(); break;
      case 'edReset': s.trim = [0, N]; changed(); break;
      case 'edPrev': if (s.slices.length) { selSlice = (selSlice + s.slices.length - 1) % s.slices.length; renderPage(); draw(); play(); } break;
      case 'edNext': if (s.slices.length) { selSlice = (selSlice + 1) % s.slices.length; renderPage(); draw(); play(); } break;
      case 'edAdd': addSlice(); break;
      case 'edLinLocks': deps.onSliceLocks(index, 'linear'); break;
      case 'edRndLocks': deps.onSliceLocks(index, 'random'); break;
      case 'edDel': {
        const before = s.slices.length;
        s.slices.splice(selSlice, 1);
        slicesChanged(before); changed(); renderPage();
        break;
      }
      case 'edClear': if (confirm('Delete all slices?')) { const before = s.slices.length; s.slices = []; slicesChanged(before); changed(); renderPage(); } break;
      case 'edAuto': autoSlice(); break;
      case 'edBpmH': s.bpm = clamp(Math.round(s.bpm * 50) / 100, 30, 300); changed(); renderPage(); break;
      case 'edBpmD': s.bpm = clamp(Math.round(s.bpm * 200) / 100, 30, 300); changed(); renderPage(); break;
      case 'edGuess': s.bpm = guessBpm(s.trim[1] - s.trim[0]); changed(); renderPage(); break;
      default:
    }
  });
  page.addEventListener('change', e => {
    const t = e.target;
    const f = Math.round(Number(t.value) * SR);
    const sl = s.slices[selSlice];
    switch (t.id) {
      case 'edStart': setTrim(0, f); break;
      case 'edEnd': setTrim(1, f); break;
      case 'edLoop': setLoopPt(f); break;
      case 'edSlS': setSliceEdge(0, f); sortSlices(); renderPage(); break;
      case 'edSlE': setSliceEdge(1, f); break;
      case 'edLoopMode': s.loopMode = Number(t.value); if (s.loopMode && s.tstr === 0 && s.trim[1] - s.trim[0] > SR) s.tstr = 2; changed(); renderPage(); break;
      case 'edTstr': s.tstr = Number(t.value); changed(); break;
      case 'edQuant': s.quant = Number(t.value); changed(); break;
      case 'edGrid': if (t.value) gridSlice(Number(t.value)); break;
      case 'edSnap': ED.snap = Number(t.value); draw(); break;
      case 'edBpm': s.bpm = clamp(Number(t.value) || 120, 30, 300); changed(); renderPage(); break;
      case 'edBars': {
        const b = Number(t.value);
        if (b > 0) s.bpm = clamp(Math.round(((b * 4 * 60) / ((s.trim[1] - s.trim[0]) / SR)) * 100) / 100, 30, 300);
        changed(); renderPage();
        break;
      }
      default:
    }
  });
  page.addEventListener('input', e => {
    if (e.target.id !== 'edGain') return;
    s.gain = Number(e.target.value);
    body.querySelector('#edGainV').textContent = `${((s.gain - 48) / 2).toFixed(1)} dB`;
    if (player) player.gn.gain.value = Math.pow(10, (s.gain - 48) / 40);
    deps.save();
  });

  // animate the playhead, keep the canvas sized
  let raf = 0;
  let lastW = 0;
  const tick = () => {
    if (!cv.isConnected) return;
    const w = cv.getBoundingClientRect().width;
    if (w !== lastW) { lastW = w; size(); draw(); } else if (player) draw();
    raf = requestAnimationFrame(tick);
  };
  deps.setOnClose(() => { cancelAnimationFrame(raf); stop(); deps.onDone && deps.onDone(); });
  renderPage();
  size(); draw(); renderTransport();
  raf = requestAnimationFrame(tick);
}
