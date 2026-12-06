// Pure layout: where the two screens and each control go for a viewport.
// W/H: viewport size in CSS px. ins: safe-area insets {t, r, b, l}.
// mode (landscape only): 'wide' (default: screens side by side across the top, a control deck
// below with the pads in the bottom corners) | 'stacked' (screens in a centre column, controls
// in the side columns). Portrait always stacks. swap: the touchscreen on top / on the left.
// Nothing ever covers a screen, and landscape pads stay compact (112-140 pt): a 190 pt d-pad
// in the first version made every press a long reach.

const rect = (x, y, w, h) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });

export function computeLayout(W, H, ins, { mode = 'wide', swap = false } = {}) {
  const x0 = ins.l, y0 = ins.t, aw = W - ins.l - ins.r, ah = H - ins.t - ins.b;
  const portrait = H >= W;
  let top, bottom, c;

  if (portrait) {
    const ctrlH = Math.min(320, Math.max(230, ah * 0.3));
    const s = Math.min(aw / 256, (ah - ctrlH) / 384);
    const sw = 256 * s, sh = 192 * s, sx = x0 + (aw - sw) / 2;
    top = rect(sx, y0, sw, sh);
    bottom = rect(sx, y0 + sh, sw, sh);
    const cy = y0 + 2 * sh, ch = ah - 2 * sh;
    const P = Math.min(ch - 104, aw * 0.42, 190);
    const padY = cy + 52 + (ch - 104 - P) / 2;
    const shoulderW = Math.min(104, aw * 0.27);
    c = {
      L: rect(x0 + 10, cy + 8, shoulderW, 38),
      R: rect(x0 + aw - 10 - shoulderW, cy + 8, shoulderW, 38),
      menu: rect(x0 + aw / 2 - 66, cy + 8, 40, 38),
      ff: rect(x0 + aw / 2 - 20, cy + 8, 40, 38),
      mic: rect(x0 + aw / 2 + 26, cy + 8, 40, 38),
      dpad: rect(x0 + aw * 0.04, padY, P, P),
      face: rect(x0 + aw * 0.96 - P, padY, P, P),
      select: rect(x0 + aw / 2 - 70, cy + ch - 42, 64, 32),
      start: rect(x0 + aw / 2 + 6, cy + ch - 42, 64, 32),
    };
  } else if (mode === 'wide') {
    // Screens first, as big as fits over a 112 pt deck; the pads then take the height that's left
    // (up to 140). Sizing the pads first (126 on an iPhone 14 Pro) left the screens limited by
    // height with 51 pt bars beside them; now they span 92% of the 14 Pro's safe width.
    const s = Math.min(aw / 512, (ah - 112 - 6) / 192);
    const sw = 256 * s, sh = 192 * s, sx = x0 + (aw - 2 * sw) / 2;
    const P = Math.round(Math.min(140, ah - sh - 6));
    top = rect(sx, y0, sw, sh);
    bottom = rect(sx + sw, y0, sw, sh);
    const by = y0 + sh, py = by + (y0 + ah - by - P) / 2; // the deck below the screens
    const dx = x0 + 8, fx = x0 + aw - 8 - P;
    const ml = dx + P + 12, mr = fx - 12, mc = (ml + mr) / 2; // between the pads
    const shoulderW = Math.min(96, (mr - ml - 150) / 2);
    c = {
      dpad: rect(dx, py, P, P), face: rect(fx, py, P, P),
      L: rect(ml, py, shoulderW, 40), R: rect(mr - shoulderW, py, shoulderW, 40),
      menu: rect(mc - 66, py, 40, 40), ff: rect(mc - 20, py, 40, 40), mic: rect(mc + 26, py, 40, 40),
      select: rect(mc - 70, py + P - 32, 64, 32), start: rect(mc + 6, py + P - 32, 64, 32),
    };
  } else {
    const side = 170;
    const s = Math.min(ah / 384, (aw - 2 * side) / 256);
    const sw = 256 * s, sh = 192 * s, sx = x0 + (aw - sw) / 2, sy = y0 + (ah - 2 * sh) / 2;
    top = rect(sx, sy, sw, sh);
    bottom = rect(sx, sy + sh, sw, sh);
    const sideW = (aw - sw) / 2;
    const P = Math.min(sideW - 24, 140);
    const lx = x0 + (sideW - P) / 2, rx = x0 + aw - sideW + (sideW - P) / 2, py = y0 + ah - P - 8;
    const shoulderW = Math.min(104, sideW - 70);
    c = {
      L: rect(x0 + 10, y0 + 8, shoulderW, 38), R: rect(x0 + aw - 10 - shoulderW, y0 + 8, shoulderW, 38),
      menu: rect(x0 + sideW - 50, y0 + 8, 40, 38), ff: rect(x0 + aw - sideW + 10, y0 + 8, 40, 38),
      dpad: rect(lx, py, P, P), face: rect(rx, py, P, P),
      select: rect(lx + P / 2 - 32, py - 44, 64, 32),
      start: rect(rx + P / 2 - 56, py - 44, 64, 32), mic: rect(rx + P / 2 + 16, py - 44, 40, 32),
    };
  }
  if (swap) [top, bottom] = [bottom, top];
  return { portrait, top, bottom, controls: c };
}
