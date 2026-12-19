// Emulator worker: owns the wasm core, paces frames, hands finished frames to the page,
// streams audio to the AudioWorklet over a MessagePort, and persists the cartridge save and
// savestates to IndexedDB itself, so none of this can stall the page's controls (and none of
// it depends on the page staying responsive).

import * as db from './db.js';

const FRAME_MS = 1000 / 59.8261; // DS refresh rate
const SAVE_QUIET_MS = 300; // flush the save this long after the game stops writing...
const SAVE_MAX_MS = 1500; // ...or at most this long after the first unflushed write

let module; // compiled once; a fresh instance per game frees the previous game's memory
let x = null; // current instance exports
let panic = '';
let game = null; // { id, coreVersion }
let img = [], audioPort = null;
// Two frame buffers ping-pong between worker and page. Each is sent to the page and comes back
// once drawn; if both are out (the page is busy), the frame isn't shown. Memory stays bounded.
// (Drawing from here into canvases transferred with transferControlToOffscreen crashed
// WebKit's web process when the canvases were resized, e.g. on rotation: seen in WebKit 26.6.)
const FRAME_BYTES = 256 * 384 * 4;
const frameBufs = [new ArrayBuffer(FRAME_BYTES), new ArrayBuffer(FRAME_BYTES)];
let running = false, fast = 1, timer = 0, next = 0, runId = 0;
// Held keys and touch, plus presses and touch made since the last frame: a tap whose press and
// release both arrive between two frames still reaches the game for one frame.
let keys = 0, touch = -1, pressed = 0, tapped = -1;
// Frames run back to back for at most this long before the worker reads its messages (input,
// menu). Before, a batch was up to 4 × fast frames: 50-150 ms of lag when fast-forwarding a
// demanding game.
const BATCH_MS = 8;
// Continues the loop at once when frames are due. setTimeout(0) waits about 4 ms in a WebKit
// worker once chained, which would cost fast-forward a third of its speed.
const soon = new MessageChannel();
soon.port1.onmessage = (e) => { if (e.data === runId) loop(); };
let firstDirty = 0, lastDirty = 0, saving = Promise.resolve();
// Generation of the save in memory: one more for every write attempt. Stored with the save and
// with the resume point, so a resume point can tell whether its save ever reached the saves store.
let saveGen = 0;
let tzOffsetMs = 0, tzCheckedAt = 0;
let stats = { frames: 0, busyMs: 0, since: 0 };

const post = (m, t) => postMessage(m, t);

const modReady = (async () => {
  const url = './neutro_core.wasm';
  try {
    module = await WebAssembly.compileStreaming(fetch(url));
  } catch {
    module = await WebAssembly.compile(await (await fetch(url)).arrayBuffer());
  }
})();

function instantiate() {
  const inst = new WebAssembly.Instance(module, {
    env: { nx_panic: (p, l) => { panic = new TextDecoder().decode(new Uint8Array(inst.exports.memory.buffer, p, l).slice()); } },
  });
  inst.exports.nx_init();
  return inst.exports;
}

const mem = () => x.memory.buffer;

function copyIn(bytes) {
  if (!bytes?.length) return [0, 0];
  const p = x.nx_alloc(bytes.length);
  new Uint8Array(mem(), p, bytes.length).set(bytes);
  return [p, bytes.length];
}

function localSeconds() {
  const now = Date.now();
  if (now - tzCheckedAt > 60_000) { tzOffsetMs = new Date().getTimezoneOffset() * 60_000; tzCheckedAt = now; }
  return (now - tzOffsetMs) / 1000;
}

