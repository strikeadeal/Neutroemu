// Page logic: library, game lifecycle, input, audio, menus, backups, updates.
// The emulator itself runs in emu-worker.js; nothing here does heavy work, so the controls
// stay responsive while a game loads, compiles or saves.

import * as db from './db.js';
import { inspect, SAVE_TYPES, normaliseSave } from './rom.js';
import { computeInput, regionAt, KEY, KEYBOARD, gamepadKeys, DEFAULT_PAD } from './input.js';
import { computeLayout } from './layout.js';

const VERSION = '__VERSION__'; // stamped by scripts/build.sh
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app'), player = $('#player'), library = $('#library');
const topCanvas = $('#top'), bottomCanvas = $('#bottom');
const ctl = Object.fromEntries([...document.querySelectorAll('.ctl')].map((el) => [el.dataset.name, el]));

// ------------------------------------------------------------------------------- helpers

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

const fmtDate = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtSize = (n) => (n >= 1 << 20 ? `${Math.round(n / (1 << 20))} MB` : `${Math.round(n / 1024)} KB`);

// Bottom sheet built on <dialog>. `onClose` runs once when it closes by any means.
const sheet = $('#sheet'), sheetBody = $('.sheet-body', sheet);
let onSheetClose = null;
function openSheet(title, parts, onClose = null) {
  const prev = onSheetClose;
  onSheetClose = null;
  if (sheet.open && prev && !onClose) onClose = prev; // navigating within a sheet keeps the outer callback
  sheetBody.replaceChildren(h('h2', {}, title), ...parts);
  onSheetClose = onClose;
  if (!sheet.open) sheet.showModal();
  // The sheet, not its first row, takes focus: iOS drew the focus ring on Resume as if chosen.
  // Tab and a keyboard still reach every row.
  sheet.focus();
  sheet.scrollTop = 0;
}
const closeSheet = () => sheet.open && sheet.close();
sheet.addEventListener('close', () => { const f = onSheetClose; onSheetClose = null; applyLayout(); f?.(); });
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });

const group = (...rows) => h('div', { class: 'group' }, ...rows);
const row = (label, sub, onclick, extra = {}) =>
  h('button', { class: `row${extra.danger ? ' danger' : ''}`, onclick }, extra.img || null,
    h('span', { class: 'grow' }, label, sub ? h('small', {}, sub) : null), extra.right || null);
function toggleRow(label, sub, value, set) {
  const sw = h('span', { class: `switch${value ? ' on' : ''}`, role: 'switch', 'aria-checked': String(!!value) });
  return row(label, sub, () => { value = !value; sw.classList.toggle('on', value); sw.setAttribute('aria-checked', String(value)); set(value); }, { right: sw });
}

// Opens the system file picker. Must be called from a tap handler.
function pickFile() {
  return new Promise((resolve) => {
    const input = $('#pick-file');
    input.value = '';
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

// iOS only lets the share sheet open straight from a tap, so files are prepared first and
// then offered with a button. `onSaved` runs only once the file has been handed over.
function offerFile(blob, name, title, note, onSaved) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  openSheet(title, [
    note ? h('p', {}, note) : null,
    group(row('Save to Files or share…', name, async () => {
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); onSaved?.(); closeSheet(); return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      const a = h('a', { href: URL.createObjectURL(file), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      onSaved?.();
      closeSheet();
    })),
  ]);
}

const b64 = {
  enc(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); },
  dec(s) { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; },
};

// ------------------------------------------------------------------------------- settings

const DEFAULTS = {
  opacity: 0.55, landscape: 'wide', swap: false, smooth: false, ignoreSilent: false,
  ffMult: 3, showStats: false, pad: DEFAULT_PAD, lastBackupAt: 0,
};
let settings = { ...DEFAULTS };
function setSetting(k, v) {
  settings[k] = v;
  db.put('kv', settings, 'settings');
  applySettings();
}
function applySettings() {
  app.style.setProperty('--ctl-opacity', settings.opacity);
  player.classList.toggle('smooth', settings.smooth);
  $('#stats').hidden = !settings.showStats;
  if ('audioSession' in navigator) navigator.audioSession.type = settings.ignoreSilent ? 'playback' : 'ambient';
  applyLayout();
}

// ------------------------------------------------------------------------------- viewport

// #app is exactly the area iOS shows (CSS inset: 0), and everything is laid out inside it. In the
// installed app iOS sometimes shows the page shorter than the screen, by the status bar's height,
// until something makes it re-measure. The first version sized the app to the physical screen
// then, which put the bottom controls out of sight (seen on an iPhone). So: lay out in what's
// visible, re-measure on every event that can change it, and let the strip iOS paints below match
// the background.

function insets() {
  const cs = getComputedStyle($('#safe-probe'));
  return { t: parseFloat(cs.paddingTop) || 0, r: parseFloat(cs.paddingRight) || 0, b: parseFloat(cs.paddingBottom) || 0, l: parseFloat(cs.paddingLeft) || 0 };
}

let regions = [];
const place = (el, r) => Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });

