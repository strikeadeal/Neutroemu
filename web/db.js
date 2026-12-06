// Tiny promise wrapper over IndexedDB, shared by the page and the emulator worker.
//
// Stores: games (metadata), roms ([id, n] -> 8 MB chunks of the game file, as bytes: WebKit
// refuses Blobs in IndexedDB in private browsing), saves (cartridge save per game),
// backups ([id, time] -> earlier saves), states ([id, slot] -> savestates; slot 0 is the
// automatic resume point), kv (settings, BIOS/firmware files).

let dbp;
export function open() {
  return (dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('neutroemu', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('games', { keyPath: 'id' });
      db.createObjectStore('roms');
      db.createObjectStore('saves');
      db.createObjectStore('backups');
      db.createObjectStore('states');
      db.createObjectStore('kv');
    };
    req.onsuccess = () => {
      // Another tab/version upgrading the schema: let it, reopen next time.
      req.result.onversionchange = () => { req.result.close(); dbp = undefined; };
      // WebKit can drop the connection (its storage process restarted; on iOS often after time
      // in the background). Open a new one next time.
      req.result.onclose = () => { dbp = undefined; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }));
}

// Resolves when the transaction has committed (not merely when the request succeeded), so
// "saved" really means on disk.
// If the connection was lost, reconnects and retries once (every operation here is safe to repeat).
async function tx(stores, mode, fn, retry = true) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      let result;
      const r = fn(t);
      if (r) r.onsuccess = () => { result = r.result; };
      t.oncomplete = () => resolve(result);
      t.onerror = t.onabort = () => reject(t.error || r?.error || new Error('Storage error'));
    });
  } catch (e) {
    if (!retry || !['InvalidStateError', 'UnknownError'].includes(e?.name)) throw e;
    if (dbp && (await dbp.catch(() => null)) === db) dbp = undefined;
    return tx(stores, mode, fn, false);
  }
}

export const get = (store, key) => tx(store, 'readonly', (t) => t.objectStore(store).get(key));
export const put = (store, value, key) => tx(store, 'readwrite', (t) => t.objectStore(store).put(value, key));
export const del = (store, key) => tx(store, 'readwrite', (t) => t.objectStore(store).delete(key));
export const all = (store, range) => tx(store, 'readonly', (t) => t.objectStore(store).getAll(range));
export const keys = (store, range) => tx(store, 'readonly', (t) => t.objectStore(store).getAllKeys(range));

// All [id, x] compound keys for one game.
export const forGame = (id) => IDBKeyRange.bound([id], [id, []]);

export const ROM_CHUNK = 8 << 20;

// Stores a game file as byte chunks, reading one chunk at a time (never the whole file).
export async function putRom(id, file) {
  await delRom(id);
  try {
    for (let i = 0, off = 0; off < file.size; i++, off += ROM_CHUNK) {
      await put('roms', new Uint8Array(await file.slice(off, off + ROM_CHUNK).arrayBuffer()), [id, i]);
    }
  } catch (e) {
    await delRom(id).catch(() => {});
    throw e;
  }
}

export const delRom = (id) => tx('roms', 'readwrite', (t) => t.objectStore('roms').delete(forGame(id)));

const KEEP_BACKUPS = 8;

// Copies the current save of a game into its backup ring (skipped if unchanged since the
// newest backup). Called before anything that overwrites a save.
export async function backupSave(id, reason) {
  const save = await get('saves', id);
  if (!save) return;
  const ks = await keys('backups', forGame(id));
  const newest = ks.length ? await get('backups', ks[ks.length - 1]) : null;
  if (newest && sameBytes(newest.data, save.data)) return;
  await put('backups', { ...save, reason, backedUpAt: Date.now() }, [id, Date.now()]);
  for (const k of ks.slice(0, Math.max(0, ks.length + 1 - KEEP_BACKUPS))) await del('backups', k);
}

export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