async function load({ id, saveType, resume, bios, code }) {
  await modReady;
  stop();
  game = null;
  x = null; // drop the old instance before allocating the new one
  const meta = await db.get('games', id);
  const size = meta?.size;
  if (!size || !(await db.get('roms', [id, 0]))) throw new Error('The game file is missing. Add it again from the library.');
  await db.backupSave(id, 'start');
  let save = await db.get('saves', id);
  // Each pause writes the save, then the resume point. If that save write failed, the resume
  // point carries a newer save than the stored one (a higher generation) and is the only copy of
  // that progress: store its save, so it isn't discarded as stale below.
  const st = resume ? await db.get('states', [id, 0]) : null;
  if (st?.gen > (save?.gen ?? 0)) {
    save = { ...save, data: embeddedSave(st.data).slice(), updatedAt: st.createdAt, gen: st.gen };
    await db.put('saves', save, id);
  }
  saveGen = save?.gen ?? 0;

  x = instantiate();
  const ptr = x.nx_rom_alloc(size);
  if (!ptr) throw new Error('Not enough memory for this game.');
  // Copy the stored chunks straight into wasm memory (no second full-size copy).
  for (let i = 0, off = 0; off < size; i++, off += db.ROM_CHUNK) {
    const part = await db.get('roms', [id, i]);
    if (!part) throw new Error('The stored game file is incomplete. Remove it and add it again.');
    new Uint8Array(mem(), ptr + off, part.length).set(part);
  }
  const s = copyIn(save?.data);
  const b7 = copyIn(bios?.bios7), b9 = copyIn(bios?.bios9), fw = copyIn(bios?.firmware);
  const err = x.nx_load(s[0], s[1], saveType ?? -1, b7[0], b7[1], b9[0], b9[1], fw[0], fw[1]);
  if (err) {
    x = null;
    throw Object.assign(new Error(['', 'This file isn’t a valid DS game image.', 'NEEDS_BIOS', 'The firmware file isn’t valid.'][err] || `Load error ${err}`), { code: err });
  }
  game = { id, coreVersion: self.CORE_VERSION };
  x.nx_set_clock(localSeconds());
  const clock = await db.get('kv', `clock:${id}`);
  if (clock) x.nx_set_clock_offset(clock);

  // The resume point embeds the save from when it was made. If the game saved again after
  // that (and the app was then killed before the next pause), resuming would bring the older
  // save back, so only resume when the two match byte for byte; otherwise cold-boot.
  // An IR cartridge's (game code "I…") resume point from before its save commands reached the
  // chip (no `ir` mark, see saveState) holds a game that already failed its save check: Black 2
  // stops on "The save data could not be accessed". Cold-boot those too. The save is unaffected.
  const irBefore = !!st && (code & 0xff) === 0x49 && !st.ir;
  let resumed = false;
  if (st) {
    if (!irBefore && stateSaveMatches(st.data, save?.data)) resumed = loadStateBytes(st.data);
    if (!resumed) {
      await db.del('states', [id, 0]);
      return { ...(await load({ id, saveType, resume: false, bios, code })), irBefore };
    }
  }
  // Save chip log for IR cartridges (see core/src/spi_log.rs): exported from the game's options.
  // ponytail: diagnostic until Black 2's save is confirmed working on a phone; remove after.
  if ((code & 0xff) === 0x49) {
    x.nx_spi_log_start();
    const name = String.fromCharCode(...[0, 8, 16, 24].map((s) => (code >>> s) & 0xff));
    game.logHead = `Neutroemu save chip log v1\ngame code ${name}, app ${self.CORE_VERSION}, ${resumed ? 'resumed from the resume point' : 'cold boot'}, ${new Date().toISOString()}\n`;
  }
  setupScreens();
  draw();
  return { saveType: x.nx_save_type(), dbType: x.nx_db_lookup(code >>> 0), resumed };
}

function setupScreens() {
  img = [0, 1].map((i) => new ImageData(new Uint8ClampedArray(mem(), x.nx_framebuffer() + i * 256 * 192 * 4, 256 * 192 * 4), 256, 192));
}

// The framebuffer views, re-created when wasm memory has grown (which detaches the old ones).
function screens() {
  if (img[0]?.data.buffer !== mem() || img[0].data.byteLength === 0) setupScreens();
  return img;
}