function applyLayout() {
  app.style.setProperty('--app-h', `${app.clientHeight}px`); // caps the sheet's height
  if (player.hidden) return;
  const L = computeLayout(app.clientWidth, app.clientHeight, insets(), { mode: settings.landscape, swap: settings.swap });
  place(topCanvas, L.top);
  place(bottomCanvas, L.bottom);
  for (const [name, r] of Object.entries(L.controls)) place(ctl[name], r);
  const c = L.controls;
  // The touchscreen first: the pads respond a little past their edges, never over the screen.
  regions = [
    { name: 'touch', kind: 'screen', ...L.bottom },
    { name: 'menu', kind: 'button', ...c.menu }, { name: 'ff', kind: 'button', ...c.ff }, { name: 'mic', kind: 'hold', ...c.mic },
    ...['L', 'R', 'select', 'start'].map((n) => ({ name: n, kind: 'key', key: KEY[n.toUpperCase()], ...c[n] })),
    { name: 'dpad', kind: 'dpad', ...c.dpad }, { name: 'face', kind: 'face', ...c.face },
  ];
}

new ResizeObserver(applyLayout).observe(app); // any change in the area iOS shows
// Rotating 180° swaps the safe-area insets without a size change; iOS also reports stale sizes
// at first, hence the second look.
addEventListener('orientationchange', () => { applyLayout(); setTimeout(applyLayout, 350); });
addEventListener('pageshow', applyLayout);

// ------------------------------------------------------------------------------- worker

const worker = new Worker('./emu-worker.js', { type: 'module' });
let rid = 0;
const pending = new Map();
function call(type, data = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++rid;
    pending.set(id, { resolve, reject });
    worker.postMessage({ type, rid: id, ...data }, transfer);
  });
}
const send = (type, data = {}) => worker.postMessage({ type, ...data });

let lastStats = {}, audioStats = {};
// Frames from the worker: both screens in one buffer, drawn here, then the buffer goes back.
const topCtx = topCanvas.getContext('2d'), bottomCtx = bottomCanvas.getContext('2d');
const SCREEN = 256 * 192 * 4;
const events = {
  frame({ buf }) {
    const px = new Uint8ClampedArray(buf);
    topCtx.putImageData(new ImageData(px.subarray(0, SCREEN), 256, 192), 0, 0);
    bottomCtx.putImageData(new ImageData(px.subarray(SCREEN), 256, 192), 0, 0);
    worker.postMessage({ type: 'frameBack', buf }, [buf]);
  },
  stats(m) {
    lastStats = m;
    if (settings.showStats) {
      $('#stats').textContent = `${m.fps.toFixed(1)} fps   ${m.busy.toFixed(1)} ms/frame\n` +
        `audio ${audioStats.bufferedMs?.toFixed(0) ?? '–'} ms   underruns ${audioStats.underruns ?? '–'}`;
    }
  },
  saved() {},
  error(m) { toast(m.message, 5000); },
  shutdown() { toast('The game turned the system off.'); exitGame(); },
  crash(m) {
    playing = false;
    wake(false);
    openSheet('The emulator stopped', [
      h('p', {}, `This game hit something the emulator doesn't support (${m.message}). Your last in-game save was kept.`),
      group(
        row('Restart the game', 'From your last in-game save', () => { const g = current; closeSheet(); current = null; play(g, { fresh: true }); }),
        row('Back to the library', null, () => { closeSheet(); current = null; showLibrary(); }),
      ),
    ]);
  },
};
worker.onmessage = (e) => {
  const m = e.data;
  if (m.rid) {
    const p = pending.get(m.rid);
    pending.delete(m.rid);
    if (m.error) p.reject(Object.assign(new Error(m.error), { code: m.code }));
    else p.resolve(m.result);
  } else events[m.type]?.(m);
};
worker.onerror = (e) => toast(`Emulator failed to start: ${e.message}`, 6000);

// ------------------------------------------------------------------------------- audio

let actx = null, audioNode = null;
// Must run inside a tap handler: iOS only starts audio from a user gesture.
function ensureAudio() {
  if ('audioSession' in navigator) navigator.audioSession.type = settings.ignoreSilent ? 'playback' : 'ambient';
  if (!actx) {
    actx = new AudioContext({ latencyHint: 'interactive' });
    actx.addEventListener('statechange', () => { if (playing && actx.state !== 'running') pausePlay(true); });
    actx.audioWorklet.addModule('./audio-worklet.js').then(() => {
      audioNode = new AudioWorkletNode(actx, 'neutro-out', { numberOfInputs: 0, outputChannelCount: [2] });
      audioNode.connect(actx.destination);
      const ch = new MessageChannel();
      audioNode.port.postMessage({ port: ch.port1 }, [ch.port1]);
      worker.postMessage({ type: 'audio', port: ch.port2 }, [ch.port2]);
      audioNode.port.onmessage = (e) => { audioStats = e.data; };
    }).catch((e) => toast(`Sound unavailable: ${e.message}`));
  }
  if (actx.state !== 'running') actx.resume().catch(() => {});
}
const audioReset = () => audioNode?.port.postMessage({ cmd: 'reset' });
for (const ev of ['touchend', 'pointerup', 'keydown']) addEventListener(ev, () => { if (current && actx?.state !== 'running') ensureAudio(); }, true);

