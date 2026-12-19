// End-to-end tests in WebKit (Playwright's build of Safari's engine) with iPhone emulation,
// against the built site served under /Neutroemu/ like GitHub Pages. They drive the GPL test
// cartridge (testcart/) and read its status panel back from the framebuffer.
//
// Needs: scripts/build.sh and testcart/build.sh run first. Run: npm run test:e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import { webkit, devices } from 'playwright';
import { serve } from './serve.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CART = path.join(ROOT, 'testcart/build/testcart.nds');
const STRESS = path.join(ROOT, 'testcart/build/testcart-stress.nds'); // both CPUs busy all frame: a demanding game
// Game code INXT: an infrared cartridge like Pokémon HG/SS, B/W and B2/W2. Its 512 KB FLASH save
// is reached through the IR chip, and its counter is at 0x100.
const IR_CART = path.join(ROOT, 'testcart/build/testcart-ir.nds');
const URL_ = 'http://localhost:8126/Neutroemu/';
const PHONE = devices['iPhone 13'];
const T = { timeout: 60_000 }; // per test, so one hang can't stall the run

let siteDir = path.join(ROOT, 'site');
const server = await serve(8126, () => siteDir);
test.after(() => { server.closeAllConnections(); server.close(); });

// ------------------------------------------------------------------ helpers

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return errors;
}

async function open(ctx, url = URL_) {
  const page = await ctx.newPage();
  const errors = watchErrors(page);
  page.loads = 0;
  page.on('load', () => page.loads++);
  await page.goto(url);
  await page.waitForFunction(() => window.neutro);
  return { page, errors };
}

// Frame rate over the last second, once the worker has reported one.
const fps = (page) => until(page, () => page.evaluate(() => window.neutro.state().lastStats.fps), 'a frame-rate report');
const state = (page) => page.evaluate(() => { const s = window.neutro.state(); return { name: s.current?.name, id: s.current?.id, playing: s.playing }; });

// Starts playing whatever is loading: taps "Tap to start" if audio needed a gesture.
async function untilPlaying(page) {
  await page.waitForFunction(() => window.neutro.state().playing || !document.querySelector('#paused').hidden, null, { timeout: 15_000 })
    .catch(async (e) => assert.fail(`game didn't start (${e.message.split('\n')[0]}); app: ${await diagnose(page)}`));
  if (await page.isVisible('#paused')) await page.click('#paused');
  await page.waitForFunction(() => window.neutro.state().playing);
  // The cart ignores input until it has booted and drawn its panel, like a real game.
  // Wait for the last of the 16 counter boxes (grey or green, not background): the main loop
  // draws them on its first pass. Waiting only for the "save loaded" box, drawn just before the
  // loop, left a frame or two in which the counter still read 0 (failed CI once).
  await until(page, async () => { const [r, g] = await pixel(page, 'bottom', 8 + 15 * 15 + 6, 38); return g > 0x10 || r > 0x10; }, 'the cart to boot');
}

async function addCart(page) {
  await page.setInputFiles('#add-file', CART);
  await untilPlaying(page);
}

// Reads [r, g, b] at each [screen, x, y] of the current frame, in the page (frames are big).
function pixels(page, ...pts) {
  return page.evaluate(async (pts) => {
    const f = await window.neutro.call('screenshot');
    return pts.map(([s, x, y]) => [...f[s].slice((y * 256 + x) * 4, (y * 256 + x) * 4 + 3)]);
  }, pts);
}
const pixel = async (page, s, x, y) => (await pixels(page, [s, x, y]))[0];
// Distinct colours and a checksum of the top screen (the cart's moving 3D scene).
function topScreen(page) {
  return page.evaluate(async () => {
    const { top } = await window.neutro.call('screenshot');
    const colours = new Set();
    let sum = 0;
    for (let i = 0; i < top.length; i += 4) { const c = (top[i] << 16) | (top[i + 1] << 8) | top[i + 2]; colours.add(c); sum = (sum * 31 + c) >>> 0; }
    return { colours: colours.size, sum };
  });
}
const isLit = ([r, g, b]) => !(r === g && g === b && (r === 0x41 || r === 0x10)); // panel: unlit grey / background
const keyBox = (i) => ['bottom', 8 + i * 20 + 8, 16];
const boxLit = async (page, i) => isLit(await pixel(page, ...keyBox(i)));
const counterBits = async (page) => (await pixels(page, ...[0, 1, 2, 3].map((i) => ['bottom', 8 + i * 15 + 6, 38]))).map(isLit);
const loadedBox = async (page) => isLit(await pixel(page, 'bottom', 16, 64));

// Runs fn with a fresh browser, always closing it.
async function withBrowser(fn) {
  const b = await webkit.launch();
  try { return await fn(b); } finally { await b.close(); }
}

async function until(page, fn, what, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) assert.fail(`timed out waiting for ${what}; app: ${await diagnose(page)}`);
    await page.waitForTimeout(50);
  }
}

