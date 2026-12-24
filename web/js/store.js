// IndexedDB persistence: the project JSON and the raw sample data (Float32 channels at 44.1 kHz),
// plus the sample library (kept across projects): metadata in 'lib', original file bytes in 'libdata'.
const DB = 'octatrick';
let dbp;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 2);
      r.onupgradeneeded = () => {
        const names = r.result.objectStoreNames;
        for (const n of ['kv', 'audio', 'lib', 'libdata']) if (!names.contains(n)) r.result.createObjectStore(n);
      };
      r.onsuccess = () => {
        // iOS can drop the connection while the app is in the background: open a new one next time
        r.result.onclose = () => { dbp = null; };
        res(r.result);
      };
      r.onerror = () => rej(r.error);
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}

async function txOnce(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Phone storage is full')); // e.g. quota exceeded
  });
}
async function tx(store, mode, fn) {
  try { return await txOnce(store, mode, fn); } catch (e) {
    if (!e || !['InvalidStateError', 'UnknownError'].includes(e.name)) throw e;
    dbp = null; // lost connection: reopen and try once more
    return txOnce(store, mode, fn);
  }
}

// ---- projects: 'project:<id>' holds the data, 'meta:<id>' the line shown in the project list ----
const metaOf = p => ({ id: p.id, name: p.name, bpm: p.bpm, samples: p.samples.length, changed: p.changed || 0, fin: p.fin ? p.fin.status : null });
const all = prefix => IDBKeyRange.bound(prefix, prefix + '\uffff');
export const currentId = () => tx('kv', 'readonly', s => s.get('current'));
export const setCurrent = id => tx('kv', 'readwrite', s => s.put(id, 'current'));
export const listProjects = async () => (await tx('kv', 'readonly', s => s.getAll(all('meta:')))).sort((a, b) => b.changed - a.changed);
export const loadProject = id => tx('kv', 'readonly', s => s.get('project:' + id));
export const saveProject = p => tx('kv', 'readwrite', s => { s.put(metaOf(p), 'meta:' + p.id); return s.put(p, 'project:' + p.id); });
export const deleteProject = id => tx('kv', 'readwrite', s => { s.delete('meta:' + id); return s.delete('project:' + id); });
// the single project of builds up to v13 (left in place as a fallback copy)
export const loadLegacy = () => tx('kv', 'readonly', s => s.get('project'));

// Delete audio that no stored project uses any more (duplicated projects share their audio).
export async function releaseAudio(ids) {
  const used = new Set();
  for (const p of await tx('kv', 'readonly', s => s.getAll(all('project:')))) {
    if (!Array.isArray(p.samples)) return; // can't tell what it uses: keep everything
    for (const x of [...p.samples, ...(p.rec || [])]) if (x) used.add(x.id);
  }
  for (const id of ids) if (!used.has(id)) await deleteAudio(id);
}
export const loadAudio = id => tx('audio', 'readonly', s => s.get(id));
export const saveAudio = (id, channels) => tx('audio', 'readwrite', s => s.put(channels, id));
export const deleteAudio = id => tx('audio', 'readwrite', s => s.delete(id));

// ---- sample library ----
export const libList = () => tx('lib', 'readonly', s => s.getAll());
export const libGetData = id => tx('libdata', 'readonly', s => s.get(id));
export const libUpdate = meta => tx('lib', 'readwrite', s => s.put(meta, meta.id));
export async function libPut(meta, bytes) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(['lib', 'libdata'], 'readwrite');
    t.objectStore('libdata').put(bytes, meta.id);
    t.objectStore('lib').put(meta, meta.id);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Storage full'));
  });
}
export async function libDelete(id) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(['lib', 'libdata'], 'readwrite');
    t.objectStore('lib').delete(id);
    t.objectStore('libdata').delete(id);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}
export const libFoldersGet = () => tx('kv', 'readonly', s => s.get('libFolders'));
export const libFoldersPut = list => tx('kv', 'readwrite', s => s.put(list, 'libFolders'));
