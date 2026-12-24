// Project backup: one ZIP with the project data (octatrick-project.json) and its audio as WAV files.
// Lossless: audio that fits 16 bits is stored as 16-bit PCM, anything else as 32-bit float.
import { zip } from './export.js';

const MANIFEST = 'octatrick-project.json';
const HEAD = 44;

function encode(channels) {
  const ch = channels.length, n = channels[0].length;
  const fits = channels.every(c => { for (let i = 0; i < n; i++) { const v = c[i] * 32768; if (v !== Math.round(v) || v > 32767 || v < -32768) return false; } return true; });
  const bytes = fits ? 2 : 4;
  const len = n * ch * bytes;
  const buf = new ArrayBuffer(HEAD + len);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + len, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, fits ? 1 : 3, true); v.setUint16(22, ch, true); v.setUint32(24, 44100, true);
  v.setUint32(28, 44100 * ch * bytes, true); v.setUint16(32, ch * bytes, true); v.setUint16(34, bytes * 8, true);
  str(36, 'data'); v.setUint32(40, len, true);
  const out = fits ? new Int16Array(buf, HEAD) : new Float32Array(buf, HEAD);
  for (let c = 0; c < ch; c++) for (let i = 0, o = c; i < n; i++, o += ch) out[o] = fits ? channels[c][i] * 32768 : channels[c][i];
  return { data: new Uint8Array(buf), enc: fits ? 'i16' : 'f32' };
}

function decode(buf, a) {
  const T = a.enc === 'i16' ? Int16Array : Float32Array;
  if (!(a.ch === 1 || a.ch === 2) || !(a.frames > 0) || buf.byteLength < HEAD + a.ch * a.frames * T.BYTES_PER_ELEMENT) throw new Error('An audio file in the backup is damaged');
  const d = new T(buf, HEAD, a.ch * a.frames);
  const k = a.enc === 'i16' ? 1 / 32768 : 1;
  return Array.from({ length: a.ch }, (_, c) => {
    const o = new Float32Array(a.frames);
    for (let i = 0, j = c; i < a.frames; i++, j += a.ch) o[i] = d[j] * k;
    return o;
  });
}

const audioOf = p => [...p.samples, ...(p.rec || []).filter(Boolean)];

export async function makeBackup(project, loadAudio) {
  const audio = [], files = [];
  for (const s of audioOf(project)) {
    const ch = await loadAudio(s.id);
    if (!ch) throw new Error(`The audio of "${s.name}" is missing on this phone`);
    const { data, enc } = encode(ch);
    const file = `audio/${String(audio.length + 1).padStart(3, '0')}.wav`;
    audio.push({ id: s.id, file, ch: ch.length, frames: ch[0].length, enc });
    files.push([file, data]);
  }
  const { id, sharesAudio, ...data } = project;
  const json = new TextEncoder().encode(JSON.stringify({ octatrickBackup: 1, saved: new Date().toISOString(), project: data, audio }));
  return zip([[MANIFEST, json], ...files]);
}

// Reads entries straight from the file, so a large backup is never in memory as a whole.
async function entries(file) {
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('This is not a backup file');
  const count = tail.getUint16(e + 10, true), size = tail.getUint32(e + 12, true), at = tail.getUint32(e + 16, true);
  const bytes = new Uint8Array(await file.slice(at, at + size).arrayBuffer());
  const v = new DataView(bytes.buffer);
  const map = new Map();
  for (let n = 0, p = 0; n < count && p + 46 <= bytes.length; n++) {
    const nl = v.getUint16(p + 28, true);
    map.set(new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nl)), { method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return map;
}
async function read(file, e) {
  const h = new DataView(await file.slice(e.at, e.at + 30).arrayBuffer());
  const start = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  const part = file.slice(start, start + e.size);
  if (e.method === 0) return part.arrayBuffer();
  if (e.method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('This ZIP compression is not supported');
  return new Response(part.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer(); // re-zipped by the user
}

// → { project, audio: [{ id, load() → channels }] }
export async function openBackup(file) {
  const map = await entries(file);
  const key = [...map.keys()].find(k => k === MANIFEST || (k.endsWith('/' + MANIFEST) && !k.startsWith('__MACOSX')));
  if (!key) throw new Error('This ZIP is not an Octatrick backup (an Octatrack export can\'t be opened here)');
  const root = key.slice(0, -MANIFEST.length);
  const m = JSON.parse(new TextDecoder().decode(await read(file, map.get(key))));
  if (m.octatrickBackup !== 1 || !m.project || !Array.isArray(m.audio)) throw new Error('This backup was made by a newer version of Octatrick');
  return {
    project: m.project,
    audio: m.audio.map(a => ({
      id: a.id,
      load: async () => {
        const e = map.get(root + a.file);
        if (!e) throw new Error('An audio file is missing in the backup');
        return decode(await read(file, e), a);
      },
    })),
  };
}