async function diagnose(page) {
  return page.evaluate(async () => {
    const s = window.neutro.state(), saves = await window.neutro.db.all('saves');
    const f = await window.neutro.call('screenshot').catch(() => null);
    const counter = f && [0, 1, 2, 3].map((i) => f.bottom[(38 * 256 + 8 + i * 15 + 6) * 4 + 1] > 200 ? 1 : 0).join('');
    return JSON.stringify({ playing: s.playing, paused: !document.querySelector('#paused').hidden, sheet: document.querySelector('#sheet').open, toast: document.querySelector('#toast').textContent, stats: s.lastStats, saves: saves.map((v) => [...v.data.slice(0, 8)]), counterBits: counter });
  }).catch((e) => e.message);
}

// Centre of a control region, in page coordinates.
async function region(page, name) {
  return page.evaluate((n) => { const r = window.neutro.state().regions.find((r) => r.name === n); return { x: r.x + r.w / 2, y: r.y + r.h / 2, r: Math.min(r.w, r.h) / 2, w: r.w, h: r.h, left: r.x, top: r.y }; }, name);
}

async function savedCounter(page, id, at = 0) {
  return page.evaluate(async ([id, at]) => {
    const s = await window.neutro.db.get('saves', id);
    if (!s || String.fromCharCode(...s.data.slice(at, at + 4)) !== 'NXTC') return null;
    return new DataView(s.data.buffer, s.data.byteOffset).getUint32(at + 4, true);
  }, [id, at]);
}

async function menu(page, label) {
  const m = await region(page, 'menu');
  await page.mouse.click(m.x, m.y);
  await page.waitForSelector('#sheet[open]');
  // Let the opening slide finish, so positions are final.
  await page.evaluate(() => Promise.all(document.getElementById('sheet').getAnimations().map((a) => a.finished)));
  if (label) await page.click(`#sheet .row:has-text("${label}")`);
}

// The cart's save type isn't in the game database: choose EEPROM 8 KB in its options.
async function chooseSaveType(page) {
  await menu(page, 'Exit to library');
  await page.waitForSelector('#library:not([hidden]) .game');
  await page.click('.game .more');
  await page.selectOption('#sheet select', '2');
  await page.keyboard.press('Escape');
  await page.click('.game .play');
  await untilPlaying(page);
}

// What iOS does when the app is switched away from or the phone is locked.
const setHidden = (page, hidden) => page.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { value: h, configurable: true });
  Object.defineProperty(document, 'visibilityState', { value: h ? 'hidden' : 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

// Settings > Back up all saves > Save to Files, from the library. Returns the file's path.
async function backUpAll(page) {
  await page.click('#settings-btn');
  await page.click('#sheet .row:has-text("Back up all saves")');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#sheet .row:has-text("Save to Files")')]);
  const file = path.join(os.tmpdir(), dl.suggestedFilename());
  await dl.saveAs(file);
  return file;
}

// Restore from a backup file, from the open Settings sheet.
async function restoreFrom(page, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#sheet .row:has-text("Restore from a backup file")')]);
  await chooser.setFiles(file);
}

// A copy of the site whose db.js writes can be made to fail or to be slow, per store, from the
// test over a BroadcastChannel (page and worker alike), so the shipped code needs no test hook.
function siteWithFaultyStorage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neutro-fault-'));
  fs.cpSync(path.join(ROOT, 'site'), dir, { recursive: true });
  const file = path.join(dir, 'db.js'), src = fs.readFileSync(file, 'utf8');
  const put = 'export const put = (';
  assert.ok(src.includes(put), 'db.js still has the put this test wraps');
  fs.writeFileSync(file, `${src.replace(put, 'const realPut = (')}
let fault = {};
new BroadcastChannel('test-fault').onmessage = (e) => { fault = e.data; };
export async function put(store, value, key) {
  if (fault.delay?.[store]) await new Promise((r) => setTimeout(r, fault.delay[store]));
  if (fault.fail?.includes(store)) throw new Error('injected write failure');
  return realPut(store, value, key);
}
`);
  return dir;
}
// { fail: [stores] } and/or { delay: { store: ms } }; {} clears.
const setFault = (page, f) => page.evaluate((f) => new BroadcastChannel('test-fault').postMessage(f), f);
// Checksum of the top screen as shown on the page (unlike a screenshot, which asks the worker).
const shownTop = (page) => page.evaluate(() => {
  const d = document.getElementById('top').getContext('2d').getImageData(0, 0, 256, 192).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum = (sum * 31 + d[i] + (d[i + 1] << 8) + (d[i + 2] << 16)) >>> 0;
  return sum;
});

async function pressA(page, times = 1) {
  for (let i = 0; i < times; i++) {
    await page.keyboard.down('KeyX');
    await page.waitForTimeout(120);
    await page.keyboard.up('KeyX');
    await page.waitForTimeout(120);
  }
}

// A 512 KB raw save, as melonDS writes Black 2's, holding the IR cart's counter at 0x100.
function irSave(counter) {
  const b = Buffer.alloc(0x8_0000, 0xff);
  b.write('NXTC', 0x100, 'latin1');
  b.writeUInt32LE(counter, 0x104);
  return b;
}
const irBox = (page) => pixel(page, 'bottom', 76, 64); // the IR cart's boot check
const isGreen = ([r, g, b]) => g > 200 && r < 60 && b < 60;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const storedSaveHash = (page, id) => page.evaluate(async (id) => {
  const s = await window.neutro.db.get('saves', id);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', s.data))].map((x) => x.toString(16).padStart(2, '0')).join('');
}, id);

// Adds the IR cart, then imports a 512 KB save for it from the library (game options).
async function addIrCartWithSave(page, counter) {
  await page.setInputFiles('#add-file', IR_CART);
  await untilPlaying(page);
  const { id } = await state(page);
  await menu(page, 'Exit to library');
  await page.waitForSelector('#library:not([hidden]) .game');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neutro-ir-')), 'Pokemon - Black Version 2.sav');
  fs.writeFileSync(file, irSave(counter));
  await page.click('.game .more');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#sheet .row:has-text("Import save file")')]);
  await chooser.setFiles(file);
  await until(page, async () => (await savedCounter(page, id, 0x100)) === counter, 'the save imported');
  await page.waitForFunction(() => !document.getElementById('sheet').open);
  return id;
}

// ------------------------------------------------------------------ tests

test('loads a game from a file, keeps it, and runs it at full speed', T, () => withBrowser(async (b) => {
  const ctx = await b.newContext({ ...PHONE });
  const { page, errors } = await open(ctx);
  assert.ok(await page.isVisible('#empty'), 'empty library invites adding a game');
  await addCart(page);
  assert.equal((await state(page)).name, 'NEUTROTEST');
  assert.equal(page.loads, 1, 'the first visit never reloads itself (it did, as the offline cache took over)');
  await page.waitForTimeout(1500);
  const f = await fps(page);
  assert.ok(f > 55 && f < 65, `paced at ~60 fps (got ${f})`);
  assert.ok((await topScreen(page)).colours > 3, 'top screen shows the 3D scene');
  assert.deepEqual(await pixel(page, 'bottom', 200, 150), [16, 16, 16], 'bottom screen shows the status panel');

  // The game was stored: a fresh page lists it and starts it without picking the file again.
  const again = await open(ctx);
  await again.page.click('.game .play');
  await untilPlaying(again.page);
  assert.equal((await state(again.page)).name, 'NEUTROTEST');
  assert.deepEqual([...errors, ...again.errors], []);
}));

test('rejects a file that is not a DS game, with an explanation', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  const junk = path.join(os.tmpdir(), 'not-a-game.nds');
  fs.writeFileSync(junk, Buffer.alloc(4096, 7));
  await page.setInputFiles('#add-file', junk);
  await page.waitForSelector('#toast.show');
  assert.match(await page.textContent('#toast'), /isn’t a DS game/);
  assert.equal(await page.locator('.game').count(), 0);
  assert.deepEqual(errors, []);
}));

