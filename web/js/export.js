// Export to an Octatrack project: WAVs (44.1 kHz / 16-bit) + .ot files + project.work,
// markers.work, bank01-16.work, arr01-08.work, packed into a ZIP.
import init, { build_octatrack_project } from '../pkg/ot_bridge.js';
import { MAX_SLOTS } from './model.js';

let wasmReady;
function wasm() {
  if (!wasmReady) { wasmReady = init(); wasmReady.catch(() => { wasmReady = null; }); } // failed download: retry next time
  return wasmReady;
}

export function otName(name) {
  const s = (name || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '_').slice(0, 24);
  return s || 'OCTATRICK';
}

function fileBase(name) {
  return (name || 'sample').toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 40) || 'sample';
}

// ---- WAV ----
export function encodeWav(channels, sampleRate = 44100) {
  const n = channels[0].length, ch = channels.length;
  const dataLen = n * ch * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * ch * 2, true);
  v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, dataLen, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

// ---- ZIP (store only) ----
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(d) {
  let c = 0xffffffff;
  for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const [path, data] of files) {
    const name = enc.encode(path);
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0, true); h.setUint16(8, 0, true);
    h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    c.setUint16(8, 0, true); c.setUint16(10, 0, true); c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}

// ---- project -> Octatrack ----
export async function buildExport(project, loadChannels) {
  await wasm();
  const dir = otName(project.name);
  // Recorder buffers (index 128..135) used by tracks or sample locks are exported as extra
  // sample slots, because the Octatrack does not keep recorder buffers in a project.
  const recUsed = new Set();
  for (const b of project.banks) if (b) {
    for (const part of b.parts) for (const t of part.tracks) {
      if (t.sample >= 128 && (t.machine === 'flex' || t.machine === 'static')) recUsed.add(t.sample - 128);
    }
    for (const p of b.patterns) for (const tr of p.tracks) for (const st of Object.values(tr.steps)) {
      if (st.locks && st.locks.slot >= 128) recUsed.add(st.locks.slot - 128);
    }
  }
  const recBufs = (project.rec || []).map((r, n) => (r && recUsed.has(n) ? { ...r, name: `${project.name} R${n + 1}`, recIndex: n } : null)).filter(Boolean);
  const all = [...project.samples, ...recBufs];
  if (all.length > MAX_SLOTS) throw new Error(`Max ${MAX_SLOTS} samples (Flex slots) — used recorder buffers count too.`);
  const recMap = new Map(recBufs.map((r, k) => [128 + r.recIndex, project.samples.length + k]));
  // static machines can't play recorder buffers: an unsaved, empty buffer falls back to slot 1
  const mapSlot = (v, isStatic) => (v < 128 ? v : recMap.has(v) ? recMap.get(v) : isStatic ? 0 : v);

  const files = [];
  const used = new Set();
  const slots = [];
  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    let base = fileBase(s.name), n = 2;
    while (used.has(base)) base = `${fileBase(s.name)}_${n++}`;
    used.add(base);
    const channels = await loadChannels(s.id);
    if (!channels) throw new Error(`The audio of sample ${i + 1} (${s.name}) is missing on this phone. Delete or replace it, then export again.`);
    files.push([`AUDIO/${dir}/${base}.wav`, encodeWav(channels)]);
    slots.push({
      slot: i + 1,
      path: `../AUDIO/${dir}/${base}.wav`,
      frames: channels[0].length,
      slices: (s.slices || []).map(sl => sl.map(Math.round)),
      trim: s.trim ? s.trim.map(Math.round) : null,
      loop_pt: s.loopPt !== undefined ? Math.round(s.loopPt) : null,
      loop_mode: s.loopMode || 0,
      tstr: s.tstr || 0,
      quant: s.quant ?? 255,
      gain: s.gain ?? 48,
      bpm: s.bpm || null,
    });
  }

  const machineId = { static: 0, flex: 1, thru: 2, neighbor: 3, pickup: 4 };
  const banks = [];
  project.banks.forEach((bank, index) => {
    if (!bank) return;
    banks.push({
      index,
      parts: bank.parts.map(part => ({
        scene_a: part.sceneA,
        scene_b: part.sceneB,
        scenes: part.scenes.map(sc => ({ tracks: sc.tracks, xlv: sc.xlv })),
        tracks: part.tracks.map(t => ({
          machine: machineId[t.machine],
          slot: t.sample < 0 ? 0 : mapSlot(t.sample, t.machine === 'static'),
          rec_src: recSrc(t.rec),
          rec_proc: t.rec ? [t.rec.fin, t.rec.fout, 0, t.rec.qrec, t.rec.qpl, 0] : [0, 0, 0, 255, 255, 0],
          slice: !!t.sliceMode,
          len_mode: t.lenMode || 0,
          loop_setup: t.loop ?? 1, rate_setup: t.rateMode || 0, tstr: t.tstr ?? 1, tsns: t.tsns ?? 64,
          amp_setup: t.ampSetup || [1, 1, 0, 0, 0],
          flex: t.mp.flex, static_m: t.mp.static, thru: t.mp.thru, pickup: t.mp.pickup,
          v: t.v,
          fx1: t.fx1, fx2: t.fx2, fx1_setup: t.fx1Setup, fx2_setup: t.fx2Setup,
          lfo_pmtr: t.lfo.map(l => l.pmtr), lfo_wave: t.lfo.map(l => l.wave),
          lfo_mult: t.lfo.map(l => l.mult), lfo_trig: t.lfo.map(l => l.trig),
          level: t.level,
        })),
      })),
      patterns: bank.patterns.map(p => ({
        length: p.length, part: p.part, scale_mode: p.scaleMode, scale: p.scale, swing: p.swing,
        tracks: p.tracks.map(tr => ({
          len: tr.len, scale: tr.scale,
          steps: Object.entries(tr.steps).map(([i, st]) => ({
            i: Number(i), kind: st.kind, cond: st.cond || 0, locks: fixLocks(st.locks || {}, mapSlot),
            micro: st.micro || 0, count: st.count || 1, slide: !!st.slide,
          })),
        })),
      })),
    });
  });
  const input = { name: dir, bpm: project.bpm, slots, banks };

  const out = build_octatrack_project(JSON.stringify(input));
  for (const [path, bytes] of out) files.push([path, bytes]);
  files.push([`${dir}_README.txt`, new TextEncoder().encode(readme(dir, project))]);
  return { dir, blob: zip(files), count: files.length };
}