// ------------------------------------------------------------------------------- input

const pointers = new Map();
let touchKeys = 0, kbKeys = 0, padKeys = 0, touchPos = null, micHeld = false;
const sent = { keys: -1, touch: -2, mic: false };

function pushInput() {
  const keys = touchKeys | kbKeys | padKeys;
  const t = touchPos ? touchPos[0] | (touchPos[1] << 8) : -1;
  if (keys !== sent.keys || t !== sent.touch) {
    send('input', { keys, touch: t });
    if (keys !== sent.keys) showPressed(keys);
    sent.keys = keys;
    sent.touch = t;
  }
  if (micHeld !== sent.mic) {
    send('mic', { on: micHeld });
    ctl.mic.toggleAttribute('data-on', micHeld);
    sent.mic = micHeld;
  }
}

const faceEls = Object.fromEntries([...ctl.face.querySelectorAll('i')].map((i) => [i.dataset.btn, i]));
const dirEls = Object.fromEntries([...ctl.dpad.querySelectorAll('i')].map((i) => [i.dataset.dir, i]));
function showPressed(k) {
  for (const n of ['L', 'R']) ctl[n].toggleAttribute('data-on', !!(k & KEY[n]));
  ctl.select.toggleAttribute('data-on', !!(k & KEY.SELECT));
  ctl.start.toggleAttribute('data-on', !!(k & KEY.START));
  for (const b of ['a', 'b', 'x', 'y']) faceEls[b].toggleAttribute('data-on', !!(k & KEY[b.toUpperCase()]));
  for (const d of ['up', 'down', 'left', 'right']) dirEls[d].toggleAttribute('data-on', !!(k & KEY[d.toUpperCase()]));
}

function updateTouches() {
  const r = computeInput([...pointers.values()], regions);
  touchKeys = r.keys;
  touchPos = r.touch;
  micHeld = r.held.has('mic');
  pushInput();
}

function releaseAllInput() {
  pointers.clear();
  touchKeys = kbKeys = padKeys = 0;
  touchPos = null;
  micHeld = false;
  pushInput();
}

// One set of listeners on the player for the app's lifetime: layout changes only move
// elements and recompute `regions`, so controls can't end up dead after a rotation or a
// screen change. Elements themselves have pointer-events: none.
player.addEventListener('pointerdown', (e) => {
  if (!playing) return;
  e.preventDefault();
  if (lidClosed) { setLid(false); return; }
  const start = regionAt(regions, e.clientX, e.clientY);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, start });
  if (start === 'ff') toggleFastForward();
  updateTouches();
});
player.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  e.preventDefault();
  p.x = e.clientX;
  p.y = e.clientY;
  updateTouches();
});
for (const type of ['pointerup', 'pointercancel']) {
  player.addEventListener(type, (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (type === 'pointerup' && p.start === 'menu' && regionAt(regions, e.clientX, e.clientY) === 'menu') openMenu();
    updateTouches();
  });
}
player.addEventListener('contextmenu', (e) => e.preventDefault());

addEventListener('keydown', (e) => {
  if (!current || sheet.open) return;
  if (e.code === 'Escape') { playing ? openMenu() : resumePlay(); return; }
  const k = KEYBOARD[e.code];
  if (!k || !playing) return;
  e.preventDefault();
  kbKeys |= k;
  pushInput();
});
addEventListener('keyup', (e) => {
  const k = KEYBOARD[e.code];
  if (!k) return;
  kbKeys &= ~k;
  pushInput();
});

let padMenuLatch = false;
function pollPads() {
  if (!playing) return;
  let k = 0, menu = false;
  for (const gp of navigator.getGamepads?.() || []) {
    if (!gp?.connected) continue;
    k |= gamepadKeys(gp, settings.pad);
    menu ||= !!gp.buttons[16]?.pressed;
  }
  if (k !== padKeys) { padKeys = k; pushInput(); }
  if (menu && !padMenuLatch) openMenu();
  padMenuLatch = menu;
  requestAnimationFrame(pollPads);
}

let ffOn = false;
function toggleFastForward(on = !ffOn) {
  ffOn = on;
  ctl.ff.toggleAttribute('data-on', on);
  send('speed', { mult: on ? settings.ffMult : 1 });
  // Fast-forward is silent (the worker sends no audio): reset the buffer so it goes quiet at once
  // and the deliberate gap isn't counted as an underrun.
  audioReset();
}

let lidClosed = false;
function setLid(closed) {
  lidClosed = closed;
  send('lid', { closed });
  $('#lid-cover').hidden = !closed;
  releaseAllInput();
}

// ------------------------------------------------------------------------------- lifecycle

let current = null; // game record while a game is loaded
let playing = false;
let wakeLock = null;