test('touch controls, sliding, the touchscreen and the keyboard reach the game', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await addCart(page);

  // A on the face cluster (A is the right-hand button).
  const face = await region(page, 'face');
  await page.mouse.move(face.x + face.r * 0.62, face.y);
  await page.mouse.down();
  await until(page, () => boxLit(page, 0), 'A pressed');
  // Slide without lifting onto the d-pad's up arm: A releases, Up presses.
  const dpad = await region(page, 'dpad');
  await page.mouse.move(dpad.x, dpad.y - dpad.r * 0.6, { steps: 8 });
  await until(page, async () => (await boxLit(page, 6)) && !(await boxLit(page, 0)), 'slid to Up');
  await page.mouse.up();
  await until(page, async () => !(await boxLit(page, 6)), 'Up released');

  // Shoulder button.
  const l = await region(page, 'L');
  await page.mouse.move(l.x, l.y);
  await page.mouse.down();
  await until(page, () => boxLit(page, 9), 'L pressed');
  await page.mouse.up();

  // X is read through the ARM7 (keyboard S = DS X).
  await page.keyboard.down('KeyS');
  await until(page, () => boxLit(page, 10), 'X pressed');
  await page.keyboard.up('KeyS');

  // Touchscreen: DS pixel (120, 150) gets the cart's yellow marker.
  const scr = await region(page, 'touch');
  await page.mouse.move(scr.left + ((120 + 0.5) / 256) * scr.w, scr.top + ((150 + 0.5) / 192) * scr.h);
  await page.mouse.down();
  await until(page, async () => { const [r, g, bl] = await pixel(page, 'bottom', 120, 150); return r > 240 && g > 240 && bl < 16; }, 'touch marker');
  await page.mouse.up();
  assert.deepEqual(errors, []);
}));

// What the player actually sees: a pixel of the on-page canvas (not the emulator's framebuffer).
const shown = (page, id, x, y) => page.evaluate(([id, x, y]) => [...document.getElementById(id).getContext('2d').getImageData(x, y, 1, 1).data.slice(0, 3)], [id, x, y]);

test('controls still work after rotating and after leaving and re-entering a game', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await addCart(page);
  // Rotating repeatedly once crashed WebKit's web process (drawing via transferControlToOffscreen).
  for (let i = 0; i < 6; i++) {
    await page.setViewportSize(i % 2 ? { width: 390, height: 844 } : { width: 844, height: 390 });
    await page.waitForTimeout(400);
  }
  assert.deepEqual(await shown(page, 'bottom', 200, 150), [16, 16, 16], 'bottom screen still drawn');
  assert.ok((await shown(page, 'top', 0, 0)).some((v) => v), 'top screen still drawn');
  await page.setViewportSize({ width: 844, height: 390 }); // rotate to landscape
  await page.waitForTimeout(500);
  await menu(page, 'Exit to library');
  await page.click('.game .play');
  await untilPlaying(page);
  const face = await region(page, 'face');
  await page.mouse.move(face.x + face.r * 0.62, face.y);
  await page.mouse.down();
  await until(page, () => boxLit(page, 0), 'A pressed in landscape');
  await page.mouse.up();
  await page.setViewportSize({ width: 390, height: 844 }); // and back
  await page.waitForTimeout(500);
  const dpad = await region(page, 'dpad');
  await page.mouse.move(dpad.x, dpad.y - dpad.r * 0.6);
  await page.mouse.down();
  await until(page, () => boxLit(page, 6), 'Up pressed in portrait');
  await page.mouse.up();
  assert.deepEqual(errors, []);
}));