// Recorder setup 1 [INAB, INCD, RLEN, TRIG, SRC3, LOOP]. SRC3: 0 off, 1..8 T1..T8, 9 MAIN
// (our reading of the format; INPUT records inputs A+B and C+D).
function recSrc(r) {
  if (!r) return [1, 1, 64, 0, 0, 1];
  const input = r.src === 'in';
  const src3 = input ? 0 : r.src === 'main' ? 9 : Number(r.src) + 1;
  return [input ? 1 : 0, input ? 1 : 0, r.rlen, r.trig, src3, r.loop ? 1 : 0];
}

function fixLocks(locks, mapSlot) {
  if (locks.slot === undefined || locks.slot < 128) return locks;
  return { ...locks, slot: mapSlot(locks.slot, false) };
}

function readme(dir, p) {
  return [
    `Octatrick export: ${dir}  (${p.bpm} BPM)`,
    '',
    'HOW TO LOAD ON THE OCTATRACK',
    '1. Connect the Octatrack via USB (PROJECT > SYSTEM > USB DISK MODE) or put the CF card in a reader.',
    '2. Open a Set folder on the card (e.g. the folder that already holds an AUDIO folder and your projects).',
    `3. Copy BOTH the folder "${dir}" and the folder "AUDIO/${dir}" into that Set folder`,
    '   (merge with the existing AUDIO folder, do not replace it).',
    `4. Eject, then on the Octatrack: PROJECT > LOAD PROJECT > ${dir}.`,
    '',
    'WHAT IS INSIDE',
    '- Banks A-P (every bank you used), each with Parts 1-4 and patterns 01-16',
    '- Patterns: trigs, lock trigs, trig conditions, parameter locks, sample locks, micro timing,',
    '  trig counts, slide trigs, swing, length/scale (normal or per-track mode), part assignment',
    '- Parts: machines (Flex/Static/Thru/Neighbor), all SRC/AMP/LFO/FX1/FX2 values, FX types,',
    '  LFO setup (destination, wave, multiplier, trig mode), track levels, 16 scenes + XLV',
    '- Flex and Static sample slots 1..N with slice markers (markers.work) and .ot files',
    '- Recording setup per track (source, RLEN, TRIG, LOOP, QREC, QPL, FIN, FOUT). Recorder buffers',
    '  that tracks play are exported as normal sample slots after your samples. Recorder trigs are',
    '  not exported (their format is not known yet) - place them again on the Octatrack.',
    '',
    'Note: Octatrick previews sounds with its own engine, so filter/envelope settings will sound',
    'close to, but not identical with, the Octatrack. Keep a backup of your CF card before copying.',
    '',
  ].join('\r\n');
}