async function wake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* not allowed right now (e.g. low power mode): the screen may dim */ }
}

function status(text) {
  const s = $('#status');
  s.hidden = !text;
  s.textContent = text || '';
}

function showLibrary() {
  player.hidden = true;
  library.hidden = false;
  renderLibrary();
  checkForUpdate();
}

async function biosFiles() {
  const [bios7, bios9, firmware] = await Promise.all(['bios7', 'bios9', 'firmware'].map((k) => db.get('kv', k)));
  return { bios7, bios9, firmware };
}

async function play(g, { fresh = false } = {}) {
  if (current) return;
  ensureAudio();
  g = (await db.get('games', g.id)) || g; // the caller's copy can predate an options change
  const bios = await biosFiles();
  if (g.encrypted && !bios.bios7) return askForBios(g);
  current = g;
  library.hidden = true;
  player.hidden = false;
  closeSheet();
  applyLayout();
  status('Loading…');
  try {
    if (fresh) await db.del('states', [g.id, 0]);
    const r = await call('load', { id: g.id, saveType: g.saveType ?? -1, resume: !fresh, bios, code: g.codeNum });
    status(null);
    await db.put('games', { ...g, lastPlayed: Date.now() });
    if (r.dbType === -2) toast('This game uses a NAND save chip, which the emulator doesn’t support yet: it won’t save in-game. Use savestates.', 8000);
    else if (r.saveType === 0 && r.dbType === -1 && g.code !== '####') toast('Saving is off: this game isn’t in the save database. Choose its save type in the game’s options.', 8000);
    if (r.resumed) toast('Resumed where you left off');
    if (r.irBefore) toast('Started from your in-game save: the resume point was made before this update fixed saving in this game.', 6000);
    if (actx?.state === 'running') resumePlay();
    else pauseOverlay('Ready', 'Tap to start');
  } catch (e) {
    current = null;
    status(null);
    showLibrary();
    if (e.message === 'NEEDS_BIOS') askForBios(g);
    else toast(e.message, 6000);
  }
}

function pauseOverlay(title, sub) {
  const p = $('#paused');
  p.hidden = false;
  $('span', p).textContent = title;
  $('small', p).textContent = sub;
}
$('#paused').addEventListener('click', () => { ensureAudio(); resumePlay(); });

function resumePlay() {
  if (!current || playing || sheet.open) return;
  playing = true;
  $('#paused').hidden = true;
  ensureAudio();
  audioReset();
  send('run', { on: true });
  wake(true);
  requestAnimationFrame(pollPads);
}

// Stops emulation, then writes the save and the resume point. Safe to call repeatedly.
async function pausePlay(overlay) {
  if (overlay && current) pauseOverlay('Paused', 'Tap to continue');
  if (!playing) return;
  playing = false;
  releaseAllInput();
  send('run', { on: false });
  audioReset();
  wake(false);
  try { await call('suspend'); } catch (e) { toast(e.message, 5000); }
}

async function exitGame() {
  onSheetClose = null; // the menu's close handler would resume the game we're leaving
  closeSheet();
  await pausePlay(false);
  if (ffOn) toggleFastForward(false);
  if (lidClosed) setLid(false);
  try { await call('exit'); } catch {}
  current = null;
  $('#paused').hidden = true;
  showLibrary();
}

// Backgrounding, locking the phone, a call, the app switcher: pause and persist immediately.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pausePlay(true);
  else { applyLayout(); if (!current) checkForUpdate(); }
});
addEventListener('pagehide', () => pausePlay(true));
addEventListener('blur', () => { if (playing) releaseAllInput(); }); // e.g. Control Centre: no stuck keys

// ------------------------------------------------------------------------------- library

async function renderLibrary() {
  const games = (await db.all('games')).sort((a, b) => (b.lastPlayed || b.addedAt) - (a.lastPlayed || a.addedAt));
  const stateKeys = await db.keys('states');
  const resumable = new Set(stateKeys.filter((k) => k[1] === 0).map((k) => k[0]));
  const saves = new Map((await db.keys('saves')).map((k) => [k, true]));
  $('#games').replaceChildren(...games.map((g) => {
    const sub = resumable.has(g.id) ? 'Resume where you left off' : g.lastPlayed ? `Played ${fmtDate(g.lastPlayed)}` : 'Not started';
    return h('li', { class: 'game' },
      h('button', { class: 'play', onclick: () => play(g) },
        g.icon ? h('img', { src: g.icon, alt: '' }) : h('span', { class: 'noicon' }),
        h('span', {}, h('span', { class: 't' }, g.name), h('span', { class: 's' }, sub),
          saves.has(g.id) ? h('span', { class: 's' }, 'Has an in-game save') : null)),
      h('button', { class: 'more', 'aria-label': `Options for ${g.name}`, onclick: () => gameOptions(g) }, '⋯'));
  }));
  $('#empty').hidden = games.length > 0;
  renderBackupLine();
}

