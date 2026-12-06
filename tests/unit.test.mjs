// Unit tests for the page's pure modules. Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { KEY, dpad, face, computeInput, regionAt, gamepadKeys, DEFAULT_PAD } from '../web/input.js';
import { computeLayout } from '../web/layout.js';
import { crc16, parseHeader, parseBanner, normaliseSave, SAVE_TYPES } from '../web/rom.js';

// ------------------------------------------------------------------ input mapping

test('d-pad: four directions, diagonals, dead zone', () => {
  const r = 100;
  assert.equal(dpad(0, -80, r), KEY.UP);
  assert.equal(dpad(0, 80, r), KEY.DOWN);
  assert.equal(dpad(-80, 0, r), KEY.LEFT);
  assert.equal(dpad(80, 0, r), KEY.RIGHT);
  assert.equal(dpad(60, -60, r), KEY.UP | KEY.RIGHT);
  assert.equal(dpad(-60, 60, r), KEY.DOWN | KEY.LEFT);
  assert.equal(dpad(80, -20, r), KEY.RIGHT, '14° off axis is not a diagonal');
  assert.equal(dpad(5, 5, r), 0, 'centre dead zone');
  // Opposite directions can never be pressed together.
  for (let a = 0; a < 360; a += 3) {
    const k = dpad(Math.cos((a * Math.PI) / 180) * 90, Math.sin((a * Math.PI) / 180) * 90, r);
    assert.ok(k, `angle ${a} presses something`);
    assert.ok(!((k & KEY.LEFT) && (k & KEY.RIGHT)) && !((k & KEY.UP) && (k & KEY.DOWN)));
  }
});

test('face buttons: nearest button, combos between neighbours, dead centre', () => {
  const r = 100;
  assert.equal(face(62, 0, r), KEY.A);
  assert.equal(face(0, 62, r), KEY.B);
  assert.equal(face(0, -62, r), KEY.X);
  assert.equal(face(-62, 0, r), KEY.Y);
  assert.equal(face(40, 40, r), KEY.A | KEY.B, 'between A and B presses both');
  assert.equal(face(-40, -40, r), KEY.X | KEY.Y);
  assert.equal(face(0, 0, r), 0);
  assert.equal(face(100, 100, r), 0, 'corner of the box is outside every button');
});

const regions = [
  { name: 'menu', kind: 'button', x: 150, y: 400, w: 40, h: 40 },
  { name: 'mic', kind: 'hold', x: 200, y: 400, w: 40, h: 40 },
  { name: 'L', kind: 'key', key: KEY.L, x: 0, y: 400, w: 100, h: 40 },
  { name: 'dpad', kind: 'dpad', x: 0, y: 460, w: 150, h: 150 },
  { name: 'face', kind: 'face', x: 240, y: 460, w: 150, h: 150 },
  { name: 'touch', kind: 'screen', x: 0, y: 200, w: 256 * 1.5, h: 192 * 1.5 },
];

test('computeInput: buttons, sliding between them, multi-touch', () => {
  const at = (x, y, start = regionAt(regions, x, y)) => ({ x, y, start });
  // Right on the d-pad + A on the face cluster at the same time.
  let r = computeInput([at(75 + 50, 535), at(315 + 46, 535)], regions);
  assert.equal(r.keys, KEY.RIGHT | KEY.A);
  assert.equal(r.touch, null);
  // A touch that began on the d-pad and slid onto L now presses L (sliding between buttons).
  r = computeInput([{ x: 50, y: 420, start: 'dpad' }], regions);
  assert.equal(r.keys, KEY.L);
  // A touch that began in empty space and slid onto a button presses it.
  r = computeInput([{ x: 315, y: 535 - 46, start: null }], regions);
  assert.equal(r.keys, KEY.X);
  // Menu never produces keys; mic is held only while its own touch is down.
  r = computeInput([at(170, 420), at(220, 420)], regions);
  assert.equal(r.keys, 0);
  assert.deepEqual([...r.held], ['mic']);
});

test('computeInput: a thumb drifting just past the d-pad or face buttons still presses them', () => {
  let r = computeInput([{ x: 150 + 12, y: 535, start: 'dpad' }], regions);
  assert.equal(r.keys, KEY.RIGHT);
  r = computeInput([{ x: 240 + 150 + 12, y: 535, start: 'face' }], regions);
  assert.equal(r.keys, KEY.A);
  assert.equal(regionAt(regions, 150 + 12, 535), 'dpad', 'a touch starting just outside counts too');
});

