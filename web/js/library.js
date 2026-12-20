// Sample library: a collection of samples kept on the phone across projects.
// Stores the original file bytes (small, lossless for WAV) plus metadata with a mini waveform.
// Import single files, whole folders or ZIP sample packs; prelisten instantly; add to a project.
import * as store from './store.js';
import { factoryKit, SR } from './kit.js';
import { decodeTo44k } from './importer.js';

export const AUDIO_EXT = /\.(wav|wave|aif|aiff|aifc|mp3|m4a|aac|flac|ogg|oga|opus|caf|webm)$/i;
const PEAKS = 48;

const uid = () => 'lib_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const baseName = n => n.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');

// ---------- factory kit (virtual, generated on demand) ----------
let factory = null;
function factoryItems() {
  if (!factory) {
    factory = factoryKit().map(k => ({
      id: 'factory:' + k.name, name: k.name, folder: 'Factory', path: '', factory: true,
      dur: k.data.length / SR, ch: 1, peaks: peaksOf([k.data]), data: k.data, slices: k.slices,
    }));
  }
  return factory;
}

export function peaksOf(channels) {
  const d = channels[0];
  const step = Math.max(1, Math.floor(d.length / PEAKS));
  const out = [];
  for (let b = 0; b < PEAKS; b++) {
    let m = 0;
    for (let i = b * step, e = Math.min(d.length, (b + 1) * step); i < e; i += 4) {
      for (const c of channels) { const v = Math.abs(c[i]); if (v > m) m = v; }
    }
    out.push(Math.round(Math.min(1, m) * 100) / 100);
  }
  return out;
}

// ---------- listing ----------
let cache = null;
export async function list() {
  if (!cache) {
    const user = (await store.libList()) || [];
    user.sort((a, b) => (a.folder + '/' + a.path + a.name).localeCompare(b.folder + '/' + b.path + b.name, undefined, { numeric: true }));
    cache = user;
  }
  return [...factoryItems(), ...cache];
}

// ---------- folder tree ----------
// A sample's folder is its full path "Pack/Drums/Kicks" (stored as folder = "Pack", path = "Drums/Kicks").
export const fullPath = m => (m.path ? `${m.folder}/${m.path}` : m.folder);
const splitPath = p => p.split('/').map(x => x.trim()).filter(Boolean);
export const cleanPath = p => splitPath(String(p).replace(/\\/g, '/')).join('/');
function setPath(m, p) {
  const parts = splitPath(p);
  m.folder = parts.shift() || 'Imported';
  m.path = parts.join('/');
}
export const isUnder = (p, base) => !base || p === base || p.startsWith(base + '/');

// Empty folders (created by the user) are remembered separately
let extraDirs = null;
async function dirs() {
  if (!extraDirs) extraDirs = (await store.libFoldersGet()) || [];
  return extraDirs;
}
async function saveDirs(list) {
  extraDirs = [...new Set(list)].sort();
  await store.libFoldersPut(extraDirs);
}

// All folder paths (incl. parents of every sample folder and the empty ones)
export async function allFolders(items) {
  const set = new Set();
  const add = p => { const parts = splitPath(p); for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/')); };
  items.forEach(m => add(fullPath(m)));
  (await dirs()).forEach(add);
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
// Direct subfolders of base ('' = root)
export const childFolders = (all, base) => all.filter(p => {
  if (!isUnder(p, base) || p === base) return false;
  const rest = base ? p.slice(base.length + 1) : p;
  return !rest.includes('/');
});

export async function createFolder(path) {
  path = cleanPath(path);
  if (!path) return;
  await saveDirs([...(await dirs()), path]);
}
// Rename / move a folder with everything in it
export async function renameFolder(from, to) {
  to = cleanPath(to);
  if (!to || to === from || isUnder(to, from)) throw new Error('Choose a different folder name');
  await list();
  for (const m of cache) {
    const p = fullPath(m);
    if (isUnder(p, from)) { setPath(m, to + p.slice(from.length)); await store.libUpdate(strip(m)); }
  }
  await saveDirs((await dirs()).map(d => (isUnder(d, from) ? to + d.slice(from.length) : d)));
  cache = null;
}
export async function deleteFolder(path) {
  await list();
  for (const m of [...cache]) if (isUnder(fullPath(m), path)) await remove(m);
  await saveDirs((await dirs()).filter(d => !isUnder(d, path)));
}
export async function moveTo(meta, path) {
  setPath(meta, cleanPath(path));
  await store.libUpdate(strip(meta));
  cache = null;
}

export async function rename(meta, name) {
  meta.name = name;
  await store.libUpdate(strip(meta));
}
export async function remove(meta) {
  await store.libDelete(meta.id);
  cache = cache && cache.filter(m => m.id !== meta.id);
  previewCache.delete(meta.id);
}
const strip = m => { const { data, slices, factory: f, ...rest } = m; return rest; };

// ---------- import ----------
// files: File[] (from <input multiple> or <input webkitdirectory>). ZIP files are unpacked.
// base: folder path to import into ('' = top level; loose files then go to "Imported").
// Folder imports and ZIP packs keep their own folder structure below base.
// onProgress(done, total, name). Returns { added, skipped, failed: [names] }.
export async function importFiles(ctx, files, base, onProgress) {
  const place = rel => {
    const parts = [...splitPath(base || ''), ...rel];
    return { folder: parts.shift() || 'Imported', path: parts.join('/') };
  };
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const jobs = [];
  for (const f of files) {
    const rel = f.webkitRelativePath || '';
    if (/\.zip$/i.test(f.name)) {
      try {
        const entries = await unzipAudio(f);
        // a pack that wraps everything in one top folder uses that folder's name
        const tops = new Set(entries.map(e => (e.name.includes('/') ? e.name.split('/')[0] : '')));
        const wrapped = tops.size === 1 && !tops.has('');
        for (const e of entries) {
          const parts = e.name.split('/').filter(Boolean);
          parts.pop();
          const rel = wrapped ? parts : [baseName(f.name), ...parts];
          jobs.push({ name: e.name, size: e.size, ...place(rel), read: e.read });
        }
      } catch (err) { jobs.push({ name: f.name, error: err }); }
    } else if (AUDIO_EXT.test(f.name) || (f.type || '').startsWith('audio/')) {
      const parts = rel.split('/').filter(Boolean);
      parts.pop();
      jobs.push({ name: f.name, size: f.size, ...place(parts), read: () => f.arrayBuffer() });
    }
  }
  const existing = new Set(((await store.libList()) || []).map(m => `${m.folder}|${m.path}|${m.file}|${m.size}`));
  const res = { added: 0, skipped: 0, failed: [] };
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    onProgress && onProgress(i, jobs.length, j.name);
    if (j.error) { res.failed.push(j.name); continue; }
    const file = j.name.replace(/^.*\//, '');
    if (existing.has(`${j.folder}|${j.path}|${file}|${j.size}`)) { res.skipped++; continue; }
    try {
      const bytes = await j.read();
      const buf = await ctx.decodeAudioData(bytes.slice(0));
      const chans = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c));
      const meta = {
        id: uid(), name: baseName(file), file, folder: j.folder, path: j.path, size: j.size,
        dur: buf.duration, ch: chans.length, peaks: peaksOf(chans), added: Date.now(),
      };
      await store.libPut(meta, bytes);
      existing.add(`${j.folder}|${j.path}|${file}|${j.size}`);
      res.added++;
    } catch (err) {
      if (err && /quota|full/i.test(String(err.name) + String(err.message))) {
        res.failed.push(...jobs.slice(i).map(x => x.name));
        res.full = true;
        break;
      }
      res.failed.push(j.name);
    }
  }
  onProgress && onProgress(jobs.length, jobs.length, '');
  cache = null;
  return res;
}

