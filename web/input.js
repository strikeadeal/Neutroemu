// Pure input mapping: touches/keyboard/gamepad -> DS key mask + touchscreen position.
// Bit layout matches Dust's `Keys` (core) so the mask goes to the core unchanged.

export const KEY = { A: 1, B: 2, SELECT: 4, START: 8, RIGHT: 16, LEFT: 32, UP: 64, DOWN: 128, R: 256, L: 512, X: 1 << 16, Y: 1 << 17 };

// D-pad: each direction is active within ±67.5° of its axis, so diagonals get 45° sectors.
// `r` is the pad's radius; a small centre dead zone stops jitter.
export function dpad(dx, dy, r) {
  const len = Math.hypot(dx, dy);
  if (len < r * 0.18) return 0;
  const t = 0.38 * len;
  let k = 0;
  if (dx > t) k |= KEY.RIGHT; else if (dx < -t) k |= KEY.LEFT;
  if (dy > t) k |= KEY.DOWN; else if (dy < -t) k |= KEY.UP;
  return k;
}

// Face buttons sit at 0.62r from the cluster centre (A right, B bottom, X top, Y left).
// The nearest one is pressed; a touch roughly between two neighbours presses both, which is
// how you'd roll a thumb across two real buttons.
const FACE = [[KEY.A, 0.62, 0], [KEY.B, 0, 0.62], [KEY.X, 0, -0.62], [KEY.Y, -0.62, 0]];
export function face(dx, dy, r) {
  const x = dx / r, y = dy / r;
  if (Math.hypot(x, y) < 0.22) return 0;
  const d = FACE.map(([k, bx, by]) => [k, Math.hypot(x - bx, y - by)]).sort((a, b) => a[1] - b[1]);
  if (d[0][1] > 0.9) return 0;
  return d[1][1] - d[0][1] < 0.2 ? d[0][0] | d[1][0] : d[0][0];
}

const inside = (r, x, y, slop = 0) => x >= r.x - slop && x < r.x + r.w + slop && y >= r.y - slop && y < r.y + r.h + slop;
// How far past its edge a control still responds: thumbs drift. Never for the touchscreen.
const slop = (r) => (r.kind === 'dpad' || r.kind === 'face' ? r.w * 0.12 : r.kind === 'screen' ? 0 : 6);

// regions: [{ name, kind: 'key'|'dpad'|'face'|'screen'|'hold'|'button', key?, x, y, w, h }] in
// priority order: where regions (with their slop) overlap, the first one wins.
// pointers: [{ x, y, start }] where `start` is the name of the region the touch began on.
//
// Rules: a touch that began on the touchscreen is the stylus (clamped to the screen, never a
// button). Any other touch presses whatever control is under it *now*, so sliding between
// buttons works. 'hold' regions (the mic) are active while a touch that began on them is held.
export function computeInput(pointers, regions) {
  let keys = 0, touch = null, held = new Set();
  for (const p of pointers) {
    const start = regions.find((r) => r.name === p.start);
    if (start?.kind === 'screen') {
      const tx = Math.floor(((p.x - start.x) / start.w) * 256), ty = Math.floor(((p.y - start.y) / start.h) * 192);
      touch = [Math.min(255, Math.max(0, tx)), Math.min(191, Math.max(0, ty))];
      continue;
    }
    if (start?.kind === 'hold' || start?.kind === 'button') {
      if (start.kind === 'hold') held.add(start.name);
      continue;
    }
    const r = regions.find((r) => (r.kind === 'key' || r.kind === 'dpad' || r.kind === 'face') && inside(r, p.x, p.y, slop(r)));
    if (!r) continue;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, rad = Math.min(r.w, r.h) / 2;
    keys |= r.kind === 'key' ? r.key : r.kind === 'dpad' ? dpad(p.x - cx, p.y - cy, rad) : face(p.x - cx, p.y - cy, rad);
  }
  return { keys, touch, held };
}

export function regionAt(regions, x, y) {
  return regions.find((r) => inside(r, x, y, slop(r)))?.name ?? null;
}

// Keyboard (Bluetooth keyboards, desktop testing). Values are KEY bits.
export const KEYBOARD = {
  ArrowUp: KEY.UP, ArrowDown: KEY.DOWN, ArrowLeft: KEY.LEFT, ArrowRight: KEY.RIGHT,
  KeyX: KEY.A, KeyZ: KEY.B, KeyS: KEY.X, KeyA: KEY.Y, KeyQ: KEY.L, KeyW: KEY.R,
  Enter: KEY.START, ShiftRight: KEY.SELECT, Backspace: KEY.SELECT,
};

// Gamepad API "standard" mapping, positional: the right-hand button of the controller's
// diamond is DS A, bottom is B, top is X, left is Y. Remappable: map[dsKeyName] = button index.
export const DEFAULT_PAD = { A: 1, B: 0, X: 3, Y: 2, L: 4, R: 5, SELECT: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

export function gamepadKeys(gp, map = DEFAULT_PAD) {
  let k = 0;
  for (const [name, idx] of Object.entries(map)) if (gp.buttons[idx]?.pressed) k |= KEY[name];
  const [ax = 0, ay = 0] = gp.axes;
  if (Math.hypot(ax, ay) > 0.5) k |= dpad(ax, ay, 1);
  return k;
}