// The installed app on an iPhone, in the state seen on a real phone: iOS shows the page only
// 793 pt tall on an 852 pt screen (it took off the status bar's 59 pt).
test('installed app with a shortened view: nothing cut off, and the menu shows its options', T, () => withBrowser(async (b) => {
  for (const [w, h, sw, sh] of [[393, 793, 393, 852], [393, 852, 393, 852], [852, 393, 393, 852]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, screen: { width: sw, height: sh }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
    const { page, errors } = await open(ctx);
    await addCart(page);
    const where = `${w}x${h}`;
    const app = await page.evaluate(() => [document.getElementById('app').clientWidth, document.getElementById('app').clientHeight]);
    assert.deepEqual(app, [w, h], `${where}: the app fills exactly what iOS shows`);
    for (const r of await page.evaluate(() => window.neutro.state().regions)) {
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= w && r.y + r.h <= h, `${where}: ${r.name} fully on screen`);
    }
    await menu(page);
    // On the phone the sheet collapsed to its padding (71 pt) with one option visible at a time.
    const sheet = await page.evaluate(() => {
      const d = document.getElementById('sheet'), box = d.getBoundingClientRect();
      const rows = [...d.querySelectorAll('.row')].filter((r) => { const b = r.getBoundingClientRect(); return b.top >= box.top && b.bottom <= Math.min(box.bottom, innerHeight); });
      return {
        rows: rows.length, bottom: box.bottom, width: box.width, bodyMax: getComputedStyle(d.querySelector('.sheet-body')).maxHeight,
        anim: getComputedStyle(d).animationName, focused: document.activeElement === d,
        standalone: document.documentElement.classList.contains('standalone'), scrolls: document.scrollingElement.scrollHeight > innerHeight,
      };
    });
    assert.ok(sheet.rows >= 5, `${where}: menu shows ${sheet.rows} options at once`);
    // On a 393 pt iPhone 14 Pro the browser's dialog limit left it 355 pt wide, floating.
    assert.equal(sheet.width, Math.min(w, 560), `${where}: menu spans the screen`);
    assert.equal(sheet.anim, 'sheet-in', 'menu slides in');
    assert.ok(sheet.focused, 'the sheet has focus, not its first row (iOS ringed Resume)');
    assert.ok(sheet.standalone && !sheet.scrolls, 'launch-height fix on, and a full-height page does not scroll');
    assert.ok(sheet.bottom <= h + 1, `${where}: menu inside the visible area`);
    assert.equal(sheet.bodyMax, 'none', 'no percentage height inside the sheet (iOS resolved it as 0)');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
}));

test('in-game saves are written within seconds and survive the app being killed, even with an older resume point', T, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neutro-profile-'));
  let ctx = await webkit.launchPersistentContext(dir, { ...PHONE });
  try {
    let { page, errors } = await open(ctx);
    await addCart(page);
    await chooseSaveType(page);
    const { id } = await state(page);
    // Leave and come back: this writes a resume point holding the save as it is now (counter 0).
    await menu(page, 'Exit to library');
    await page.click('.game .play');
    await untilPlaying(page);
    await pressA(page, 3);
    // Written by the worker on its own schedule: no pause, backgrounding or exit needed.
    await until(page, async () => (await savedCounter(page, id)) === 3, 'save written', 4000);
    assert.deepEqual(errors, []);

    // Kill every WebKit process of this profile (UI, network/storage, web content) with SIGKILL.
    const ps = execSync('ps -eo pid,ppid,args').toString().trim().split('\n').slice(1).map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/));
    const tree = new Set(ps.filter((m) => m[3].includes(dir)).map((m) => +m[1]));
    for (let grew = true; grew;) { grew = false; for (const m of ps) if (tree.has(+m[2]) && !tree.has(+m[1])) { tree.add(+m[1]); grew = true; } }
    assert.ok(tree.size >= 3, 'found the browser processes');
    for (const p of tree) try { process.kill(p, 'SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 500));
    await ctx.close().catch(() => {});

    ctx = await webkit.launchPersistentContext(dir, { ...PHONE });
    ({ page, errors } = await open(ctx));
    assert.equal(await savedCounter(page, id), 3, 'save on disk after the kill');
    await page.click('.game .play');
    await untilPlaying(page);
    await page.waitForTimeout(300);
    // The resume point is now older than the save: it must be dropped for a cold boot from the save.
    assert.ok(await loadedBox(page), 'cold-booted and found its save');
    assert.deepEqual(await counterBits(page), [true, true, false, false], 'counter 3, not the resume point’s 0');
    await pressA(page);
    await until(page, async () => (await savedCounter(page, id)) === 4, 'keeps saving after restart');
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close().catch(() => {});
  }
});