async function renderBackupLine() {
  const saves = await db.all('saves');
  const line = $('#backup-line');
  if (!saves.length) { line.replaceChildren(); return; }
  const newest = Math.max(...saves.map((s) => s.updatedAt || 0));
  const btn = h('button', { onclick: backupAll }, 'Back up saves now');
  if (!settings.lastBackupAt) line.replaceChildren('Your saves live only on this phone. ', btn);
  else if (newest > settings.lastBackupAt && Date.now() - settings.lastBackupAt > 3 * 86_400_000) line.replaceChildren(`Saves changed since your last backup (${fmtDate(settings.lastBackupAt)}). `, btn);
  else line.replaceChildren(`Last backup ${fmtDate(settings.lastBackupAt)}.`);
}

$('#add-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) addGame(file);
});

async function addGame(file) {
  let info;
  try {
    info = await inspect(file);
  } catch (e) {
    toast(e.message, 6000);
    return;
  }
  toast(`Adding ${info.name}…`, 60_000);
  try {
    await db.putRom(info.id, file);
  } catch (e) {
    toast(e.name === 'QuotaExceededError' ? 'There isn’t enough free storage on this phone for this game.' : `Couldn’t store the game: ${e.message}`, 6000);
    return;
  }
  let icon = null;
  if (info.icon) {
    const c = h('canvas', { width: 32, height: 32 });
    c.getContext('2d').putImageData(new ImageData(info.icon, 32, 32), 0, 0);
    icon = c.toDataURL();
  }
  const prev = await db.get('games', info.id);
  const g = { saveType: -1, ...prev, id: info.id, name: info.name, code: info.code, codeNum: info.codeNum, size: info.size, encrypted: info.encrypted, icon, addedAt: prev?.addedAt || Date.now() };
  await db.put('games', g);
  navigator.storage?.persist?.().catch(() => {});
  toast(`Added ${g.name}`);
  await renderLibrary();
  play(g);
}

function askForBios(g) {
  openSheet('This game needs your DS BIOS', [
    h('p', {}, 'This copy of the game still has its start-up code encrypted, which is common for dumps made with some tools. The emulator can decrypt it with the ARM7 BIOS from your own DS (a 16 KB file usually called bios7.bin). It’s kept on this phone and only used for this.'),
    group(row('Choose bios7.bin…', null, async () => {
      if (await addSystemFile('bios7')) { closeSheet(); play(g); }
    })),
  ]);
}

const SYSTEM_FILES = {
  bios7: { name: 'ARM7 BIOS', file: 'bios7.bin', len: [0x4000] },
  bios9: { name: 'ARM9 BIOS', file: 'bios9.bin', len: [0x1000] },
  firmware: { name: 'Firmware', file: 'firmware.bin', len: [0x20000, 0x40000, 0x80000] },
};
async function addSystemFile(kind) {
  const f = await pickFile();
  if (!f) return false;
  const spec = SYSTEM_FILES[kind];
  if (!spec.len.includes(f.size)) {
    toast(`That isn’t a ${spec.file}: expected ${spec.len.map(fmtSize).join(' or ')}, got ${fmtSize(f.size)}.`, 6000);
    return false;
  }
  await db.put('kv', new Uint8Array(await f.arrayBuffer()), kind);
  toast(`Added ${spec.name}`);
  return true;
}

function gameOptions(g) {
  const typeSel = h('select', { 'aria-label': 'Save type', onchange: async (e) => {
    g = { ...g, saveType: Number(e.target.value) };
    await db.put('games', g);
    await db.del('states', [g.id, 0]); // the resume point holds the old save chip
    toast('Save type changed. It applies next time the game starts.');
  } }, h('option', { value: -1 }, 'Automatic'), ...SAVE_TYPES.map((t, i) => h('option', { value: i }, t.name)));
  typeSel.value = String(g.saveType ?? -1);
  openSheet(g.name, [
    group(
      row('Restart from the beginning', 'Ignores the resume point; your in-game save is kept', () => { closeSheet(); play(g, { fresh: true }); }),
      row('Export save file', '.sav, works with other DS emulators', () => exportSave(g)),
      row('Import save file', '.sav or .dsv; your current save is backed up first', () => importSave(g)),
      row('Earlier saves', 'Automatic copies kept before each change', () => earlierSaves(g)),
      // ponytail: diagnostic for IR cartridges (Pokémon), see core/src/spi_log.rs; remove with it.
      (g.codeNum & 0xff) === 0x49 && row('Export save chip log', 'What the game sent its save chip last time it ran', () => exportSpiLog(g)),
    ),
    group(
      h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Save type', h('small', {}, 'Leave on Automatic unless the game says it can’t save')), typeSel),
      row('Game clock', 'Follows your phone’s time unless you change it', () => clockSheet(g)),
    ),
    group(row('Remove game file', 'Frees space; saves and backups stay', async () => {
      if (!confirm(`Remove ${g.name}? Its saves stay on this phone.`)) return;
      await db.delRom(g.id);
      await db.del('games', g.id);
      for (const k of await db.keys('states', db.forGame(g.id))) await db.del('states', k);
      closeSheet();
      renderLibrary();
    }, { danger: true })),
  ]);
}