// Save audio that is already decoded (e.g. a mic recording in the project) as WAV bytes.
export async function addDecoded(name, channels, wavBytes, folder = 'Saved from projects') {
  const meta = {
    id: uid(), name, file: name + '.wav', folder, path: '', size: wavBytes.byteLength,
    dur: channels[0].length / 44100, ch: channels.length, peaks: peaksOf(channels), added: Date.now(),
  };
  await store.libPut(meta, wavBytes);
  cache = null;
  return meta;
}

// ---------- minimal ZIP reader (stored + deflate via DecompressionStream) ----------
async function unzipAudio(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const utf8 = new TextDecoder();
  const out = [];
  for (let n = 0; n < count && dv.getUint32(p, true) === 0x02014b50; n++) {
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = utf8.decode(buf.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    const leaf = name.replace(/^.*\//, '');
    if (name.endsWith('/') || name.startsWith('__MACOSX') || leaf.startsWith('.') || !AUDIO_EXT.test(name)) continue;
    if (method !== 0 && method !== 8) continue;
    out.push({
      name, size: usize,
      read: async () => {
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const data = buf.slice(start, start + csize);
        if (method === 0) return data.buffer;
        if (typeof DecompressionStream === 'undefined') throw new Error('ZIP compression not supported by this browser');
        return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      },
    });
  }
  return out;
}

// ---------- audio for preview / project ----------
const previewCache = new Map(); // id -> AudioBuffer (small LRU)
export async function previewBuffer(ctx, meta) {
  if (previewCache.has(meta.id)) {
    const b = previewCache.get(meta.id);
    previewCache.delete(meta.id); previewCache.set(meta.id, b);
    return b;
  }
  let b;
  if (meta.factory) {
    b = ctx.createBuffer(1, meta.data.length, SR);
    b.copyToChannel(meta.data, 0);
  } else {
    const bytes = await store.libGetData(meta.id);
    if (!bytes) throw new Error('Sample data missing');
    b = await ctx.decodeAudioData(bytes.slice(0));
  }
  previewCache.set(meta.id, b);
  while (previewCache.size > 24) previewCache.delete(previewCache.keys().next().value);
  return b;
}

// Float32 channels at 44.1 kHz, ready for a project slot.
export async function channels44k(ctx, meta) {
  if (meta.factory) return { channels: [meta.data.slice()], slices: meta.slices };
  const bytes = await store.libGetData(meta.id);
  if (!bytes) throw new Error('Sample data missing');
  return { channels: await decodeTo44k(ctx, bytes) };
}

// ---------- prelisten player ----------
export class Previewer {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0.9;
    this.out.connect(dest);
    this.src = null;
    this.id = null;
  }
  play(id, buffer, loop) {
    this.stop();
    if (this.ctx.state !== 'running') this.ctx.resume();
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    s.loop = !!loop;
    s.connect(this.out);
    s.start();
    s.onended = () => { if (this.src === s) { this.src = null; this.id = null; } };
    Object.assign(this, { src: s, id, t0: this.ctx.currentTime, dur: buffer.duration });
  }
  setLoop(on) { if (this.src) this.src.loop = on; }
  stop() {
    if (this.src) { try { this.src.stop(); } catch { /* already stopped */ } this.src.disconnect(); }
    this.src = null;
    this.id = null;
  }
  // 0..1 position in the playing sample, or -1 if nothing plays
  position() {
    if (!this.src) return -1;
    const t = this.ctx.currentTime - this.t0;
    return this.src.loop ? (t % this.dur) / this.dur : Math.min(1, t / this.dur);
  }
}

export async function usage() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  const e = await navigator.storage.estimate();
  return { used: e.usage || 0, quota: e.quota || 0 };
}