test('backgrounding pauses, writes the save and a resume point, and resumes cleanly', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await addCart(page);
  await chooseSaveType(page);
  const { id } = await state(page);
  await pressA(page, 2);
  await setHidden(page, true);
  await until(page, async () => !(await state(page)).playing, 'paused');
  await until(page, () => page.evaluate((id) => window.neutro.db.get('states', [id, 0]).then(Boolean), id), 'resume point written');
  assert.equal(await savedCounter(page, id), 2);
  const before = await topScreen(page);
  await page.waitForTimeout(400);
  assert.deepEqual(await topScreen(page), before, 'emulation stopped while hidden');

  await setHidden(page, false);
  assert.ok(await page.isVisible('#paused'), 'shows Tap to continue');
  await page.click('#paused');
  await page.waitForFunction(() => window.neutro.state().playing);
  await page.waitForTimeout(300);
  assert.notDeepEqual(await topScreen(page), before, 'running again');
  await pressA(page);
  await until(page, async () => (await savedCounter(page, id)) === 3, 'saving continues after resume');

  // Leaving and coming back resumes exactly where we were.
  await menu(page, 'Exit to library');
  await page.click('.game .play');
  await untilPlaying(page);
  await page.waitForTimeout(200);
  assert.deepEqual(await counterBits(page), [true, true, false, false]);
  assert.deepEqual(errors, []);
}));

test('savestates: save, change, load restores the game and its save; old save kept', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await addCart(page);
  await chooseSaveType(page);
  const { id } = await state(page);
  await pressA(page);
  await menu(page, 'Save state');
  await page.click('#sheet .row:has-text("Slot 1")');
  await page.waitForFunction(() => !document.querySelector('#sheet').open && window.neutro.state().playing);
  await pressA(page, 2);
  await until(page, async () => (await savedCounter(page, id)) === 3, 'counter 3');
  await menu(page, 'Load state');
  await page.click('#sheet .row:has-text("Slot 1")');
  await page.waitForFunction(() => !document.querySelector('#sheet').open && window.neutro.state().playing);
  await until(page, async () => (await savedCounter(page, id)) === 1, 'save rolled back with the state');
  assert.deepEqual(await counterBits(page), [true, false, false, false]);
  const backups = await page.evaluate((id) => window.neutro.db.keys('backups', window.neutro.db.forGame(id)).then((k) => k.length), id);
  assert.ok(backups >= 1, 'previous save kept under Earlier saves');
  assert.deepEqual(errors, []);
}));

test('saves export to a file and restore from it', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE, acceptDownloads: true }));
  await addCart(page);
  await chooseSaveType(page);
  const { id } = await state(page);
  await pressA(page, 3);
  await until(page, async () => (await savedCounter(page, id)) === 3, 'save written');
  await menu(page, 'Exit to library');
  await page.waitForSelector('#library:not([hidden])');
  const line = () => page.textContent('#backup-line');
  await until(page, async () => /live only on this phone/.test(await line()), 'the backup reminder');

  // Opening the backup sheet and closing it without saving the file isn't a backup.
  await page.click('#settings-btn');
  await page.click('#sheet .row:has-text("Back up all saves")');
  await page.waitForSelector('#sheet .row:has-text("Save to Files")');
  await page.evaluate(() => Promise.all(document.getElementById('sheet').getAnimations().map((a) => a.finished)));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('sheet').open);
  await page.waitForTimeout(300);
  assert.match(await line(), /live only on this phone/, 'still reminds after a backup that was never saved');

  // Back up all saves (Settings), as a file.
  const file = await backUpAll(page);
  await until(page, async () => /Last backup/.test(await line()), 'the backup recorded once saved');
  const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(backup.format, 'neutroemu-backup');
  assert.equal(backup.saves.length, 1);

  // Lose the save, then restore it from the file.
  await page.evaluate((id) => window.neutro.db.del('saves', id), id);
  await page.click('#settings-btn');
  await restoreFrom(page, file);
  await until(page, async () => (await savedCounter(page, id)) === 3, 'restored');

  // Single-game export is a raw .sav other emulators read.
  await page.click('.game .more');
  await page.click('#sheet .row:has-text("Export save file")');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#sheet .row:has-text("Save to Files")')]);
  const sav = path.join(os.tmpdir(), 'cart.sav');
  await dl2.saveAs(sav);
  const bytes = fs.readFileSync(sav);
  assert.equal(bytes.length, 0x2000);
  assert.equal(bytes.subarray(0, 4).toString(), 'NXTC');

  // ...and imports back.
  await page.evaluate((id) => window.neutro.db.del('saves', id), id);
  await page.click('.game .more');
  const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#sheet .row:has-text("Import save file")')]);
  await chooser2.setFiles(sav);
  await until(page, async () => (await savedCounter(page, id)) === 3, 'imported');
  assert.deepEqual(errors, []);
}));