async function exportSave(g) {
  const s = await db.get('saves', g.id);
  if (!s) return toast('This game has no save yet.');
  offerFile(new Blob([s.data]), `${g.name.replace(/[\\/:*?"<>|]/g, '')}.sav`, 'Export save', `Saved ${fmtDate(s.updatedAt)}, ${fmtSize(s.data.length)}.`);
}

async function exportSpiLog(g) {
  const t = await db.get('kv', `spilog:${g.id}`);
  if (!t) return toast('No log yet: start the game, wait for its title menu, then come back here.', 6000);
  offerFile(new Blob([t], { type: 'text/plain' }), `${g.name.replace(/[\\/:*?"<>|]/g, '')} save chip log.txt`, 'Export save chip log', 'The commands the game sent its save chip, with the first few bytes of each reply. No game data.');
}

async function importSave(g) {
  const f = await pickFile();
  if (!f) return;
  try {
    const data = normaliseSave(new Uint8Array(await f.arrayBuffer()));
    await db.backupSave(g.id, 'before import');
    await db.put('saves', { data, updatedAt: Date.now() }, g.id);
    await db.del('states', [g.id, 0]); // the resume point carries the old save
    toast('Save imported. Start the game to use it.');
    closeSheet();
    renderLibrary();
  } catch (e) {
    toast(e.message, 6000);
  }
}

async function earlierSaves(g) {
  const ks = (await db.keys('backups', db.forGame(g.id))).reverse();
  const items = await Promise.all(ks.map((k) => db.get('backups', k)));
  openSheet('Earlier saves', [
    h('p', {}, items.length ? 'Restoring one replaces the current save, which is kept here too.' : 'None yet. A copy is kept automatically each time the game starts and before a save is replaced.'),
    group(...items.map((b, i) => row(`Save from ${fmtDate(b.updatedAt)}`, `Copied ${b.reason || ''} on ${fmtDate(b.backedUpAt)}`, async () => {
      await db.backupSave(g.id, 'before restoring an earlier save');
      await db.put('saves', { data: b.data, updatedAt: Date.now(), saveType: b.saveType }, g.id);
      await db.del('states', [g.id, 0]);
      toast('Earlier save restored');
      closeSheet();
      renderLibrary();
    }))),
  ]);
}

async function clockSheet(g) {
  const offset = (await db.get('kv', `clock:${g.id}`)) || 0;
  const local = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const input = h('input', { type: 'datetime-local', value: local(Date.now() + offset * 1000), class: 'grow' });
  openSheet('Game clock', [
    h('p', {}, 'Games read the DS clock for the time and day. It follows your phone unless you set it here or in the game.'),
    group(
      h('div', { class: 'row' }, input),
      row('Set the game clock', null, async () => {
        const secs = Math.round((new Date(input.value).getTime() - Date.now()) / 1000);
        await db.put('kv', secs, `clock:${g.id}`);
        toast('Game clock set'); closeSheet();
      }),
      row('Use the phone’s time', null, async () => { await db.del('kv', `clock:${g.id}`); toast('Game clock follows the phone'); closeSheet(); }),
    ),
  ]);
}

// ------------------------------------------------------------------------------- backups

async function backupAll() {
  const games = new Map((await db.all('games')).map((g) => [g.id, g]));
  const ids = await db.keys('saves');
  const saves = await Promise.all(ids.map(async (id) => {
    const s = await db.get('saves', id);
    const g = games.get(id);
    return { id, name: g?.name ?? id, code: g?.code ?? null, saveType: s.saveType ?? null, updatedAt: s.updatedAt, data: b64.enc(s.data) };
  }));
  if (!saves.length) return toast('There are no saves to back up yet.');
  const exportedAt = Date.now();
  const json = JSON.stringify({ format: 'neutroemu-backup', version: 1, exportedAt, app: VERSION, saves });
  const date = new Date().toISOString().slice(0, 10);
  // Counts as a backup only once the file is saved or shared, not when this sheet opens.
  offerFile(new Blob([json], { type: 'application/json' }), `neutroemu-saves-${date}.json`, 'Back up saves',
    `${saves.length} save${saves.length > 1 ? 's' : ''}. Keep the file somewhere other than this phone, like iCloud Drive.`,
    () => { setSetting('lastBackupAt', exportedAt); renderBackupLine(); });
}

async function restoreBackup() {
  const f = await pickFile();
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (j.format !== 'neutroemu-backup' || !Array.isArray(j.saves)) throw new Error('That file isn’t a Neutroemu backup. To import a single .sav, use the game’s options.');
    // A running game holds its save in memory and writes it at every pause, which would undo
    // the restore. Leave it first: that writes its save, which is then kept under Earlier saves.
    if (current) await exitGame();
    for (const s of j.saves) {
      const data = normaliseSave(b64.dec(s.data));
      await db.backupSave(s.id, 'before restoring a backup');
      await db.put('saves', { data, updatedAt: s.updatedAt || Date.now(), saveType: s.saveType ?? undefined }, s.id);
      await db.del('states', [s.id, 0]);
    }
    toast(`Restored ${j.saves.length} save${j.saves.length > 1 ? 's' : ''}. Games not in the library pick theirs up when you add them.`, 6000);
    closeSheet();
    renderLibrary();
  } catch (e) {
    toast(e instanceof SyntaxError ? 'That file isn’t a Neutroemu backup.' : e.message, 6000);
  }
}