test('computeInput: the stylus maps to DS pixels, clamps, and never presses buttons', () => {
  const start = 'touch';
  let r = computeInput([{ x: 0, y: 200, start }], regions);
  assert.deepEqual(r.touch, [0, 0]);
  r = computeInput([{ x: 383, y: 487, start }], regions);
  assert.deepEqual(r.touch, [255, 191]);
  r = computeInput([{ x: 192, y: 344, start }], regions);
  assert.deepEqual(r.touch, [128, 96]);
  // Dragged off the screen and over the d-pad: still the stylus, clamped to the edge.
  r = computeInput([{ x: 75, y: 535, start }], regions);
  assert.equal(r.keys, 0);
  assert.deepEqual(r.touch, [50, 191]);
});

test('gamepad: positional default mapping, stick as d-pad, remapping', () => {
  const pad = (pressed, axes = [0, 0]) => ({ buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })), axes });
  assert.equal(gamepadKeys(pad([0])), KEY.B, 'bottom face button is DS B');
  assert.equal(gamepadKeys(pad([1])), KEY.A, 'right face button is DS A');
  assert.equal(gamepadKeys(pad([2, 3])), KEY.Y | KEY.X);
  assert.equal(gamepadKeys(pad([4, 5, 8, 9])), KEY.L | KEY.R | KEY.SELECT | KEY.START);
  assert.equal(gamepadKeys(pad([12, 15])), KEY.UP | KEY.RIGHT);
  assert.equal(gamepadKeys(pad([], [0.9, 0.05])), KEY.RIGHT);
  assert.equal(gamepadKeys(pad([], [0.2, 0.2])), 0, 'stick dead zone');
  assert.equal(gamepadKeys(pad([0]), { ...DEFAULT_PAD, A: 0, B: 1 }), KEY.A, 'remapped');
});

// ------------------------------------------------------------------ layout

const DEVICES = [
  ['iPhone SE (3rd gen)', 375, 667, { t: 20, r: 0, b: 0, l: 0 }],
  ['iPhone 13 mini', 375, 812, { t: 50, r: 0, b: 34, l: 0 }],
  ['iPhone 13/14', 390, 844, { t: 47, r: 0, b: 34, l: 0 }],
  ['iPhone 14 Pro / 15 Pro', 393, 852, { t: 59, r: 0, b: 34, l: 0 }],
  ['iPhone 15 Pro Max', 430, 932, { t: 59, r: 0, b: 34, l: 0 }],
];
const rot = ([n, w, h, i]) => [`${n} landscape`, h, w, { t: 0, r: i.t, b: i.b ? 21 : 0, l: i.t }];
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const within = (r, W, H, ins) => r.x >= ins.l - 1 && r.y >= ins.t - 1 && r.x + r.w <= W - ins.r + 1 && r.y + r.h <= H - ins.b + 1;

for (const [name, W, H, ins] of [...DEVICES, ...DEVICES.map(rot)]) {
  for (const mode of H > W ? ['stacked'] : ['wide', 'stacked']) {
    test(`layout: ${name}, ${mode}`, () => {
      const L = computeLayout(W, H, ins, { mode });
      for (const s of [L.top, L.bottom]) {
        assert.ok(within(s, W, H, ins), 'screen inside the safe area');
        assert.ok(Math.abs(s.w / s.h - 4 / 3) < 0.02, 'screen keeps 4:3');
        assert.ok(s.w >= 256 * 0.85, `screen big enough (${s.w}px wide)`);
      }
      assert.ok(!overlap(L.top, L.bottom), 'screens do not overlap');
      const ctls = Object.entries(L.controls);
      for (const [n, r] of ctls) {
        assert.ok(within(r, W, H, ins), `${n} inside the safe area`);
        assert.ok(Math.min(r.w, r.h) >= 30, `${n} big enough to hit`);
        assert.ok(!overlap(r, L.top) && !overlap(r, L.bottom), `${n} clear of the screens`);
      }
      for (let i = 0; i < ctls.length; i++) for (let j = i + 1; j < ctls.length; j++) {
        assert.ok(!overlap(ctls[i][1], ctls[j][1]), `${ctls[i][0]} overlaps ${ctls[j][0]}`);
      }
      const minPad = W > H && mode === 'wide' ? 112 : 120; // the wide deck trades a little pad for screen
      assert.ok(L.controls.dpad.w >= minPad && L.controls.face.w >= minPad, `pads are thumb-sized (${L.controls.dpad.w})`);
      if (W > H) {
        // Landscape: compact pads (a 190 pt d-pad made every press a long reach), and the
        // default layout's screens clearly bigger than the stacked column's.
        assert.ok(L.controls.dpad.w <= 150 && L.controls.face.w <= 150, `pads compact (${L.controls.dpad.w})`);
        const scale = L.top.w / 256;
        if (mode === 'wide') assert.ok(scale >= 1.15, `wide screens big enough (${scale.toFixed(2)}x)`);
        // Pads where thumbs rest: the bottom part of each side.
        for (const p of [L.controls.dpad, L.controls.face]) assert.ok(p.y + p.h / 2 > H * 0.5, 'pad in the lower half');
        assert.ok(L.controls.dpad.x + L.controls.dpad.w / 2 < W * 0.25 && L.controls.face.x + L.controls.face.w / 2 > W * 0.75, 'pads at the sides');
      }
    });
  }
}