test('restoring a backup from the game’s menu leaves the game first, so the restore sticks', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE, acceptDownloads: true }));
  await addCart(page);
  await chooseSaveType(page);
  const { id } = await state(page);
  await pressA(page, 3);
  await until(page, async () => (await savedCounter(page, id)) === 3, 'counter 3 saved');
  await menu(page, 'Exit to library');
  const file = await backUpAll(page);
  await page.click('.game .play');
  await untilPlaying(page);
  await pressA(page, 2);
  await until(page, async () => (await savedCounter(page, id)) === 5, 'counter 5 saved');

  // Restore the older save while the game runs: it used to write its own save back at the next pause.
  await menu(page, 'Settings');
  await restoreFrom(page, file);
  await page.waitForSelector('#library:not([hidden])', { timeout: 5000 });
  await until(page, async () => (await savedCounter(page, id)) === 3, 'restored');
  const earlier = await page.evaluate((id) => window.neutro.db.all('backups', window.neutro.db.forGame(id))
    .then((bs) => bs.map((b) => new DataView(b.data.buffer, b.data.byteOffset).getUint32(4, true))), id);
  assert.ok(earlier.includes(5), 'the replaced save is kept under Earlier saves');
  await page.click('.game .play');
  await untilPlaying(page);
  assert.deepEqual(await counterBits(page), [true, true, false, false], 'the game uses the restored save');
  await menu(page, 'Exit to library');
  assert.equal(await savedCounter(page, id), 3, 'still the restored save after leaving the game');

  // New install: adding the game starts it, and the player restores from the game's menu.
  const fresh = await open(await b.newContext({ ...PHONE }));
  await addCart(fresh.page);
  await chooseSaveType(fresh.page);
  await menu(fresh.page, 'Settings');
  await restoreFrom(fresh.page, file);
  await fresh.page.waitForSelector('#library:not([hidden])', { timeout: 5000 });
  await fresh.page.click('.game .play');
  await untilPlaying(fresh.page);
  assert.deepEqual(await counterBits(fresh.page), [true, true, false, false], 'new install plays the restored save');
  assert.equal(await savedCounter(fresh.page, id), 3);
  assert.deepEqual([...errors, ...fresh.errors], []);
}));

test('a save write that fails just before a pause is recovered from the resume point', T, async () => {
  const server2 = await serve(8127, siteWithFaultyStorage());
  const b = await webkit.launch();
  try {
    const ctx = await b.newContext({ ...PHONE });
    const { page, errors } = await open(ctx, 'http://localhost:8127/Neutroemu/');
    await addCart(page);
    await chooseSaveType(page);
    const { id } = await state(page);
    await pressA(page);
    await until(page, async () => (await savedCounter(page, id)) === 1, 'counter 1 saved');

    // The next save writes fail (a full phone, a lost storage connection): the game reaches
    // counter 2, the player is told, then switches away. Only the resume point gets written.
    await setFault(page, { fail: ['saves'] });
    await pressA(page);
    await until(page, async () => (await page.textContent('#toast')).includes('Couldn’t write the save'), 'the failure reported');
    await setHidden(page, true);
    await until(page, () => page.evaluate((id) => window.neutro.db.get('states', [id, 0]).then(Boolean), id), 'resume point written');
    assert.equal(await savedCounter(page, id), 1, 'the stored save is still the older one');
    await setFault(page, {});
    await page.close(); // iOS kills the suspended app

    // Next launch: the resume point holds the only copy of counter 2. It must not be dropped as stale.
    const again = await open(ctx, 'http://localhost:8127/Neutroemu/');
    await again.page.click('.game .play');
    await untilPlaying(again.page);
    assert.deepEqual(await counterBits(again.page), [false, true, false, false], 'resumed with counter 2');
    assert.equal(await savedCounter(again.page, id), 2, 'counter 2 is now the stored save');
    assert.deepEqual([...errors, ...again.errors], []);
  } finally {
    await b.close();
    server2.closeAllConnections();
    server2.close();
  }
});

test('an IR cartridge (Pokémon HG/SS, B/W, B2/W2) reads an imported 512 KB save, saves, and keeps it across a restart', T, () => withBrowser(async (b) => {
  const ctx = await b.newContext({ ...PHONE, acceptDownloads: true });
  const { page, errors } = await open(ctx);
  const id = await addIrCartWithSave(page, 41);
  await page.click('.game .play');
  await untilPlaying(page);
  assert.ok(isGreen(await irBox(page)), 'IR chip answered at boot');
  assert.ok(await loadedBox(page), 'found the imported save');
  assert.deepEqual(await counterBits(page), [true, false, false, true], 'counter 41 from the imported save');
  await pressA(page);
  await until(page, async () => (await savedCounter(page, id, 0x100)) === 42, 'saved through the IR chip');

  // Exit, close the app, reopen it and start from the in-game save alone (no resume point).
  await menu(page, 'Exit to library');
  await page.waitForSelector('#library:not([hidden]) .game');
  await page.close();
  const again = await open(ctx);
  await again.page.click('.game .more');
  await again.page.click('#sheet .row:has-text("Restart from the beginning")');
  await untilPlaying(again.page);
  assert.ok(await loadedBox(again.page));
  assert.deepEqual(await counterBits(again.page), [false, true, false, true], 'counter 42 after the restart');

  // The stored save is the imported file with only the counter changed, and exports as raw bytes.
  await menu(again.page, 'Exit to library');
  await again.page.waitForSelector('#library:not([hidden]) .game');
  await again.page.click('.game .more');
  await again.page.click('#sheet .row:has-text("Export save file")');
  const [dl] = await Promise.all([again.page.waitForEvent('download'), again.page.click('#sheet .row:has-text("Save to Files")')]);
  const sav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neutro-ir-')), 'out.sav');
  await dl.saveAs(sav);
  assert.ok(fs.readFileSync(sav).equals(irSave(42)), 'exported .sav: 512 KB, the imported bytes plus the new counter');

  // The save chip log of that last run: cold boot, the IR chip check, then the save read through
  // the IR pass-through (see core/src/spi_log.rs).
  await again.page.waitForFunction(() => !document.getElementById('sheet').open);
  await again.page.click('.game .more');
  await again.page.click('#sheet .row:has-text("Export save chip log")');
  const [dl2] = await Promise.all([again.page.waitForEvent('download'), again.page.click('#sheet .row:has-text("Save to Files")')]);
  const log = path.join(path.dirname(sav), 'log.txt');
  await dl2.saveAs(log);
  const text = fs.readFileSync(log, 'utf8');
  const fnv = irSave(42).reduce((h, b) => Math.imul(h ^ b, 0x01000193) >>> 0, 0x811c9dc5).toString(16).toUpperCase().padStart(8, '0');
  for (const s of ['game code INXT', 'cold boot', `save 524288 bytes fnv1a ${fnv} ir true`, 'ARM9 sent 08 00 n=2 reply 00 AA', 'ARM9 sent 00 03 00 01 00 00 00 00 .. n=13 reply 00 FF FF FF FF 4E 58 54 43 2A'])
    assert.ok(text.includes(s), `${s} in the log:\n${text}`);
  assert.deepEqual([...errors, ...again.errors], []);
}));