function draw() {
  const buf = frameBufs.pop();
  if (!buf) return;
  new Uint8Array(buf).set(new Uint8Array(mem(), x.nx_framebuffer(), FRAME_BYTES));
  post({ type: 'frame', buf }, [buf]);
}

function frame() {
  const t = performance.now();
  x.nx_set_input(keys | pressed, touch >= 0 ? touch : tapped);
  pressed = 0;
  tapped = -1;
  if (x.nx_run_frame()) post({ type: 'shutdown' });
  const n = x.nx_audio_len();
  if (n && fast === 1 && audioPort) {
    const a = new Int16Array(mem(), x.nx_audio_ptr(), n).slice();
    audioPort.postMessage(a, [a.buffer]);
  }
  x.nx_audio_clear();
  if (x.nx_save_take_dirty()) {
    lastDirty = t;
    firstDirty ||= t;
  }
  stats.frames++;
  stats.busyMs += performance.now() - t;
}

function loop() {
  timer = 0;
  if (!running || !x) return;
  const now = performance.now();
  if (now - next > 200) next = now; // stalled or just resumed: don't try to catch up
  let ran = 0;
  try {
    x.nx_set_clock(localSeconds());
    while (now >= next && performance.now() - now < BATCH_MS) {
      frame();
      ran++;
      next += FRAME_MS / fast;
    }
    if (ran) draw();
  } catch (e) {
    return crashed(e);
  }
  if (firstDirty && (now - lastDirty > SAVE_QUIET_MS || now - firstDirty > SAVE_MAX_MS)) flushSave();
  if (now - stats.since > 1000) {
    if (stats.since) post({ type: 'stats', fps: (stats.frames * 1000) / (now - stats.since), busy: stats.busyMs / Math.max(1, stats.frames) });
    stats = { frames: 0, busyMs: 0, since: now };
  }
  const wait = next - performance.now();
  if (wait > 0) timer = setTimeout(loop, wait);
  else soon.port2.postMessage(runId);
}

function start() {
  if (!x || running) return;
  running = true;
  next = performance.now();
  pressed = 0; // anything latched while stopped is stale
  tapped = -1;
  stats = { frames: 0, busyMs: 0, since: 0 };
  loop();
}

function stop() {
  running = false;
  runId++; // drops a continuation already posted to `soon`
  clearTimeout(timer);
  timer = 0;
}

// Writes the cartridge save if the game changed it. Chained so writes never reorder.
function flushSave() {
  if (!x || !game) return saving;
  if (x.nx_save_take_dirty()) firstDirty ||= 1;
  if (!firstDirty) return saving;
  firstDirty = 0;
  const len = x.nx_save_len();
  if (!len) return saving;
  const data = new Uint8Array(mem(), x.nx_save_ptr(), len).slice();
  const id = game.id, saveType = x.nx_save_type(), gen = ++saveGen;
  saving = saving.then(() => db.put('saves', { data, updatedAt: Date.now(), saveType, gen }, id))
    .then(() => post({ type: 'saved', id, at: Date.now() }))
    .catch((e) => post({ type: 'error', message: `Couldn’t write the save: ${e.message}` }));
  return saving;
}

// Savestate layout (core/src/lib.rs): [u32 LE save length][save bytes][Dust state].
const embeddedSave = (state) => state.subarray(4, 4 + new DataView(state.buffer, state.byteOffset, 4).getUint32(0, true));
const stateSaveMatches = (state, save = new Uint8Array(0)) => db.sameBytes(embeddedSave(state), save);

function stateBytes() {
  const len = x.nx_state_save();
  if (!len) throw new Error('The emulator couldn’t create a savestate.');
  return new Uint8Array(mem(), x.nx_state_ptr(), len).slice();
}

function loadStateBytes(data) {
  const [p, n] = copyIn(data);
  try {
    if (!x.nx_state_load(p, n)) return false;
  } catch {
    return false;
  }
  firstDirty = 1; // the state carries its own copy of the save: persist it
  return true;
}