test('layout: iPhone 14 Pro landscape uses the width (screens were 317 pt with 51 pt bars beside them)', () => {
  const ins = { t: 0, r: 59, b: 21, l: 59 };
  const L = computeLayout(852, 393, ins);
  assert.ok(L.top.w + L.bottom.w >= 0.9 * (852 - 59 - 59), `screens span ${L.top.w + L.bottom.w} of 734 pt`);
});

test('layout: swap puts the touchscreen where the top screen was', () => {
  const a = computeLayout(390, 844, { t: 47, r: 0, b: 34, l: 0 });
  const b = computeLayout(390, 844, { t: 47, r: 0, b: 34, l: 0 }, { swap: true });
  assert.deepEqual(b.bottom, a.top);
  assert.deepEqual(b.top, a.bottom);
});

// ------------------------------------------------------------------ ROM header and saves

function fakeHeader({ code = 'NXTC', arm9 = 0x200, secure = null } = {}) {
  const h = new Uint8Array(secure ? 0x4008 : 0x200);
  h.set(new TextEncoder().encode('TESTGAME'), 0);
  h.set(new TextEncoder().encode(code), 0xc);
  new DataView(h.buffer).setUint32(0x20, arm9, true);
  if (secure) h.set(secure, 0x4000);
  new DataView(h.buffer).setUint16(0x15e, crc16(h.subarray(0, 0x15e)), true);
  return h;
}

test('header: id, title, code, CRC check', () => {
  const info = parseHeader(fakeHeader());
  assert.equal(info.title, 'TESTGAME');
  assert.equal(info.code, 'NXTC');
  assert.match(info.id, /^NXTC-[0-9a-f]{4}$/);
  assert.equal(info.encrypted, false);
  const bad = fakeHeader();
  bad[0] ^= 1;
  assert.throws(() => parseHeader(bad), /isn’t a DS game/);
  assert.throws(() => parseHeader(new Uint8Array(100)), /too small/);
});

test('header: secure area states', () => {
  const enc = (bytes) => parseHeader(fakeHeader({ arm9: 0x4000, secure: new Uint8Array(bytes) })).encrypted;
  assert.equal(enc([0xff, 0xde, 0xff, 0xe7, 0xff, 0xde, 0xff, 0xe7]), false, 'decrypted dump');
  assert.equal(enc([0, 0, 0, 0, 0, 0, 0, 0]), false, 'homebrew, zero-filled');
  assert.equal(enc([0x12, 0x9a, 0x44, 0x01, 0x77, 0x31, 0xc2, 0x05]), true, 'encrypted dump');
});

test('header: the real test cartridge', { skip: !fs.existsSync('testcart/build/testcart.nds') && 'testcart not built' }, () => {
  const info = parseHeader(new Uint8Array(fs.readFileSync('testcart/build/testcart.nds')).subarray(0, 0x4008));
  assert.equal(info.code, 'NXTC');
  assert.equal(info.encrypted, false);
});

test('banner: icon pixels and English title', () => {
  const b = new Uint8Array(0x840);
  const dv = new DataView(b.buffer);
  dv.setUint16(0x220 + 2, 0x001f, true); // palette entry 1 = red
  b[0x20] = 0x01; // first pixel of tile 0 = colour 1
  const title = 'My Game\nSubtitle';
  for (let i = 0; i < title.length; i++) dv.setUint16(0x340 + i * 2, title.charCodeAt(i), true);
  const { name, icon } = parseBanner(b);
  assert.equal(name, 'My Game');
  assert.deepEqual([...icon.subarray(0, 4)], [255, 0, 0, 255]);
  assert.equal(icon[7], 0, 'colour 0 is transparent');
});

test('saves: raw sizes accepted, DeSmuME footer stripped, junk rejected', () => {
  for (const t of SAVE_TYPES.filter((t) => t.len)) assert.equal(normaliseSave(new Uint8Array(t.len)).length, t.len);
  const dsv = new Uint8Array(0x10000 + 122);
  dsv.set(new TextEncoder().encode('|-DESMUME SAVE-|'), dsv.length - 16);
  assert.equal(normaliseSave(dsv).length, 0x10000);
  assert.throws(() => normaliseSave(new Uint8Array(1000)), /isn’t a DS save/);
});
