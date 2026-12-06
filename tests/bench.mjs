// Real-time benchmark in WebKit: plays each game in the actual app (iPhone 13 emulation) and
// reports frame rate, emulation time per frame (and so the headroom over real time), and audio
// underruns / buffer level as measured by the AudioWorklet.
//
// Usage: node tests/bench.mjs [game.nds ...] [--seconds N]
// Defaults to the two test cartridges (testcart/build.sh). Your own games can be passed for a
// local run; nothing is copied or uploaded.
import path from 'node:path';
import { webkit, devices } from 'playwright';
import { serve } from './serve.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const si = args.indexOf('--seconds');
const seconds = si >= 0 ? Number(args.splice(si, 2)[1]) : 20;
const roms = args.length ? args : ['testcart.nds', 'testcart-stress.nds'].map((f) => path.join(ROOT, 'testcart/build', f));
const FRAME_MS = 1000 / 59.8261;

const server = await serve(8128);
const rows = [];
for (const rom of roms) {
  const b = await webkit.launch();
  try {
    const page = await (await b.newContext({ ...devices['iPhone 13'] })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://localhost:8128/Neutroemu/');
    await page.waitForFunction(() => window.neutro);
    await page.setInputFiles('#add-file', rom);
    await page.waitForFunction(() => window.neutro.state().playing || !document.querySelector('#paused').hidden, null, { timeout: 30_000 });
    if (await page.isVisible('#paused')) await page.click('#paused');
    await page.waitForTimeout(2500); // settle: compile, first stats, audio buffer fill
    const u0 = await page.evaluate(() => window.neutro.state().audioStats.underruns ?? 0);
    const samples = [];
    for (let i = 0; i < seconds; i++) {
      await page.waitForTimeout(1000);
      samples.push(await page.evaluate(() => { const s = window.neutro.state(); return { ...s.lastStats, ...s.audioStats }; }));
    }
    const avg = (k) => samples.reduce((a, s) => a + (s[k] ?? 0), 0) / samples.length;
    const busy = avg('busy');
    rows.push({
      game: path.basename(rom),
      'fps avg': avg('fps').toFixed(1),
      'fps min': Math.min(...samples.map((s) => s.fps ?? 0)).toFixed(1),
      'ms/frame': busy.toFixed(2),
      'max speed': `${Math.round((FRAME_MS / busy) * 100)}%`,
      underruns: (samples.at(-1).underruns ?? 0) - u0,
      'audio ms': `${Math.min(...samples.map((s) => s.bufferedMs ?? 0)).toFixed(0)}–${Math.max(...samples.map((s) => s.bufferedMs ?? 0)).toFixed(0)}`,
      errors: errors.length,
    });
  } finally {
    await b.close();
  }
}
server.close();
console.log(`WebKit, ${seconds} s each, after 2.5 s to settle. "max speed" = real-time frame time / emulation time per frame.`);
console.table(rows);