// ------------------------------------------------------------------------------- menus

async function openMenu() {
  if (!current || sheet.open) return;
  // Emulation stops at once; the save and resume point are written while the menu shows (the
  // worker queues anything chosen there behind that write).
  pausePlay(false);
  const landscape = app.clientWidth > app.clientHeight;
  openSheet(current.name, [
    group(
      row('Resume', null, closeSheet),
      row('Save state…', 'Snapshot you can return to', () => slotSheet('save')),
      row('Load state…', null, () => slotSheet('load')),
    ),
    group(
      row(lidClosed ? 'Open the lid' : 'Close the lid', 'Some games react to the lid; most go to sleep', () => { setLid(!lidClosed); closeSheet(); }),
      row('Screenshot', null, screenshot),
      toggleRow('Swap screens', null, settings.swap, (v) => setSetting('swap', v)),
      landscape ? toggleRow('Screens side by side', 'Bigger screens, controls below. Off: screens stacked in the middle', settings.landscape === 'wide', (v) => setSetting('landscape', v ? 'wide' : 'stacked')) : null,
      row('Settings', null, () => settingsSheet()),
    ),
    group(row('Exit to library', 'Saves first; you can resume later', exitGame, { danger: true })),
  ], () => { if (current) resumePlay(); });
}

async function slotSheet(mode) {
  const rows = await Promise.all([1, 2, 3].map(async (slot) => {
    const st = await db.get('states', [current.id, slot]);
    const img = st?.thumb ? h('img', { src: URL.createObjectURL(new Blob([st.thumb], { type: 'image/png' })), alt: '' }) : h('img', { alt: '' });
    return row(`Slot ${slot}`, st ? `Saved ${fmtDate(st.createdAt)}` : 'Empty', async () => {
      if (mode === 'load' && !st) return;
      try {
        if (mode === 'save') { await call('saveState', { slot }); toast(`Saved to slot ${slot}`); }
        else { await call('loadState', { slot }); toast(`Loaded slot ${slot}`); }
        closeSheet();
      } catch (e) { toast(e.message, 5000); }
    }, { img });
  }));
  openSheet(mode === 'save' ? 'Save state' : 'Load state', [
    mode === 'load' ? h('p', {}, 'Loading a state also restores the in-game save from that moment. The current save is kept under Earlier saves.') : null,
    group(...rows),
  ]);
}

async function screenshot() {
  const { top, bottom } = await call('screenshot');
  const c = h('canvas', { width: 256, height: 384 });
  const g = c.getContext('2d');
  g.putImageData(new ImageData(top, 256, 192), 0, 0);
  g.putImageData(new ImageData(bottom, 256, 192), 0, 192);
  const big = h('canvas', { width: 512, height: 768 });
  const bg = big.getContext('2d');
  bg.imageSmoothingEnabled = false;
  bg.drawImage(c, 0, 0, 512, 768);
  big.toBlob((b) => offerFile(b, `${current.name} ${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.png`, 'Screenshot'), 'image/png');
}

function settingsSheet() {
  const opacity = h('input', { type: 'range', min: 0.2, max: 1, step: 0.05, value: settings.opacity, 'aria-label': 'Control opacity', oninput: (e) => setSetting('opacity', Number(e.target.value)) });
  const ff = h('select', { 'aria-label': 'Fast-forward speed', onchange: (e) => { setSetting('ffMult', Number(e.target.value)); if (ffOn) toggleFastForward(true); } },
    ...[2, 3, 4, 6].map((n) => h('option', { value: n }, `${n}×`)));
  ff.value = String(settings.ffMult);
  const sysRow = (kind) => {
    const spec = SYSTEM_FILES[kind];
    return db.get('kv', kind).then((v) => row(spec.name, v ? `${spec.file} added` : `Optional: ${spec.file}`, async () => {
      if (v) { await db.del('kv', kind); toast(`Removed ${spec.name}`); } else await addSystemFile(kind);
      settingsSheet();
    }, { right: h('span', { class: 'pill' }, v ? 'Remove' : 'Add') }));
  };
  const ins = insets();
  Promise.all(['bios7', 'bios9', 'firmware'].map(sysRow)).then((sysRows) => {
    openSheet('Settings', [
      group(
        h('div', { class: 'row' }, h('span', {}, 'Controls'), opacity),
        toggleRow('Smooth screens', 'Off keeps pixels sharp', settings.smooth, (v) => setSetting('smooth', v)),
        h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Fast-forward speed'), ff),
        row('Controller buttons', 'Bluetooth controllers: change which button does what', padSheet),
      ),
      group(
        toggleRow('Play sound in silent mode', 'Off: games are silent when the side switch is on silent, like other games', settings.ignoreSilent, (v) => setSetting('ignoreSilent', v)),
        toggleRow('Show speed and audio stats', 'Frame rate, emulation time per frame, audio buffer and underruns', settings.showStats, (v) => setSetting('showStats', v)),
      ),
      h('p', {}, 'BIOS and firmware from your own DS are optional. The ARM7 BIOS is only needed for games whose start-up code is still encrypted. Both BIOS files together make the emulator use the real system code.'),
      group(...sysRows),
      group(
        row('Back up all saves', 'One file with every game’s save', backupAll),
        row('Restore from a backup file', 'Your current saves are kept under Earlier saves', restoreBackup),
      ),
      h('p', {}, `Neutroemu ${VERSION}. Built on Dust by kelpsyberry, GPL-3.0. Screen ${app.clientWidth}×${app.clientHeight} shown of ${screen.width}×${screen.height}, safe area ${ins.t}/${ins.r}/${ins.b}/${ins.l}, ${navigator.standalone ? 'installed' : 'in Safari'}.`),
    ]);
  });
}

