# Decision log

Each section states the call, the evidence, the alternatives and why they lost. Measurements
were taken in this repository's cloud container on 2026-12-06 unless marked otherwise.

## 1. Can Dust carry it? (evaluation, done before any app code)

**Verdict: yes for speed, unproven for your specific commercial game.** I went ahead. The
speed evidence is strong. Commercial compatibility can't be measured without commercial ROMs,
which I can't legally obtain or use here, so that is the first thing to check on your phone
(see `VERIFICATION.md`).

### How Dust's web build is structured (upstream `76d79f2`, 2025-12-17)

- A Cargo workspace: `core` (`dust-core`, the whole emulator), `render/soft-2d` and
  `render/soft-3d` (software renderers), `render/wgpu-*` (GPU renderers, desktop only), and
  two frontends, `frontend/desktop` (imgui + wgpu) and `frontend/web`.
- `frontend/web/crate` is a `wasm-bindgen` cdylib built by `wasm-pack` through webpack, with a
  TypeScript UI. It needs **nightly Rust** (`core` uses `portable_simd`, `adt_const_params`,
  ...) and rebuilds `std` (`-Zbuild-std`) because it compiles with
  `+atomics,+bulk-memory,+mutable-globals` and **shared linear memory**.
- The emulator runs in a worker paced by `setTimeout`. The **3D renderer runs on a second
  wasm thread** that shares memory with the emulator and spin-waits on atomics. Frames are
  posted to the page and drawn with WebGL. Audio chunks are posted to the page and scheduled
  as `AudioBufferSourceNode`s. The save is posted to the page every second.
- Its `_headers` file sets `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy`
  (Netlify) because shared memory requires cross-origin isolation.

### What it needs to run commercial games

- **No BIOS or firmware in the normal case.** Dust boots games directly ("direct boot"), has
  a high-level emulation (HLE) of both BIOSes' system calls built in, and generates a default
  firmware image in code.
- **One exception: ROM dumps whose secure area is still encrypted.** Dust needs the ARM7 BIOS
  to decrypt the first 2 KB of the game before direct boot (the KEY1 table lives in the BIOS).
  Dumps with a decrypted secure area (most dumps from common tools) don't need it. The app
  detects this case, explains it, and lets you add your own `bios7.bin` once. It's kept on the
  phone and never uploaded. Adding `bios7.bin` + `bios9.bin` also switches Dust from HLE to the
  real BIOS code, which is slightly more accurate.
- **Freely distributable replacements don't help here.** The open-source replacement BIOSes
  (e.g. the DraStic/melonDS "FreeBIOS") implement the system calls but don't contain the KEY1
  table, and Dust's built-in HLE already covers the system calls. So nothing is bundled.
- Firmware: Dust's generated firmware works. Your own firmware dump can be added (optional) for
  your nickname and settings.

### Compatibility and accuracy, measured with freely distributable programs

| Program | Licence | Result |
| --- | --- | --- |
| [rockwrestler](https://github.com/RockPolish/rockwrestler) (hardware test ROM: ARMv4/ARMv5 CPU, IPC sync/FIFO/IRQ, divider, square root, WRAMCNT, VRAMCNT, TCM) | published for emulator testing | **23/23 tests "OK"**, plus the initial-state register dump |
| [DSPONG](https://github.com/dbeef/pong-ds) (libnds homebrew game) | GPL-3.0 | Boots to its title screen and runs; correct graphics. Needed a Dust patch (below) |
| `testcart/` (this repo, GPL-3.0): keys incl. X/Y via the ARM7, touch via the touchscreen SPI, lid, EEPROM saves via the cartridge SPI, a PSG tone, 3D | GPL-3.0 | All features work; used by the automated tests |
| `testcart-stress` (same source, `-DSTRESS`): 1,800 textured, alpha-blended triangles per frame, **both CPUs busy 100% of every frame** | GPL-3.0 | Correct output; the worst-case speed benchmark |
| armwrestler (CPU instruction tester) | — | Not run: its public source is missing its font file and can't be assembled |

Dust's own `TODO.md` lists what it lacks: 3D shadow polygons and anti-aliasing, Wi-Fi, RTC
alarms, sleep mode, the GBA slot, NAND saves. Games depending on those will misbehave.

### Speed in real WebKit

WebKit 26.6 (Playwright's build of the Safari engine, JavaScriptCore with its wasm JITs) on one
core of the container's Intel Xeon @ 2.1 GHz. Uncapped frame times, 1,200-1,800 frames after a
120-frame warm-up. 100% = real time (59.83 fps, 16.7 ms per frame).

| Program | WebKit avg ms/frame | WebKit p99 | Speed (WebKit) | Chromium (V8) | Native x86-64 |
| --- | --- | --- | --- | --- | --- |
| DSPONG | 1.3 | 3 | **1295%** | 1289% | 1243% |
| rockwrestler menu | 2.3 | 4 | **716%** | 389% | 1049% |
| testcart (300 triangles, CPUs halt between frames) | 2.3 | 4 | **726%** | 667% | 910% |
| testcart-stress (worst case) | 8.5 | 14 | **196%** | — | 237% |

Notes:
- JavaScriptCore runs this code at 60-85% of native speed, and faster than V8.
- Wasm SIMD (`+simd128`) made it **slower** in JavaScriptCore (stress: 142% vs 196%), so the
  build is scalar. A side benefit is that the build runs on any iOS with wasm.
- Even the worst case leaves headroom at p99 (14 ms of a 16.7 ms frame) on this server core.
  Recent iPhone cores are faster single-threaded than a 2.1 GHz server core. iPhone 12 (A14)
  and later are roughly 1.4-2x faster in single-thread benchmarks; iPhone XS (A12) is about
  the same. **This is an estimate from benchmark ratios, not a measurement on an iPhone.**
- Real games sit between `testcart` and `testcart-stress`: they halt their CPUs part of each
  frame (cheap for an interpreter), but they also do things the stress cart doesn't (big DMA
  transfers, many 2D sprites and layers, display capture).

### Threads and `SharedArrayBuffer`

Dust's web build **requires** `SharedArrayBuffer` (shared wasm memory for the 3D thread). In
WebKit without COOP/COEP headers `typeof SharedArrayBuffer` is `"undefined"` (checked).
GitHub Pages can't send those headers. The only workaround is a service worker that rewrites
responses to add them (`coi-serviceworker`). That needs an extra page reload on first visit,
and I couldn't verify it on iOS Safari in standalone mode from here.

**Decision: no threads.** Build Dust single-threaded and render the 3D frame on the
emulation thread (`core/src/render3d.rs`). The measurements above are all for this
single-threaded build, and it reaches full speed with room to spare. That removes cross-origin
isolation, the COOP/COEP workaround and its iOS risk.
