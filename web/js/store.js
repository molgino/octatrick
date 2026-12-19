// IndexedDB persistence: the project JSON and the raw sample data (Float32 channels at 44.1 kHz).
const DB = 'octatrick';
let dbp;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('kv');
        r.result.createObjectStore('audio');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
  });
}

export const loadProject = () => tx('kv', 'readonly', s => s.get('project'));
export const saveProject = p => tx('kv', 'readwrite', s => s.put(p, 'project'));
export const loadAudio = id => tx('audio', 'readonly', s => s.get(id));
export const saveAudio = (id, channels) => tx('audio', 'readwrite', s => s.put(channels, id));
export const deleteAudio = id => tx('audio', 'readwrite', s => s.delete(id));
export const clearAudio = () => tx('audio', 'readwrite', s => s.clear());
