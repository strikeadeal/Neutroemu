// Pure layout: where the two screens and each control go for a viewport.
// W/H: viewport size in CSS px. ins: safe-area insets {t, r, b, l}.
// mode: 'stacked' (portrait, or landscape with screens in a centre column) | 'side' (landscape,
// screens side by side with controls over their outer corners). swap: show the touchscreen on
// top / on the left.

const rect = (x, y, w, h) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });

export function computeLayout(W, H, ins, { mode = 'stacked', swap = false } = {}) {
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
  } else if (mode === 'side') {
    const s = Math.min(aw / 512, ah / 192);
    const sw = 256 * s, sh = 192 * s, sx = x0 + (aw - 2 * sw) / 2, sy = y0 + (ah - sh) / 2;
    top = rect(sx, sy, sw, sh);
    bottom = rect(sx + sw, sy, sw, sh);
    const P = Math.min(170, ah * 0.45);
    c = {
      L: rect(x0 + 6, y0 + 6, 96, 36), R: rect(x0 + aw - 102, y0 + 6, 96, 36),
      menu: rect(x0 + aw / 2 - 66, y0 + 6, 40, 36), ff: rect(x0 + aw / 2 - 20, y0 + 6, 40, 36), mic: rect(x0 + aw / 2 + 26, y0 + 6, 40, 36),
      dpad: rect(x0 + 6, y0 + ah - P - 6, P, P), face: rect(x0 + aw - P - 6, y0 + ah - P - 6, P, P),
      select: rect(x0 + aw / 2 - 70, y0 + ah - 38, 64, 32), start: rect(x0 + aw / 2 + 6, y0 + ah - 38, 64, 32),
    };
  } else {
    const side = 170;
    const s = Math.min(ah / 384, (aw - 2 * side) / 256);
    const sw = 256 * s, sh = 192 * s, sx = x0 + (aw - sw) / 2, sy = y0 + (ah - 2 * sh) / 2;
    top = rect(sx, sy, sw, sh);
    bottom = rect(sx, sy + sh, sw, sh);
    const sideW = (aw - sw) / 2;
    const P = Math.min(sideW - 20, ah - 120, 190);
    const lx = x0 + (sideW - P) / 2, rx = x0 + aw - sideW + (sideW - P) / 2, py = y0 + (ah - P) / 2;
    const shoulderW = Math.min(104, sideW - 20);
    c = {
      L: rect(x0 + 10, y0 + 8, shoulderW, 38), R: rect(x0 + aw - 10 - shoulderW, y0 + 8, shoulderW, 38),
      dpad: rect(lx, py, P, P), face: rect(rx, py, P, P),
      select: rect(x0 + sideW / 2 - 32, y0 + ah - 40, 64, 32), start: rect(x0 + aw - sideW / 2 - 32, y0 + ah - 40, 64, 32),
      menu: rect(x0 + sideW - 50, y0 + 8, 40, 38), ff: rect(x0 + aw - sideW + 10, y0 + 8, 40, 38),
      mic: rect(x0 + aw - sideW + 10, y0 + ah - 40, 40, 32),
    };
  }
  if (swap) [top, bottom] = [bottom, top];
  return { portrait, top, bottom, controls: c };
}