async function thumbnail() {
  const c = new OffscreenCanvas(256, 192);
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(screens()[0].data), 256, 192), 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

async function saveState(slot) {
  const data = stateBytes();
  const thumb = slot ? await thumbnail() : null;
  // No frames run between a pause's save write and this, so the state holds generation saveGen.
  // `ir`: made by a core that routes IR cartridges' save commands (see load).
  await db.put('states', { data, thumb, createdAt: Date.now(), coreVersion: game.coreVersion, gen: saveGen, ir: true }, [game.id, slot]);
  await db.put('kv', x.nx_clock_offset(), `clock:${game.id}`);
  if (game.logHead) {
    const n = x.nx_spi_log_text();
    await db.put('kv', game.logHead + new TextDecoder().decode(new Uint8Array(mem(), x.nx_state_ptr(), n)), `spilog:${game.id}`);
  }
}

async function crashed(e) {
  stop();
  try { firstDirty = 1; await flushSave(); } catch {}
  const message = panic || String(e?.message || e);
  x = null;
  game = null;
  post({ type: 'crash', message });
}

const handlers = {
  async init({ version }) {
    self.CORE_VERSION = version;
    await modReady;
  },
  frameBack({ buf }) { frameBufs.push(buf); },
  audio({ port }) { audioPort = port; },
  async load(m) { return load(m); },
  run({ on }) { on ? start() : stop(); },
  input(m) {
    pressed |= m.keys & ~keys;
    if (m.touch >= 0) tapped = m.touch;
    keys = m.keys;
    touch = m.touch;
  },
  speed({ mult }) { fast = mult; next = performance.now(); },
  lid({ closed }) { x?.nx_set_lid(closed ? 1 : 0); },
  mic({ on }) { x?.nx_set_mic(on ? 1 : 0); },
  // Pause point: write the save, then the automatic resume state. Called when the app is
  // hidden, locked or interrupted, and when leaving a game.
  async suspend() {
    stop();
    if (!x || !game) return;
    firstDirty = 1; // always write the save with the resume point, so they match (see load)
    await flushSave();
    await saveState(0);
  },
  async flush() { await flushSave(); },
  async saveState({ slot }) {
    await saveState(slot);
  },
  async loadState({ slot }) {
    const st = await db.get('states', [game.id, slot]);
    if (!st) throw new Error('That slot is empty.');
    await flushSave();
    await db.backupSave(game.id, 'before loading a savestate');
    if (!loadStateBytes(st.data)) throw new Error('This savestate is from an incompatible version of the emulator and can’t be loaded.');
    await flushSave();
    draw();
  },
  async screenshot() {
    if (!x) throw new Error('No game is running.');
    const [a, b] = screens();
    return { top: new Uint8ClampedArray(a.data), bottom: new Uint8ClampedArray(b.data) };
  },
  async exit() {
    await handlers.suspend();
    x = null;
    game = null;
  },
  clockOffset() { return x ? x.nx_clock_offset() : 0; },
  async setClockOffset({ secs }) { x?.nx_set_clock_offset(secs); if (game) await db.put('kv', secs, `clock:${game.id}`); },
};

// Requests carry an `rid`; the reply echoes it with `result` or `error`.
// Messages are handled one at a time, in order: the page doesn't wait for a pause to be written
// before showing the menu, so whatever is chosen there (resume, savestates, exit) must queue
// behind that write. Returned frame buffers skip the queue: they never affect the game.
let queue = Promise.resolve();
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'frameBack') return handlers.frameBack(m);
  queue = queue.then(async () => {
    try {
      const result = await handlers[m.type](m);
      if (m.rid) post({ rid: m.rid, result });
    } catch (err) {
      if (m.rid) post({ rid: m.rid, error: err.message, code: err.code });
      else post({ type: 'error', message: err.message });
    }
  });
};