function padSheet() {
  const names = ['A', 'B', 'X', 'Y', 'L', 'R', 'START', 'SELECT', 'UP', 'DOWN', 'LEFT', 'RIGHT'];
  const pads = (navigator.getGamepads?.() || []).filter(Boolean);
  openSheet('Controller buttons', [
    h('p', {}, pads.length ? `Connected: ${pads[0].id}. Tap a DS button, then press the controller button for it.` : 'No controller connected. Pair one in the iPhone’s Bluetooth settings, then press any button on it.'),
    group(...names.map((n) => row(n, `Controller button ${settings.pad[n] ?? '–'}`, (e) => capture(n, e.currentTarget)))),
    group(row('Reset to default', null, () => { setSetting('pad', DEFAULT_PAD); padSheet(); })),
  ]);
  function capture(name, el) {
    $('small', el).textContent = 'Press a controller button…';
    const before = new Set();
    const t0 = performance.now();
    (function wait() {
      const gp = (navigator.getGamepads?.() || []).find(Boolean);
      const pressed = gp?.buttons.findIndex((b) => b.pressed) ?? -1;
      if (pressed >= 0 && !before.has(pressed)) {
        setSetting('pad', { ...settings.pad, [name]: pressed });
        return padSheet();
      }
      if (performance.now() - t0 < 10_000 && sheet.open) requestAnimationFrame(wait);
      else $('small', el).textContent = 'No button pressed';
    })();
  }
}

$('#settings-btn').addEventListener('click', settingsSheet);

// ------------------------------------------------------------------------------- updates

// A new version installs in the background. It is applied only from the library (never during
// a game): automatically if it arrives within a few seconds of launch, otherwise when you tap
// "Update ready". A killed app also starts on the new version next launch.
let swReg = null, reloadOnUpdate = false;
const launchedAt = Date.now();
function checkForUpdate() {
  if (!swReg || current) return;
  // An update is a new worker waiting behind a running one. (On a first visit the only worker
  // briefly shows as waiting with none active: treating that as an update reloaded the page
  // while the player was adding their first game.)
  if (swReg.waiting && swReg.active) {
    if (Date.now() - launchedAt < 8000 && !sheet.open) applyUpdate();
    else $('#update').hidden = false;
  } else swReg.update().catch(() => {});
}
function applyUpdate() {
  if (current || !swReg?.waiting) return;
  reloadOnUpdate = true;
  swReg.waiting.postMessage('skipWaiting');
}
$('#update').addEventListener('click', applyUpdate);

async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  swReg = await navigator.serviceWorker.register('./sw.js');
  swReg.addEventListener('updatefound', () => {
    const w = swReg.installing;
    w?.addEventListener('statechange', () => { if (w.state === 'installed') checkForUpdate(); });
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloadOnUpdate && !current) location.reload(); });
  checkForUpdate();
}

// ------------------------------------------------------------------------------- start

(async function init() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  document.documentElement.classList.toggle('standalone', !!standalone); // the launch-height fix in app.css
  if (typeof OffscreenCanvas !== 'function' || typeof WebAssembly !== 'object') {
    $('#empty').hidden = false;
    $('#empty').replaceChildren(h('h2', {}, 'This iPhone needs an update'), h('p', {}, 'Neutroemu needs iOS 16.4 or later.'));
    return;
  }
  settings = { ...DEFAULTS, ...(await db.get('kv', 'settings')) };
  call('init', { version: VERSION }).catch((e) => toast(`Emulator failed to start: ${e.message}`, 8000));
  applySettings();
  $('#install-hint').hidden = standalone || !/iPhone|iPad/.test(navigator.userAgent);
  await renderLibrary();
  registerSW().catch(() => {});
  window.neutro = { version: VERSION, db, call, state: () => ({ current, playing, lastStats, audioStats, regions }) }; // for tests and debugging
})();