test('an IR game’s resume point from before the IR fix is set aside: it starts from its imported save', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  const id = await addIrCartWithSave(page, 41);
  const imported = sha256(irSave(41));

  // Recreate what the core left behind before the fix, when it treated every cartridge as
  // non-IR, as it still does for game codes not starting with "I": start this cart once with its
  // stored game code changed, then leave. The cart fails its IR check and doesn't see its save,
  // as Black 2 did, and the resume point records that. Then put the code back and drop the `ir`
  // mark, which resume points from before the fix don't have.
  const setCode = (code) => page.evaluate(async ([id, code]) => {
    const rom = await window.neutro.db.get('roms', [id, 0]);
    rom.set([...code].map((c) => c.charCodeAt(0)), 0xc);
    await window.neutro.db.put('roms', rom, [id, 0]);
  }, [id, code]);
  await setCode('XNXT');
  await page.click('.game .play');
  await untilPlaying(page);
  assert.ok(!isGreen(await irBox(page)) && !(await loadedBox(page)), 'stuck, as before the fix');
  assert.deepEqual(await counterBits(page), [false, false, false, false]);
  await menu(page, 'Exit to library');
  await page.waitForSelector('#library:not([hidden]) .game');
  await setCode('INXT');
  await page.evaluate(async (id) => {
    const st = await window.neutro.db.get('states', [id, 0]);
    delete st.ir;
    await window.neutro.db.put('states', st, [id, 0]);
  }, id);
  assert.equal(await storedSaveHash(page, id), imported, 'the stuck game never touched the save');

  await page.click('.game .play');
  await untilPlaying(page);
  assert.match(await page.textContent('#toast'), /resume point was made before this update/);
  assert.ok(isGreen(await irBox(page)), 'IR chip answered at boot');
  assert.ok(await loadedBox(page), 'imported save in use');
  assert.deepEqual(await counterBits(page), [true, false, false, true], 'counter 41');
  await pressA(page);
  await until(page, async () => (await savedCounter(page, id, 0x100)) === 42, 'saves again');
  assert.deepEqual(errors, []);
}));

test('a resume point from before the IR fix still resumes a game that isn’t IR', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await addCart(page);
  await chooseSaveType(page);
  const { id } = await state(page);
  await pressA(page, 2);
  await menu(page, 'Exit to library');
  await page.waitForSelector('#library:not([hidden]) .game');
  await page.evaluate(async (id) => {
    const st = await window.neutro.db.get('states', [id, 0]);
    delete st.ir;
    await window.neutro.db.put('states', st, [id, 0]);
  }, id);
  await page.click('.game .play');
  await untilPlaying(page);
  assert.equal(await page.textContent('#toast'), 'Resumed where you left off');
  assert.deepEqual(await counterBits(page), [false, true, false, false]);
  await menu(page, 'Exit to library');
  await page.waitForSelector('#library:not([hidden]) .game');
  await page.click('.game .more');
  await page.waitForSelector('#sheet .row:has-text("Export save file")');
  assert.equal(await page.locator('#sheet .row:has-text("Export save chip log")').count(), 0, 'no save chip log for other games');
  assert.deepEqual(errors, []);
}));

test('a tap shorter than a frame still reaches the game', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await addCart(page);
  await chooseSaveType(page);
  const { id } = await state(page);
  // Press and release back to back: both reach the worker before the next frame runs.
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('KeyX');
    await page.waitForTimeout(150);
  }
  await until(page, async () => (await savedCounter(page, id)) === 5, 'all five taps counted');
  assert.deepEqual(errors, []);
}));

