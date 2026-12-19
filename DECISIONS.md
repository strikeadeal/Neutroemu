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

## 2. How Neutroemu builds on Dust

**Call: vendor Dust's emulator crates unchanged (bar five marked patches) and write a small
Rust crate of our own around them; don't use Dust's web frontend.**

- `dust/` is a squashed `git subtree` of kelpsyberry/dust at `76d79f2` (2025-12-17), with its
  `LICENSE` and `README`. Only `dust/core`, `dust/render/soft-2d` and `dust/render/soft-3d`
  are compiled. The rest (desktop app, Dust's web frontend, GPU renderers) is kept so a subtree
  pull stays clean, but isn't built.
- `core/` (`neutro-core`) is the wasm module: it owns the `Emu`, the synchronous 3D renderer
  (`render3d.rs`), the clock (`rtc.rs`), the save-type database (`gamedb.rs`, compiled from
  Dust's `game_db.json` by `build.rs`) and savestates. It exports plain C functions (`nx_*`)
  and the page reads the framebuffer, audio and save straight out of wasm memory.
- The pinned nightly in `rust-toolchain.toml` (`nightly-2025-12-17`) matches the Dust commit.
  Dust needs nightly; a later nightly (2026-12-05) already broke one of its dependencies.

Alternatives considered:
- *Dust's own web frontend (wasm-bindgen + webpack + TypeScript).* Needs shared memory and so
  cross-origin isolation (section 1), and its UI isn't built for phones. Its useful parts
  (worker pacing, save handling) were small enough to redo for iOS.
- *wasm-bindgen for our crate.* Adds a CLI whose version must match the library exactly, plus
  generated JS glue. The interface is about 25 functions taking numbers and pointers, so raw
  exports are simpler, smaller and have nothing to keep in sync.
- *Forking Dust on GitHub instead of a subtree.* A fork is a second repository to keep in step;
  the subtree keeps everything in one repo that builds from a plain clone.

### The five patches to Dust

All marked `Neutroemu patch` / `Neutroemu addition` in the source; `git diff c7776a4 d3490c4 --
dust` shows them in full.

| File | Change | Why |
| --- | --- | --- |
| `core/src/cpu/interpreter/arm9/arm/mem.rs` | `PLD` is a no-op instead of `todo!()` | A cache hint; the panic killed homebrew built with newer compilers |
| `core/src/cpu/arm7/bus/fallback.rs` | ARM7 sleep mode approximated as halt instead of `todo!()` | Games sleep when the lid closes; the panic crashed them |
| `core/src/ds_slot/rom/normal.rs` | Direct boot treats an all-zero or `E7FFDEFF` secure area as already decrypted | devkitPro homebrew has one; Dust refused to start it without a BIOS |
| `core/src/emu/input.rs` | `set_lid_closed`: drives the hinge bit and raises the lid-opened interrupt | Dust had no lid API |
| `core/src/ds_slot.rs` | `spi_trace`: optional record of AUXSPI writes and slot owner changes | The save chip log for IR games (section 5, item 8); temporary |

### Updating Dust

```sh
git subtree pull --prefix dust https://github.com/kelpsyberry/dust main --squash
# Resolve conflicts in the five patched files (search for "Neutroemu").
# Set rust-toolchain.toml to a nightly from around the new upstream commit date.
cargo test --release --manifest-path core/Cargo.toml   # core + test cartridge
scripts/build.sh && npm test && npm run bench           # app tests and speed
```

Update the commit hash in `README.md` (Credit) and section 1 above. If Dust changes its
savestate format, old savestates and resume points stop loading. The app says so and cold-boots
from the in-game save, which is stored separately and never affected.

## 3. Performance design

**Call: everything heavy in one dedicated worker, the page only does input and layout.**

- `emu-worker.js` owns the wasm instance. It paces frames with `setTimeout` against the DS's
  59.83 Hz and resynchronises after a stall instead of fast-forwarding. When frames are due
  it runs them back to back for at most 8 ms, then reads its messages (input, menu) before
  carrying on. It carries on through a `MessageChannel`, because a chained `setTimeout(0)`
  waits about 4 ms in a WebKit worker (measured), which would cost fast-forward a third of
  its speed. The first version ran up to 4 × the fast-forward multiple of frames per batch.
  On the stress cart that left input waiting 50-150 ms behind the batch when
  fast-forwarding; now it's 8-16 ms, at the same speed. A press and release that both
  arrive between two frames are latched, so the game still sees the press for one frame.
  Each finished frame (both screens, 384 KB) is copied into one of two
  buffers that ping-pong between worker and page: the page draws it with `putImageData` and
  sends the buffer back. If both buffers are out because the page is busy, that frame just
  isn't shown; emulation and sound carry on and memory stays bounded. Audio goes from the
  worker straight to the AudioWorklet over a `MessageChannel`. Saves are written to IndexedDB
  from the worker. The page can be busy (a menu, a layout change) without the game slowing
  down, and the game can be busy without the controls lagging.
- *Why not draw from the worker with `transferControlToOffscreen`* (the first version did):
  in WebKit 26.6 it crashed the whole web process, intermittently during long play (after
  28 s to 3 min of the stress cart) and within seconds when the canvases were resized
  (rotating: crashes after 8 and 20 rotations). With drawing disabled, or with the page
  drawing instead, 60 rotations and a 4-minute soak ran clean. Whether iOS shares this bug is
  unknown, but the page-side path uses only the oldest, most-used canvas API and costs well
  under a millisecond per frame. The rotation e2e test now checks the visible canvases.
- *Why 2D canvas, not WebGL:* two 256×192 uploads per frame cost well under a millisecond, and
  CSS `image-rendering` does the scaling (sharp or smooth). WebGL would add context-loss
  handling on iOS (it happens on backgrounding) for no measurable gain.
- *Why `setTimeout` and not `requestAnimationFrame`:* rAF follows the display (120 Hz on
  ProMotion iPhones, not the DS's 59.83 Hz) and belongs to the page, which would put the frame
  clock back on the main thread. The worker's own timer keeps DS time; the audio buffer
  absorbs the small mismatch with the display (section 9).
- No frame skipping: Dust doesn't support it, and the measured headroom makes it unnecessary
  on recent phones. On a phone that can't keep up the game runs slower than real time.
- Wasm SIMD is off (slower in JavaScriptCore, section 1). Release build: `opt-level=3`,
  fat LTO, one codegen unit, `panic=abort`. The wasm file is 1.5 MB.

Measured in the app (WebKit, iPhone 13 emulation, `npm run bench`, 20 s each after 2.5 s):

| Program | fps (avg / min) | Emulation ms per frame | Headroom | Audio underruns | Audio buffered |
| --- | --- | --- | --- | --- | --- |
| testcart | 59.8 / 58.9 | 3.0 | 5.6× | 0 | 42–72 ms |
| testcart-stress | 59.8 / 59.0 | 11.5 | 1.45× | 0 | 23–69 ms |
| DSPONG | 59.9 / 58.9 | 1.9 | 8.6× | 0 | 43–71 ms |
| rockwrestler | 59.8 / 58.9 | 2.9 | 5.8× | 0 | 49–79 ms |

(The per-second fps samples read 58.9 when a 1-second window happens to hold 59 frames. An
earlier run, before drawing moved to the page, had one underrun on rockwrestler in 20 s.)
These are slower per frame than the uncapped core benchmark in section 1 (stress 11.5 ms vs
8.5 ms) because here the page, WebKit's compositor and audio share the same 4-core machine.

## 4. BIOS and firmware

See section 1. Summary: nothing bundled, nothing needed for normal dumps. `bios7.bin` is asked
for only when a dump's secure area is encrypted (detected from the header), with the reason
shown. Optional `bios9.bin` and `firmware.bin` can be added in Settings. They're stored in
IndexedDB (`kv`) and only passed into the emulator.

## 5. Saving

**Call: several independent layers, each of which survives the others failing.**

1. **In-game save, written while playing.** The core flags the save chip dirty; the worker
   writes the whole save to IndexedDB 300 ms after the game stops writing, or at most 1.5 s
   after the first unwritten change. It's written directly from the worker and the write is
   reported done only when the transaction commits. So a kill at any moment loses at most about
   1.5 s of save activity (in practice a game's "Saving…" message lasts longer than that).
2. **Resume point** (savestate slot 0), written on every pause: backgrounding, locking, calls,
   the app switcher, leaving the game. Each pause also force-writes the in-game save first, so
   the two always match.
3. **The resume point can't undo a save.** A savestate embeds the save chip's contents. If the
   app is killed after the game saved but before the next pause, the resume point holds an
   older save than the one stored. On load the worker compares the two byte for byte and, if
   they differ, discards the resume point and cold-boots from the newer save. (This was a real
   data-loss bug in the first version; the kill test covers it.)
   The reverse also happens: if the save write at a pause fails (full storage, a lost
   connection) but the resume point is written, the resume point holds the *newer* save, and
   discarding it lost that progress. So each save write and resume point carries a generation
   number (one more per save write attempt, kept by the worker). On load, a resume point with a
   higher generation than the stored save has its save stored first, then resumes. Records from
   before this have no generation and keep the old rule. (Found by the review; tested by
   injecting write failures into a copy of the site.)
4. **Earlier saves:** a copy of the save is kept before anything replaces it (game start,
   import, restore, loading a savestate), the last 8 per game.
5. **Files you keep:** a whole-library JSON backup and per-game `.sav` export/import (raw
   save, compatible with other emulators; `.dsv` footers are stripped on import). The library
   shows when saves changed since the last backup. A backup counts only once the file has been
   shared or downloaded: opening the backup sheet and closing it doesn't clear the reminder.
   Restoring a backup while a game is loaded leaves the game first. While a game runs, the
   worker's emulated save chip is the true copy and every pause writes it out, so a restore
   written behind its back was overwritten at the next pause (a new install was hit hardest:
   adding a game starts it, so the restore was replaced by a blank save).
6. **Storage:** IndexedDB, with `navigator.storage.persist()` requested when a game is added.
   The game file is stored as 8 MB byte chunks, not a Blob: WebKit refuses Blobs in IndexedDB
   in Private Browsing (and in Playwright's WebKit).
7. **Lost connections:** WebKit can drop the IndexedDB connection (storage process restart;
   on iOS, typically after time in the background). Every operation reconnects and retries
   once, so a save written after that still lands. Found by the offline test.
8. **Infrared (IR) cartridges** (game code "I…": Pokémon HG/SS `IPK*`/`IPG*`, B/W
   `IRB*`/`IRA*`, B2/W2 `IRE*`/`IRD*`, plus Walk with Me `IMW*` and Active Health `IA8P`). An
   IR chip sits between the DS and the FLASH save: every FLASH command goes out behind `00h`,
   and `08h` asks the IR chip for its ID (`AAh`). Reported: Black 2 (`IREO`), with a 512 KB
   melonDS `.sav` imported, stopped at boot on "The save data could not be accessed. Please
   turn the power off and reinsert the Game Card."

   *Diagnosis.* No commercial ROM was available, so the game itself wasn't traced. The chip was
   traced through the core with Black 2's game code and a 512 KB save holding `MELONSAV` at
   `0x100` (bytes sent → bytes back):

   | Command, as an IR game sends it | Before the fix | After |
   | --- | --- | --- |
   | IR ID `08 00` | `FF FF` | `00 AA` |
   | Status `00 05 00` | `FF FF FF` (busy, write-enabled, forever) | `00 FF 00` (idle) |
   | Read `0x100`: `00 03 00 01 00` + 8 | all `FF` | `…` `MELONSAV` |
   | Write enable, then status | `FF` | status `02` |
   | Page write `0x100` (`00 0A …`), then read | all `FF`; save buffer unchanged, never dirty | the new bytes, in the save buffer, flagged dirty |

   - **Cause, observed in code:** `make_spi` built every FLASH chip with Dust's IR handling off
     (`false`). Upstream Dust's frontends pass `game_code as u8 == b'I'`; melonDS picks its IR
     cartridge type from the same letter. With IR off, the `00h` prefix reaches the FLASH chip
     as an unknown command, so everything after it answers `FFh` (high-Z).
   - **Why an error rather than "New game" (inferred):** a factory-fresh chip also reads `FFh`
     everywhere, and a new cartridge offers a new game. What a real cartridge never does is
     report busy forever or answer the wrong IR ID. The game's boot check must fail on one of
     those (which one can't be told without the ROM). REVIEW.md had predicted an empty chip.
   - **Save type and format, observed:** the 524,288-byte file passes `normaliseSave` as is and
     resolves to FLASH 512 KB from its length (`SaveType::from_len`). `IREO`, like all 46
     "I" codes in the game database, is FLASH. `make_spi` copies the bytes unchanged. melonDS
     writes raw saves, so no conversion is needed. A manual Save type choice can't cause this:
     the IR rule doesn't depend on it.
   - **The imported save was never at risk, observed:** every FLASH command that changes the
     chip needs the write-enable latch, which only `06h` as the first byte of a transfer sets.
     An IR game always sends `00h` first. The trace shows the buffer untouched; each pause
     rewrote the stored save with those same bytes. Earlier saves kept its "before import" and
     "start" copies as usual.
   - **The resume point, observed in code:** importing deletes the resume point, so the first
     start cold-booted into the error. The next pause then stored a resume point of the error
     screen whose save matches the stored one, so every later start resumed onto the error.
     A fixed core would load it too (`has_ir` isn't in the savestate) and stay on the error.

   *Fix.* `Core::new` passes `game_code as u8 == b'I'` to `make_spi`, which hands it to Dust's
   FLASH device. Only FLASH chips take it (every "I" game is FLASH), and other games get
   exactly what they got before. The game code alone decides, with no per-game option: it's the
   rule Dust and melonDS use, and no "I" game without an IR chip is known. No savestate format
   change: `has_ir` is `#[savestate(skip)]`, and the IR state Dust does save was already there.

   *Older resume points.* Every savestate record now carries `ir: true`. When an IR game's
   resume point lacks it, it was made before the fix and holds a game that has already failed
   its save check, so the worker discards it and cold-boots from the in-game save, and the app
   says why ("Started from your in-game save: the resume point was made before this update
   fixed saving in this game."). The in-game save is untouched (the usual generation check runs
   first). Other games' resume points load as before, mark or not. Savestate slots 1–3 aren't
   touched: they're loaded only by choice.

   *Rejected:* refusing every resume point made before the fix (the coreVersion check), which
   would cost every other game its resume point for nothing. Detecting the error screen in the
   state, which can't be done reliably. Leaving it to "Restart from the beginning", which the
   player would have to know about. Moving the old resume point to a savestate slot, which
   could overwrite one of the player's. A per-game IR option, a save converter and melonDS
   savestate (`.ml1` …) import: not needed to save.

   *Risk left:* a player who reached play in an IR game before the fix (if any game booted
   past its check) loses the unsaved play in that resume point. The game couldn't have saved
   it in-game then either.

   Tests: `core/tests/ir_save.rs` (fails on the old core), the IR testcart (`INXT`) in
   `core/tests/testcart.rs` and in three e2e tests. See VERIFICATION.md.

   *Follow-up: past the error, but no CONTINUE.* On the phone, Black 2 now boots to its menu
   with NEW GAME and no CONTINUE. The player's melonDS file checks out as a valid B2/W2 save
   (footer CRC-16 at `0x25FA2` and the trainer block's CRC match, per PKHeX's layout), so the
   save isn't the problem. Checked and ruled out, from source:
   - *The SDK's IR save routine.* The decompiled NitroSDK (`ntrtwl/NitroSDK`, as used by
     `pret/pokeheartgold`) has an `IRC_SUPPORT` build of `CARDi_CommArray` for the backup type
     HG/SS asks for (`CARD_BACKUP_TYPE_FLASH_4MBITS_EX`, vendor `0xFF`): one `00h` per
     command, then the FLASH command, the last byte with chip-select hold cleared, then
     AUXSPICNT `0000`. `CARD_IdentifyBackup` is an identify request plus a 1-byte read at 0: no
     JEDEC ID read (so the `00`s Dust returns for `9Fh` don't matter there). HG/SS's ARM9 IR
     library (`libirc`) also ends every transfer with a hold-cleared byte. Dust handles all of
     that the way melonDS does; the IR testcart does the same.
   - *The app.* "Import save file" writes the file and deletes the resume point, so the rule
     that promotes a newer resume point's save can't replace it afterwards. The 512 KB file
     resolves to FLASH 512 KB and reaches the chip byte for byte.
   - Not ruled out: anything Black 2 (TWL-SDK, DSi-enhanced) does differently from that SDK,
     and anything outside the save chip.

   So the next step needs the real game, which only the player has. **Save chip log
   (diagnostic, temporary):** for "I" games the core records every AUXSPICNT/AUXSPIDATA write
   (a fifth Dust patch, `DsSlot::spi_trace`, off unless started) and `core/src/spi_log.rs`
   folds it into one line per transfer: CPU, first bytes sent, length, first replies, a sum of
   the data, and a checksum of the save the chip was given. It's stored at each pause and
   exported from the game's options ("Export save chip log"). Other games don't start it and
   don't show the row. Remove it, the patch and the row once Black 2 is confirmed.

Storage facts that shape this (from WebKit's published policy, not measured here): a Home
Screen web app has its own storage, separate from Safari's, and isn't subject to Safari's
7-day cap on script-writable storage for sites you don't visit. Deleting the app from the Home
Screen deletes its storage, which is why the backup file exists. Safari tabs are subject to the
cap, so the installed app is the recommended way to play.

Alternatives: *OPFS* (Origin Private File System) would work too, but IndexedDB is older and
better-trodden on iOS, and each save is small. *localStorage* is synchronous, page-only (not
available in workers) and capped at about 5 MB. *Writing the save only on pause* is what
Dust's web build does (every second); that loses saves when iOS kills a suspended app without
warning.

## 6. Controls

**Call: hit-testing in JavaScript against a computed layout, on one permanent set of pointer
listeners.**

- Lesson, *buttons dead after a screen change*: the control elements are drawn with
  `pointer-events: none`. One set of `pointerdown/move/up/cancel` listeners on the player is
  attached once for the app's lifetime, and every touch is resolved against `regions`, which
  are recomputed with the layout on every resize and rotation. No listener is ever added,
  removed or covered by a newly shown element, so nothing can leave the controls dead. The
  pause overlay and menu are the only things that take input from the game, and both release
  all held buttons first.
- Multi-touch: each pointer is tracked separately; the d-pad and buttons read every active
  pointer each time any one moves. Sliding a thumb between buttons works without lifting. The
  d-pad has 8 directions with a dead zone; the face cluster presses two buttons when a thumb
  sits between them (A+B, B+Y...).
- Touchscreen: a touch that starts on the bottom screen is the stylus until it lifts, even if
  it slides off the edge (clamped), so a fast stroke doesn't jump to a button.
- Bluetooth controllers through the Gamepad API, mapped by position (works for Xbox,
  PlayStation, Switch Pro and MFi) and remappable. Keyboard for iPad or a Bluetooth keyboard.
- Mic: a hold button that sends noise, which is what "blow into the mic" games read. Real mic
  capture was left out (permission prompt, little use).
- Lid: in the menu. RTC: follows the phone's local time; a per-game offset is kept when a game
  or the player sets the clock.
- Layouts are computed in `layout.js` and unit-tested for five iPhone sizes in both
  orientations: nothing overlaps a screen or another control, and everything stays inside the
  safe area.
  - Portrait: screens stacked, controls below.
  - Landscape (default, changed after testing on a real iPhone): screens side by side across
    the top at about 1.2-1.5x DS size, with a control deck below. The d-pad and face buttons
    (112-140 pt) sit in the bottom corners where thumbs rest, and L/R sit right next to them.
    The screens are sized first, over a 112 pt deck, and the pads take the height left over.
    Sizing the pads first (126 pt on an iPhone 14 Pro) left the screens height-bound at 317 pt
    with 51 pt of empty space beside each (reported from a 14 Pro). Now they're 339 pt and span
    92% of the safe width. The remaining side bars are iOS's 59 pt safe-area margins around the
    Dynamic Island, which the game shouldn't sit under. 112 pt still gives about 139 pt of touch
    area with the 12% extra reach below. Filling the width completely would need 93 pt pads.
    The first version stacked the screens in a centre column, which caps them at about 0.97x
    on a 393 pt tall screen. It also filled the side columns with a 190 pt d-pad and face
    cluster, so every press was a long reach. The unit tests now require the default landscape
    screens to be at least 1.15x and the pads at most 150 pt, in the lower half, at the sides,
    and on a 14 Pro the screens to span at least 90% of the safe width.
  - Landscape, stacked: still available (Menu → Screens side by side, off), with the same
    compact pads.
  - The d-pad and face buttons also respond 12% past their drawn edge, so a drifting thumb
    doesn't drop the press. The touchscreen is checked first, so this extra reach never takes
    a stylus touch.

Alternatives: per-element touch handlers (the classic cause of dead buttons after a layout
change, and they can't do sliding); a canvas-drawn controller (works, but loses CSS styling and
accessibility for no gain).

## 7. Viewport and safe areas

- Lesson, *the standalone viewport is shorter than the screen*: with `viewport-fit=cover`
  and a `black-translucent` status bar, iOS sometimes shows the installed app's page shorter
  than the screen by the status bar's height (793 of 852 pt on an iPhone), and paints the strip
  below in the page's background colour.
  - **First attempt, wrong:** the first version assumed the page still covered the whole
    screen and sized the app to the physical screen. A screenshot from a real iPhone showed the
    page really was cut at 793 pt, so the bottom 59 pt of controls (select, start) were out of
    sight.
  - **Now:** the app is exactly the area iOS shows (`position: fixed; inset: 0`), and
    everything is laid out inside it. It's re-measured whenever that can change: a
    `ResizeObserver` on the app, `orientationchange` (again 350 ms later, because iOS reports
    stale sizes at first), `pageshow`, returning to the foreground, and closing a menu.
  - When iOS shortens the view, nothing is cut off, and the player's background is the same
    colour iOS paints in the strip, so it doesn't show as a band. When iOS gives the full
    height back, the layout follows.
  - Players then found that a double tap made the app fill the screen, so iOS can re-measure;
    it just doesn't at launch. Other projects trace this to an iOS 26 WebKit regression (WebKit
    bug 301108): fixed content stops at the short edge. Their common fix makes the page at least
    as tall as the screen in the installed app, and iOS then gives it the full viewport:
    `html.standalone { min-height: min(100lvh, calc(100% + env(safe-area-inset-top))) }`.
    The `100lvh` cap keeps a page that already fills the screen from scrolling. The class comes
    from `navigator.standalone`, because `display-mode` is reported as unreliable on iOS.
  - Evidence is limited. The fix was reported working in the iOS 26.2 simulator, and none of
    the projects I found had confirmed it on a phone. It's harmless if it doesn't work: the
    layout above still keeps everything visible.
  - Toggling the viewport meta tag was decided against: one project tested it on a phone and
    found it only moved the gap to the top.
  - Settings shows the shown size against the screen size, to diagnose it on a phone.
  - An e2e test runs the installed app in that shortened state.
- Lesson, *menus must fit*: on an iPhone the menu sheet collapsed to a 71 pt strip (just its
  padding), showing one option at a time. A percentage `max-height` inherited inside the
  `<dialog>` resolved to 0 in iOS's WebKit. Linux WebKit resolves it correctly, so this
  couldn't be reproduced here. The sheet now scrolls itself, with its height capped in pixels
  from the measured view, and has no percentage heights inside. The e2e test checks that the
  menu shows at least five options at once in portrait, landscape and the shortened state.
- Lesson, *a dialog has browser limits too*: WebKit caps a modal `<dialog>` at
  `max-width: calc(100% - 6px - 2em)`, which left the menu 355 pt wide on a 393 pt iPhone 14
  Pro, floating 19 pt from each edge while touching the bottom. `max-width: none` makes it span
  the screen (up to 560 pt in landscape).
  - `showModal()` also focused the first row, and iOS drew the focus ring on Resume as if it
    were already chosen. The sheet now takes focus itself; Tab and a keyboard still reach every
    row.
  - The sheet slides up (0.28 s) and its backdrop fades in, except with Reduce Motion on.
    Closing is instant, so a tap on Resume gets straight back to the game.
  - The e2e test checks the width, the animation and the focus.
- Safe areas: `env(safe-area-inset-*)` is read through a hidden probe element and passed to the
  layout, so screens and controls avoid the notch, Dynamic Island and home indicator in both
  orientations. Settings shows the measured screen size and insets, to check on a real phone.
- `user-scalable=no`, `touch-action: none` and `overscroll-behavior: none` on the player stop
  double-tap zoom, pinch and rubber-banding mid-game.

## 8. Interruptions

- Lesson, *calls, backgrounding and locking must pause cleanly*: `visibilitychange` (hidden),
  `pagehide`, and the AudioContext leaving the `running` state (iOS interrupts audio for a
  call or Siri, sometimes without the page being hidden) all call the same pause: stop emulation, release
  held buttons, write the save, write the resume point. It's idempotent, so several of them
  firing is harmless. `blur` (Control Centre) releases held buttons so nothing sticks.
- Coming back shows "Paused, tap to continue" instead of resuming by itself: the player may
  not be ready, and the tap is also what iOS needs to restart audio.
- The in-game menu doesn't wait for the pause to be written: emulation stops at once and the
  menu shows while the save and the 5 MB resume point are written (it used to wait about
  90 ms in the container for that, longer on a phone). The worker handles messages one at a
  time, in order, so anything chosen in the menu (Resume, savestates, Exit) runs only after
  that write. That keeps the resume point and the save written with it from the same moment.
- Screen Wake Lock is held while playing (feature-detected) so the phone doesn't dim and lock
  mid-game.
- Tested: the backgrounding test checks the pause, that emulation really stops, the save and
  resume point writes, and a clean resume. The kill test checks a `SIGKILL` of every browser
  process (the closest available stand-in for iOS killing the app).

## 9. Audio

- Lesson, *iOS needs a tap*: the AudioContext is created and resumed inside the tap that
  starts a game, and again on any tap if iOS has suspended it. When a game is ready but audio
  isn't, the "Tap to start" overlay supplies the gesture.
- Lesson, *the silent switch*: where Safari supports it, `navigator.audioSession.type` is set
  to `ambient`, so games are silent with the switch on silent, like other games and apps.
  Settings → "Play sound in silent mode" switches to `playback`. Where the API is missing
  (older iOS), Safari's default applies and the switch silences Web Audio. Unverified on a
  phone.
- Lesson, *no crackle*: samples go from the worker to an AudioWorklet ring buffer (32,768 Hz
  in, the device rate out, linear interpolation). The worklet aims for 70 ms buffered and
  nudges its playback rate by up to ±0.5% to stay there, so small clock differences never
  build up into gaps or overflow, and the main thread is never involved. If the buffer runs dry
  it waits until it's refilled to the target before playing again (a clean gap rather than a
  burst of crackle), and counts the underrun (shown with Settings → Show stats).
- Fast-forward mutes audio rather than speeding it up. Turning it on or off resets the
  buffer, so the sound stops at once and the deliberate silence isn't counted as an underrun.

Alternatives: scheduling `AudioBufferSourceNode`s from the page (Dust's approach): every
main-thread hiccup becomes a click. `ScriptProcessorNode`: deprecated and runs on the main
thread.

## 10. Offline and updates

- The service worker caches every file of one deploy under that deploy's version (a hash of
  the files, stamped by `scripts/build.sh`), so the page, worker and wasm always come from the
  same build. Files are fetched with `?v=<version>`, because GitHub Pages' CDN serves files
  with a 10-minute cache and a new worker could otherwise cache a stale mix.
- A new version installs in the background and **waits**. It's applied only when no game is
  loaded: automatically if it arrives within 8 seconds of launch, otherwise via an "Update
  ready" button in the library. A killed app starts on the new version next time. Saves,
  games and settings live in IndexedDB, untouched by updates.
- Bug found by the tests: on a first visit the new worker briefly looks like a *waiting update*
  while it takes control, and the page reloaded itself, sometimes in the middle of adding the
  first game. An update now requires a worker waiting behind a different active one.
- All paths are relative and the manifest's `id`, `start_url` and `scope` are `./`, so it works
  under `/Neutroemu/` (and any other path).

## 11. Hosting

GitHub Pages, deployed by `.github/workflows/deploy.yml` on push to `main` after the Rust,
unit and end-to-end tests pass. No custom headers, backend or secrets are needed, and the app
loads nothing from any other origin at runtime (no CDNs, fonts or analytics).

## 12. Testing approach

- `testcart/` is a GPL test cartridge written for this project (C, built with stock
  `arm-none-eabi-gcc`): it shows held keys, the touch position, the lid state and a save
  counter on its bottom screen, writes the counter to an EEPROM save when A is pressed, plays a
  tone, and draws a 3D scene. Tests read its screen back as pixels, so they check the whole
  path (touch → page → worker → core → game → framebuffer → test).
- Rust tests (`core/tests/testcart.rs`): keys on both CPUs, touch and lid, EEPROM saves
  written and reloaded, savestates round-trip including the embedded save, garbage and
  mismatched savestates rejected, audio rate.
- End-to-end in WebKit (`tests/e2e.test.mjs`, iPhone 13 emulation): see
  [VERIFICATION.md](VERIFICATION.md). Each test fails on any console error.
- The tests were checked against planted bugs: a save that's never flushed, a stale resume
  point accepted, A mapped to B, an update applied mid-game, and a non-DS file accepted. Each
  made the intended test fail.

## 13. What was decided against

- **Commercial-game testing here:** no legal source of commercial ROMs, and none was supplied.
- **A JIT:** Dust is an interpreter; iOS doesn't allow web pages to generate native code
  anyway (wasm is compiled once by the browser).
- **Threads / cross-origin isolation:** section 1.
- **A bundler, framework or npm runtime dependencies:** plain ES modules (about 1,600 lines of
  JavaScript); nothing to update or audit, and the deployed files are the source files.