test('fast-forward keeps the controls responsive, and its silence isn’t counted as an underrun', T, () => withBrowser(async (b) => {
  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await page.setInputFiles('#add-file', STRESS);
  await untilPlaying(page);
  await menu(page, 'Settings');
  await page.selectOption('#sheet select[aria-label="Fast-forward speed"]', '6');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.neutro.state().playing);
  const audio = () => page.evaluate(() => window.neutro.state().audioStats);
  await until(page, async () => (await audio()).underruns !== undefined, 'an audio report');
  const underruns = (await audio()).underruns;

  const ff = await region(page, 'ff');
  await page.mouse.click(ff.x, ff.y);
  await page.waitForTimeout(1500);
  // How long the worker takes to answer a message: what a button press waits for.
  const replies = await page.evaluate(async () => {
    const t = [];
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      await window.neutro.call('clockOffset');
      t.push(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 37));
    }
    return t.sort((a, b) => a - b);
  });
  const fastFps = await page.evaluate(() => window.neutro.state().lastStats.fps);
  assert.ok(replies[7] < 30, `median reply while fast-forwarding: ${replies[7].toFixed(0)} ms (was about 50)`);
  assert.ok(fastFps > 75, `fast-forward runs faster than real time (${fastFps.toFixed(0)} fps)`);

  await page.mouse.click(ff.x, ff.y);
  await page.waitForTimeout(2500); // sound refills and plays again; the worklet reports each second
  assert.equal((await audio()).underruns, underruns, 'no underrun from turning fast-forward on and off');
  assert.deepEqual(errors, []);
}));

test('the menu opens at once, and Resume waits for the pause to be written', T, async () => {
  const server2 = await serve(8128, siteWithFaultyStorage());
  const b = await webkit.launch();
  try {
    const { page, errors } = await open(await b.newContext({ ...PHONE }), 'http://localhost:8128/Neutroemu/');
    await addCart(page);
    const { id } = await state(page);
    const resumePoint = () => page.evaluate((id) => window.neutro.db.get('states', [id, 0]).then(Boolean), id);
    await setFault(page, { delay: { states: 1500 } }); // a slow phone writing the 5 MB resume point

    const m = await region(page, 'menu');
    const t0 = Date.now();
    await page.mouse.click(m.x, m.y);
    await page.waitForSelector('#sheet[open]');
    const ms = Date.now() - t0;
    assert.ok(ms < 1000, `menu shown after ${ms} ms; it used to wait for the write`);
    assert.equal(await resumePoint(), false, 'the resume point is still being written');

    // Resume straight away: emulation must not restart until the pause is written, or the
    // resume point could capture a later moment than the save written with it.
    await page.click('#sheet .row:has-text("Resume")');
    const before = await shownTop(page);
    await page.waitForTimeout(500);
    assert.equal(await shownTop(page), before, 'still stopped while the pause is written');
    await until(page, resumePoint, 'resume point written', 4000);
    await until(page, async () => (await shownTop(page)) !== before, 'running again');
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
    server2.closeAllConnections();
    server2.close();
  }
});

test('works offline after the first launch, including starting a stored game', T, () => withBrowser(async (b) => {
  const ctx = await b.newContext({ ...PHONE });
  const { page, errors } = await open(ctx);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await addCart(page);
  await menu(page, 'Exit to library');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);

  const saved = siteDir;
  siteDir = null; // the server now refuses every request: nothing can come from the network
  try {
    const off = await open(ctx);
    await off.page.click('.game .play');
    await untilPlaying(off.page);
    assert.ok((await fps(off.page)) > 50, 'runs offline');
    // The browser's own update check for sw.js fails offline and logs that; nothing else may.
    assert.deepEqual([...errors, ...off.errors].filter((e) => !/Failed to load resource/.test(e)), []);
  } finally {
    siteDir = saved;
  }
}));

test('an update installs in the background and is applied only outside a game', T, () => withBrowser(async (b) => {
  // Version 2: the same build with a different version stamp.
  const v2 = fs.mkdtempSync(path.join(os.tmpdir(), 'neutro-v2-'));
  fs.cpSync(siteDir, v2, { recursive: true });
  const v1Version = fs.readFileSync(path.join(siteDir, 'sw.js'), 'utf8').match(/const VERSION = '(\w+)'/)[1];
  for (const f of ['sw.js', 'app.js']) {
    const p = path.join(v2, f);
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll(v1Version, 'v2test00000'));
  }

  const { page, errors } = await open(await b.newContext({ ...PHONE }));
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForTimeout(8500); // past the launch window where updates apply automatically
  await addCart(page);
  await page.evaluate(() => { window.sameDocument = true; });

  const v1 = siteDir;
  siteDir = v2; // "push" a new version
  try {
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r.waiting), null, { timeout: 20_000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.sameDocument), true, 'no reload during play');
    assert.equal((await state(page)).playing, true, 'still playing');
    assert.equal(await page.evaluate(() => window.neutro.version), v1Version);

    await menu(page, 'Exit to library');
    await page.waitForSelector('#update:not([hidden])');
    await Promise.all([page.waitForEvent('load'), page.click('#update')]);
    await page.waitForFunction(() => window.neutro);
    assert.equal(await page.evaluate(() => window.neutro.version), 'v2test00000', 'running the new version');
    assert.equal(await page.locator('.game').count(), 1, 'library and game kept across the update');
    assert.deepEqual(errors, []);
  } finally {
    siteDir = v1;
  }
}));
