# Neutroemu review

**Bottom line:** the save design is careful and mostly holds up. But three ordinary paths can still lose or quietly undo a save: restoring a backup while a game is loaded, a failed save write followed by a pause, and a backup reminder that clears before any file is saved. Fix those first (brief 1). HG/SS and the Black/White games can't save at all, because of a one-line regression (brief 2). Whether Platinum runs well on Dust on an iPhone is still unmeasured; section 7 gives the protocol.

Reviewed: `main` at `cb77a0b`, with Dust at upstream `76d79f2` plus the four patches in DECISIONS.md §2. This is a review only: no code was changed.

## How this was checked

- **Build and existing tests (observed):**
  - Built the core and the site.
  - `cargo test --release`: 11 pass.
  - `npm run test:unit`: 28 pass.
  - `npm run test:e2e`: 11 pass, in Playwright's WebKit 26.6 with iPhone 13 emulation.
  - `npm run bench`: testcart ran at 59.8 fps, 2.0 ms per frame, 824% maximum speed. testcart-stress ran at 59.8 fps, 7.5 ms per frame, 224%. Both had 0 underruns, with 41–74 ms of audio buffered. The machine was a 4-core Xeon container.
- **Code read:**
  - `web/` and `core/src/`;
  - the four Dust patches (`git diff c7776a4 d3490c4 -- dust`);
  - upstream Dust's desktop frontend and its `soft_renderer_3d.rs`;
  - all the docs.
- **Repro scripts:**
  - Written in Playwright WebKit, reusing the e2e helpers.
  - Not committed, because the brief allows only this file. Each bug below gives the steps, so they can be rebuilt as tests.
- **Fault injection:**
  - A copy of the built site whose `db.js` `put` rejects for chosen stores. It can throw a plain error or a `QuotaExceededError`.
  - It is switched on and off from the test over a `BroadcastChannel`, so the page and the worker fail alike.
- **Chip-level check:** a small Rust program, linked against the vendored `dust-core`, that drives its `Flash` save chip directly.
- **Memory:** the RSS of WebKit's web process (`WPEWebProcess`) on Linux.

**Test programs.** All are freely distributable; no commercial game was used.

| Program | Source | Used for |
| --- | --- | --- |
| testcart, testcart-stress | this repo, `testcart/` | saves (EEPROM 8 KB set in the game's options), lid, input, speed |
| DSPONG | [dbeef/pong-ds](https://github.com/dbeef/pong-ds) `eb16452`, GPL-3.0 | real libnds homebrew |
| rockwrestler | [RockPolish/rockwrestler](https://github.com/RockPolish/rockwrestler) `b0067a0` | hardware test ROM; library title |
| crashcart | testcart plus `if (held & 2) VRAMCNT_C = 0x85;` (pressing B maps VRAM bank C to an invalid slot) | the crash path |
| dspong-truncated | DSPONG cut from 265,216 to 100,000 bytes | an incomplete file |
| big128, big300 | testcart padded to 128 MB and 300 MB | Platinum-sized and oversized files; memory |

**Labels.**
- **Observed:** I ran it and saw it.
- **Code:** read in the source, not run.
- **Inferred:** reasoned from the evidence, not checked.
- **Unknown:** no evidence either way.

Everything "observed" was in WebKit on Linux, not on an iPhone.

---

## 1. Summary

The five issues that matter most for a full Platinum run on an iPhone:

1. **Restoring a backup from the in-game menu is undone when you leave the game.** On a new install, adding Platinum starts it straight away, so restoring then leaves a blank save. The progress survives only in the backup file. (Bug 1, observed.)
2. **One failed save write, then a pause, loses progress.** The newer save survives only inside the resume point, and the next launch deletes it. (Bug 2, observed with fault injection.)
3. **The "back up your saves" reminder clears when you open the backup sheet,** whether or not you save the file. It's the only warning that your saves live only on this phone. (Bug 4, observed.)
4. **No one has recorded Platinum running on Dust, and iPhone speed is an estimate.** Compatibility, sustained speed and heat are the biggest unknowns. Section 7 produces the first real evidence. (Unknown.)
5. **A full phone stops the game from starting,** with the raw text "The quota has been exceeded." The app also never checks whether iOS granted persistent storage. (Bug 6, observed with fault injection.)

The most severe bug overall isn't a Platinum issue: HeartGold/SoulSilver, Black/White and Black 2/White 2 can't read or write their saves (bug 3). The fix is one line. *Fixed in `9c49a42`.*

---

## 2. Bugs, ranked by severity

Severity levels:
- **Critical:** loses or overwrites a save.
- **High:** puts a save at risk, or blocks play.
- **Medium:** wrong behaviour that has a workaround.
- **Low:** cosmetic, or performance.

### Bug 1 — Critical: restoring a backup while a game is loaded is undone when you leave the game

**Observed twice** with testcart.

**Steps, existing install:**
1. Add testcart. In the game's options (⋯), set Save type to EEPROM 8 KB; testcart isn't in the save database.
2. Start the game and press A three times. The counter reaches 3 and is saved.
3. Exit to library → Settings → Back up all saves → Save to Files or share….
4. Start the game and press A twice. The counter reaches 5 and is saved.
5. Menu → Settings → Restore from a backup file → choose the file from step 3.
6. Close the sheet, then Menu → Exit to library.

**Expected:** the stored save holds 3, and the game uses it.

**Actual:**
- After step 5, the toast says "Restored 1 save. Games not in the library pick theirs up when you add them." The stored save does hold 3.
- The game keeps running with 5 on screen.
- After step 6, the stored save holds 5 again. The restore is gone, and nothing tells you.

**Steps, new install.** This is the path a player takes when moving from a Safari tab to the Home Screen app (they have separate storage), or after reinstalling:
1. In a fresh profile, add the game. It starts by itself, because `addGame` ends with `play(g)` (`web/app.js:550`).
2. Menu → Settings → Restore from a backup file. The backup holds counter 3.
3. The game still shows 0. The player leaves to restart it: Exit to library, then start the game again.

**Actual:**
- The toast says "Restored 1 save…", and the stored save briefly holds 3.
- After exiting, the stored save is 8,192 bytes of `0xFF`, which is blank.
- Earlier saves holds only a blank copy ("before restoring a backup").
- The restarted game shows 0.
- The restored progress is nowhere on the phone; only the backup file still has it.

**For Platinum (inferred from the same code):**
1. The path is the same without the save-type step, because Platinum is in the database as FLASH 512 KB.
2. The player sees the title screen without Continue, and leaves to restart.
3. The blank 512 KB save then replaces the restored one.

**Evidence:**
- **Repro output:** above.
- **`web/app.js:685-703`:** `restoreBackup` writes to `saves` and deletes the resume point, but never stops or reloads the running game.
- **`web/app.js:789`:** Restore is in Settings, which the in-game menu opens.
- **`web/emu-worker.js:262-268`:** every pause writes the worker's in-memory save (`firstDirty = 1`).

**Likely cause:** one save has two writers. While a game runs, the worker's emulated save chip is the true copy, and every pause writes it out. `restoreBackup` writes to storage behind its back.

**Fix direction:**
- If a game is loaded, run the normal exit before restoring. The exit writes the current save, so `backupSave` keeps it under Earlier saves.
- Then restore, then offer to start the game.
- Apply the same rule to anything else that writes `saves` from the page.

### Bug 2 — Critical: after a failed save write, a pause makes the next launch throw away the newer progress

**Observed** with fault injection.

**Steps:**
1. testcart with EEPROM 8 KB: press A once, so counter 1 is saved.
2. Make writes to the `saves` store fail. On a phone this could be a full disk, or an IndexedDB connection loss that survives the single retry in `web/db.js:36-48`.
3. Press A. The counter is now 2, and a toast shows for 5 s: "Couldn't write the save: injected write failure".
4. Hide the page (backgrounding). `suspend` fails to write the save again, but it does write the resume point, which embeds counter 2.
5. Clear the fault, close and relaunch, and tap the game.

**Expected:** the game comes back with counter 2, or the app says that progress couldn't be kept.

**Actual:**
- The resume point doesn't match the stored save (counter 1), so `load` deletes it and cold-boots at counter 1 (`web/emu-worker.js:99-105`).
- Counter 2 existed only in that resume point.
- Nothing is shown on relaunch.

**Likely cause:**
- `flushSave` catches the error, posts a toast and resolves (`web/emu-worker.js:196-198`), so `suspend` carries on and writes a resume point that is newer than the stored save.
- The resume-point rule (DECISIONS.md §5.3) assumes a mismatch always means the stored save is the newer one. Here it's the reverse.

**Fix direction:**
- **(a)** At a pause, write the save and the resume point in one IndexedDB transaction; `db.tx` already takes several stores. Then they can never diverge.
- **(b)** On a mismatch, never delete a resume point whose embedded save exists nowhere else. Keep it as a recovery savestate and say so.
- **(c)** Make a failed save write a lasting banner that retries, not a 5-second toast.

**For Platinum:** the 512 KB save write is small. The ~5 MB resume point is the write most likely to hit a quota limit. With (a), both fail together and the older matching pair stays.

### Bug 3 — Fixed in `9c49a42` (was Critical for HG/SS, B/W and B2/W2; Platinum is unaffected): infrared cartridges can't reach their saves

**Fixed** in `9c49a42`: the core now turns on Dust's IR handling for game codes starting with "I". Diagnosis, chip trace and the handling of older resume points: DECISIONS.md §5, item 8.

**Observed** at chip level. Then reported on an iPhone with Black 2 (see "Observed effect" below).

**Steps:**
1. Build a 512 KB Dust `Flash` holding "POKESAVE" at `0x100`, configured as `neutro-core` does with `has_ir = false`.
2. Read `0x100` the way infrared (IR) cartridges do: a `00h` prefix, then a `03h` read.
3. Repeat with `has_ir = true`.

**Expected:** "POKESAVE".

**Actual:**

| `has_ir` | Plain read | IR-prefixed read |
| --- | --- | --- |
| `false` (Neutroemu) | "POKESAVE" | eight `0xFF` bytes |
| `true` (upstream Dust) | — | "POKESAVE" |

**Evidence:**
- `core/src/lib.rs:294` always passes `false`.
- Upstream Dust passes `has_ir: game_code as u8 == b'I'` (`dust/frontend/desktop/src/ui.rs:552`).
- [melonDS](https://github.com/melonDS-emu/melonDS/blob/master/src/NDSCart.cpp) picks its IR cartridge type the same way, from the first letter of the game code.
- [GBATEK](https://problemkaputt.de/gbatek.htm) ("DS Cartridge Backup") says IR cartridges share the SPI bus, and FLASH access needs the `00h` prefix.
- The affected game codes are HeartGold `IPK*`, SoulSilver `IPG*`, Black/White `IRB*`/`IRA*`, and Black 2/White 2 `IRE*`/`IRD*`. They are in `dust/game_db.json` as FLASH 512 KB.

**Predicted effect (wrong):** the game sees an empty chip and offers only a new game.

**Observed effect** (reported on an iPhone 14 Pro, Black 2 `IREO`, a 512 KB melonDS save imported): the game stops at boot on "The save data could not be accessed. Please turn the power off and reinsert the Game Card." A new cartridge's chip reads `FFh` everywhere too, so "empty" alone doesn't stop a game. With IR off, the status register also answers `FFh`, which means busy forever, and the IR ID answers `FFh` instead of `AAh`. The boot check fails on one of those (inferred; the game itself wasn't traced, no ROM was available).
- Save writes never land, because `00h` isn't a FLASH command (observed).
- Imported saves aren't damaged (observed at chip level: nothing can set the write-enable latch, so the buffer stays unchanged).
- The resume point stored after the error screen resumed onto the error on every later start. The fix sets such resume points aside for IR games.

**Other cartridge types melonDS treats specially, not changed** (not needed for IR saves):
- "I" codes whose second letter is before "P" (Active Health `IA8P`, Walk with Me `IMW*`): melonDS calls them IR version 1 but routes save commands the same way, so this fix covers them. Untested with the games.
- Learn with Pokémon: Typing Adventure (`UZP*`): melonDS routes its SPI bus to a Bluetooth keyboard transceiver instead of a save chip (`CartRetailBT`, which answers `00h` and stores nothing). Neutroemu gives it the database's 64 KB EEPROM. Untested; the keyboard can't work either way.
- NAND cartridges: still unsupported (section 3).

**Cause:** a regression against upstream, introduced in `make_spi`.

**Fix direction:**
- Set `has_ir` from the first byte of the game code.
- `has_ir` is `#[savestate(skip)]` (`dust/core/src/ds_slot/spi/flash.rs:12-13`), so existing resume points still load, and they pick up the new flag.

### Bug 4 — High: "Back up all saves" marks a backup as done before any file is saved

**Observed.**

**Steps:** Library → Settings → Back up all saves → dismiss the sheet without tapping "Save to Files or share…".

**Expected:** the library still says "Your saves live only on this phone. Back up saves now".

**Actual:** the library says "Last backup Dec 6, 10:33 PM.", and `lastBackupAt` is set.

**Evidence:** `web/app.js:681` calls `setSetting('lastBackupAt', Date.now())` as soon as `offerFile` opens the sheet, not after the file is shared or downloaded.

**Why it's High:** no save is lost by this alone. But it hides the one prompt that protects against deleting the app or iOS clearing its storage (DECISIONS.md §5).

**Fix direction:**
- Record the backup only when `navigator.share` resolves (not on `AbortError`) or when the download fallback runs.
- **Unknown:** whether iOS resolves `share()` if you choose Save to Files and then cancel the Files dialog. Test plan step 10 checks this.

### Bug 5 — High: a different file with the same header silently replaces the game and shares its save

**Observed** with testcart variants.

**Steps:** add testcart, then add testcart-stress or crashcart. These are different programs with the same header and header checksum.

**Expected:** a second library entry, or a question.

**Actual:**
- The stored game file is replaced without asking.
- The library entry and its save stay.
- The new program runs with the old save.

**Evidence:**
- The game id is `code-headerCRC` (`web/rom.js`, `parseHeader`).
- `addGame` overwrites the ROM chunks (`putRom` deletes the old ones first) and merges the `games` record (`web/app.js:523-551`).
- The header checksum covers only the first `0x15E` bytes.

**For Platinum (inferred; I tested no hack):**
1. A ROM hack or randomiser that leaves the header alone replaces the clean game and loads its save.
2. Starting a new game in it and saving overwrites the main save.
3. Earlier saves keeps the old one until 8 newer copies push it out.

**Fix direction:** when the id already exists, ask before replacing, and say that the save will be shared. Giving hacks their own entries needs a content hash; that's feature 6.

### Bug 6 — High: when storage is full, no game can start

**Observed** with fault injection: `QuotaExceededError` on the `backups` store.

**Steps:** with a save stored, make writes to `backups` fail with `QuotaExceededError`, then tap the game.

**Expected:** the game starts, with a warning that storage is full and Earlier saves can't be kept.

**Actual:** the library stays on screen, with the toast "The quota has been exceeded." (WebKit's raw message).

**Evidence:**
- `web/emu-worker.js:71` (`await db.backupSave(id, 'start')`) isn't guarded, so `load` throws.
- `play` shows the message (`web/app.js:426-431`).
- `navigator.storage.persist()` is called, but its result is ignored (`web/app.js:547`).
- Nobody can tell whether iOS may evict the data. Per [WebKit's storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/), persistence is granted by heuristics, being a Home Screen web app among them.

**Fix direction:**
- If the start-of-game copy fails, play anyway, with a lasting warning.
- Show plain words for `QuotaExceededError` everywhere.
- Show `persisted()` and `estimate()` in Settings. See brief 3.

### Bug 7 — Medium: changing a game's save type cuts its existing save

**Code only;** not run.

**Steps:** game options (⋯) → Save type → a smaller type (for example EEPROM 64 KB for Platinum) → start → exit.

**Expected:** a warning, or the existing save left whole.

**Actual (from the code):**
- The chosen type is used (`core/src/lib.rs:113`).
- `make_spi` cuts a longer save down to the new size (`lib.rs:280-283`).
- The next pause writes the shortened save.
- Going back to Automatic doesn't undo it, because an existing save's length outranks the database (`resolve_save_type`, `lib.rs:266-271`). Platinum would now be treated as 64 KB.
- The full copy sits in Earlier saves ("start") until 8 newer copies push it out.

**Fix direction:** confirm before shrinking an existing save, or keep the original and start the new type from a copy.

### Bug 8 — Medium: after a resume, the game's lid can be closed while the app shows it open

**Observed** with testcart's lid indicator.

**Steps:**
1. Menu → Close the lid. The cover shows, and testcart's red lid box lights.
2. Background the app, close it, relaunch, and tap the game.

**Expected:** the cover shows and the menu offers "Open the lid", or the lid is reopened.

**Actual:**
- The toast says "Resumed where you left off".
- No cover shows, and the menu offers "Close the lid".
- The game still reads the lid as closed.

**Cause:**
- The lid bit is part of the savestate (Dust's `Input` derives `Savestate`).
- The page's `lidClosed` (`web/app.js:360-366`) starts as `false` on a new page.
- `exitGame` opens the lid first, so only a killed app hits this.

**For Platinum (inferred):** closing the lid puts it into Sleep Mode, according to the instruction booklet. A game resumed in that state looks frozen until the player chooses "Close the lid" and then "Open the lid".

**Fix direction:** return the lid state from `load` and set `lidClosed` and the cover from it.

### Bug 9 — Medium: fast-forward makes the controls lag, and can drop quick taps

**Observed:** the lag and the underrun count. **Inferred:** dropped taps.

**Steps:** run testcart-stress and time the worker's reply to a message at each speed.

| Speed | fps | Reply p50 | Reply p95 |
| --- | --- | --- | --- |
| 1× | 59.8 | 1 ms | 7 ms |
| 3× | 132 | 51 ms | 52 ms |
| 6× | 154 | 55 ms | 150 ms |

Each time fast-forward was turned on and off, the underrun count went up by one.

**Cause:**
- `loop` runs up to `4 × fast` frames back to back before the worker reads its messages (`web/emu-worker.js:155`). Input waits behind the whole batch.
- If a press and its release both arrive during one batch, they are applied one after the other, so no frame ever sees the press (inferred from the code).
- Audio is muted while fast-forwarding (`frame` sends no samples when `fast !== 1`), so the worklet runs dry and counts an underrun.

The stress cart is a worst case for speed; real games should batch less.

**Fix direction:**
- Cap each batch by time (a few milliseconds) rather than by frame count.
- Latch presses, so every press reaches at least one frame.
- Reset the audio buffer when the speed changes, instead of counting an underrun.

### Bug 10 — Medium: an incomplete game file is accepted and plays blank screens

**Observed.**

**Steps:** add dspong-truncated (100,000 of 265,216 bytes).

**Expected:** "This file is incomplete."

**Actual:** the file is added and runs at about 60 fps, with each screen one flat colour and no message.

**Cause:** `parseHeader` checks only the header checksum. Nothing checks that the ARM9 and ARM7 binaries (header `0x20`–`0x3F`) fit inside the file.

**Relevance (inferred):** a half-downloaded 128 MB file from iCloud Drive, or a cut-off AirDrop.

**Fix direction:** reject the file if either binary's offset plus size is past the end of the file.

### Bug 11 — Low: the menu waits for a 5 MB write before it opens

**Observed:** from tapping ☰ to the menu showing took 108, 83, 87, 88, 99 and 38 ms in the container. The resume point is 5,075,448 bytes.

**Cause:** `openMenu` awaits `pausePlay`, which awaits `suspend` (`web/app.js:707-709`). It is probably slower on a phone (inferred).

**Fix direction:** stop emulation at once and show the menu, then write in the background. Writes are already chained.

### Bug 12 — Low: the previous game's memory stays allocated after you leave it

**Observed** (WebKit web-process RSS):

| Moment | RSS |
| --- | --- |
| Library, at start | 309 MB |
| Playing a 128 MB file | 582 MB |
| Back in the library | 610–670 MB |
| Repeated plays | 600–650 MB |

There was no growth over 2 minutes of play.

**Cause:**
- `exit` sets `x = null`, but `img` still holds `ImageData` views onto the old wasm memory (`web/emu-worker.js:16, 113, 287-291`).
- On the next load, the old and new memory exist together until `setupScreens` runs.

**Risk (inferred):** iOS kills web content over a memory limit that varies by device, and switching games is the peak moment.

**Fix direction:** set `img = []` wherever `x = null`.

### Bug 13 — Latent: loading a savestate isn't all-or-nothing

**Code.**
- `load_state` loads field by field into the live emulator (`core/src/lib.rs:237-259`).
- A truncated state was rejected before anything changed (observed), because the root's field table is stored at the end.
- So this needs a state that is complete but corrupt. Not reproduced; low priority.

**Fix direction:** load into a fresh `Emu`, or snapshot first and roll back on failure.

### Bug 14 — Low: small items

- **Crash text shows a build path (observed):** "panicked at …/bank_cnt.rs:1360…". Trim the message to its last part.
- **`panic` is never reset (code, `web/emu-worker.js:14`):** a later crash that isn't a panic shows the old text.
- **Dead check (code, `web/emu-worker.js:76`):** `if (!ptr)` after `nx_rom_alloc` can't fire, because a failed allocation aborts the core.
- **Blank library name (observed):** rockwrestler shows as "." in the library. Fall back to the header title.
- **Resume point dropped after an incompatible update (code):** if an update changes the savestate format, the resume point is dropped without a word. The save is safe, but the player isn't told why the game started from the save.

---

## 3. Emulation gaps

"Documented" means listed in the README's "Not included, on purpose", in `dust/TODO.md`, or in DECISIONS.md.

| Gap | Status | Platinum | Other popular games |
| --- | --- | --- | --- |
| Wi-Fi and local wireless | Documented | No trading, Union Room, multiplayer Underground, GTS, Wi-Fi Plaza or link battles. Trade evolutions (Kadabra, Machoke, Graveler, Haunter, and item trades) and the other version's exclusives can't be obtained, so the National Pokédex can't be completed ([Bulbapedia](https://bulbapedia.bulbagarden.net/wiki/Methods_of_evolution)). [Nintendo WFC](https://en.wikipedia.org/wiki/Nintendo_Wi-Fi_Connection) closed in May 2014 anyway. | Every game's multiplayer and DS Download Play. |
| GBA slot | Documented | No [Pal Park](https://bulbapedia.bulbagarden.net/wiki/Pal_Park) (post-National Dex) and no [dual-slot encounters](https://bulbapedia.bulbagarden.net/wiki/Dual-slot_mode). | Games that use GBA-slot add-ons. |
| Real microphone (sends noise instead) | Documented omission | [Chatter](https://bulbapedia.bulbagarden.net/wiki/Chatter_(move)) records noise. As far as I know, nothing else in Platinum needs the mic. | Voice-command games won't respond (inferred). Blowing works. |
| 3D anti-aliasing, shadow polygons | Documented | Unknown: I found no source on whether Platinum uses either. Without anti-aliasing, edges are harder (cosmetic). | Shadows drawn with shadow polygons go missing. I found no reliable list of affected games. |
| Sleep mode | Documented. Patched: sleep becomes halt, and opening the lid raises its interrupt. | Closing the lid enters Sleep Mode (instruction booklet). Waking was tested with testcart only; unknown for Platinum (test plan step 9). | Same. |
| Real-time clock alarms (INT1/INT2) | Code (`core/src/rtc.rs`: stored, never raised) | Reading the clock works. Inferred to have no effect, because the game polls the clock while running. The Pokétch alarm app is unknown. | Games that set an alarm to wake from sleep (inferred, rare). |
| NAND saves | Documented | Not used. | Those games can't save in-game; the app says so. |
| DSi mode | Documented | Not used. | DSi-only games won't run. |
| ARM7 open bus | Documented (Dust TODO) | Unknown. | Unknown. |
| Other unimplemented hardware paths | Code: about 40 `unimplemented!` calls in Dust core (invalid VRAM mappings and others) | Unknown whether Platinum hits any. If a game does, it stops with "The emulator stopped", and the last in-game save is kept (observed with crashcart). | Same. |
| Infrared beyond the save | Inferred: Dust handles the FLASH pass-through and the ID command, and has no IR transceiver | Not used. | Even after bug 3 is fixed, the HG/SS Pokéwalker and B/W infrared features won't work. |
| BIOS and firmware replacements | Documented (DECISIONS.md §4) | Unknown compatibility with the built-in replacements. Inferred: adding your own `firmware.bin` partway through a playthrough may look like "a different DS" to Platinum and trigger its 24-hour penalty ([Bulbapedia, Time](https://bulbapedia.bulbagarden.net/wiki/Time)). Setting the Game clock moves only the clock, not the firmware, so it's inferred not to trigger the penalty. | Same. |
| Upstream activity | Observed: Dust has had only build fixes since May 2024. [12 issues](https://github.com/kelpsyberry/dust/issues), none about Pokémon. | README "Next" item 5 ("pull Dust updates") is unlikely to bring NAND saves or Wi-Fi soon. | Same. |

**Platinum's game code:**
- The save database has `CPUE`, `CPUD`, `CPUF`, `CPUI`, `CPUJ`, `CPUK` and `CPUS`, all FLASH 512 KB.
- It has no `CPUP`, and neither does melonDS's ROM list.
- The European box code is NTR-CPUP. The Australian one may be NTR-CPUE-AUS (from collector databases).
- Inferred: English PAL cartridges carry the header code `CPUE`, the same as the US release.
- If your copy isn't in the database, the app says "Saving is off…" when the game starts. Test plan step 1 checks this.

---

## 4. Missing features, ranked by impact

| # | Feature | Problem it solves | Effort | Risk to saves, speed, offline play | Recommended direction |
| --- | --- | --- | --- | --- | --- |
| 1 | Storage health in Settings | Nobody knows whether iOS may delete the saves, or how close storage is to full (bug 6). | Small | None. | Show `navigator.storage.persisted()` and `estimate()`. Warn when storage isn't persisted or space is low. Part of brief 3. |
| 2 | Backups that can include savestates, the resume point and the game clock | Today a backup holds saves only. Restoring on a new phone loses savestates, the resume point and a custom game clock. | Medium | Large files (about 5 MB per state, plus a third for base64). This must never slow or block the saves-only backup. | Keep saves-only as the default, and add an option to include savestates. Consider a binary container rather than JSON. |
| 3 | Controller: fast-forward, quick save and load, and menu navigation | With a controller, Home opens the menu, but you can't move through it, dismiss "Tap to continue", or toggle fast-forward. Delta's controller support covers these ([Delta](https://github.com/rileytestut/Delta)). | Medium | Low. Keep touch as the main input. | Bind extra buttons in the Controller buttons sheet, and add focus movement in sheets. |
| 4 | Game info in the game's options | You can't see the game code, save type in use, or file size, which you need to diagnose "Saving is off", regional copies or a wrong save type. | Small | None. | One read-only group in the options sheet. |
| 5 | Frame skipping (README "Next" 2) | Older or hot phones running below full speed. | Large (core) | Speed is the point. It could disturb 3D timing. | Wait for phone data from section 7. |
| 6 | Separate library entries for ROM hacks and randomisers | Bug 5 beyond the confirm prompt. | Medium | Hashing 128 MB costs time and memory when adding a game. | Hash in the worker, in chunks, while the file is stored. |
| 7 | Real microphone behind a setting (README "Next" 3) | Platinum: Chatter only. | Medium | A permission prompt. Inferred: a recording audio session may change how the silent switch behaves. | Keep it low priority for Platinum. |
| 8 | Zip import (README "Next" 4) | Fewer steps when adding a game. | Medium | Memory spike during the unzip. | Low for Platinum: the Files app unzips. |
| 9 | Larger text (Dynamic Type) | Sheets and the library use fixed `px` fonts, ignoring the iOS text size. | Small | Sheet layout. | [`font: -apple-system-body`](https://webkit.org/blog/3709/using-the-system-font-in-web-content/) with `rem`/`em` sizes. Game screens are unaffected. |

**Still not recommended,** because there's no new evidence against the README or DECISIONS.md §13:
- cheats;
- rewind;
- cloud sync;
- shaders;
- multithreading;
- a JIT;
- a bundler;
- Wi-Fi.

On cloud sync: bugs 1 and 4 show that the manual backup carries the whole job of keeping saves safe. That makes fixing it urgent, not a reason to add sync.

---

## 5. Quick wins

Each is a small diff with an obvious test.

1. Set `has_ir` when the game code starts with "I" (bug 3).
2. Set `lastBackupAt` only after the file is shared or downloaded (bug 4).
3. Exit the running game before restoring a backup (bug 1).
4. Reject files whose ARM9 or ARM7 binary runs past the end of the file (bug 10).
5. Return the lid state from `load` and sync the cover (bug 8).
6. Set `img = []` wherever the instance is dropped (bug 12).
7. Reset `panic` in `load`, and trim the build path from the crash text (bug 14).
8. Confirm before replacing a game that has the same id (bug 5).
9. Show the game code and the save type in use in the game's options (feature 4).
10. Translate `QuotaExceededError` into plain words wherever storage is written (bug 6).
11. Remove the dead `!ptr` check (bug 14).

---

## 6. What's working well, and should be protected

- **Save flushing during play** (300 ms after the game stops writing, or at most 1.5 s), done from the worker. The SIGKILL test passes.
- **The crash path:** crashcart's panic showed "The emulator stopped… Your last in-game save was kept." An unflushed write (counter 3) really was kept, and restarting worked (observed).
- **The resume-point check** (DECISIONS.md §5.3). It is the right idea; bug 2 is the one case it gets backwards.
- **Earlier saves:** 8 copies, deduplicated. This is what makes bugs 5 and 7 recoverable.
- **IndexedDB reconnect-and-retry,** and ROM chunks rather than Blobs.
- **Updates apply only in the library;** offline start works (e2e).
- **Frame pacing and audio:** 59.8 fps, with 0 underruns at 1× and 41–74 ms buffered, even on the stress cart.
- **Input:** one set of listeners with computed hit-testing. It survives rotation and re-entry.
- **No BIOS needed,** thanks to the secure-area patch.
- **`core/src/render3d.rs`:** compared with upstream's threaded renderer, it is equivalent. It only skips frames that would never be shown.
- **Memory:** no growth during steady play. 128 MB and 512 MB (padded) files load.
- **The codebase:** no dependencies, no bundler, and tests checked against planted bugs.

---

## 7. Test plan for your phone (Platinum)

About 75 minutes, split over a few sessions.

**Before you start:**
- If you have a Platinum save from another app, keep the original file. Import a copy only.
- Use the Home Screen app, not a Safari tab.
- Settings → turn on **Show speed and audio stats**.
- Note the version printed at the bottom of Settings.
- Note your iPhone model, iOS version, Low Power Mode on or off, and battery %.
- **Don't use "Restore from a backup file" from the in-game menu** (bug 1). Restore only from the library.

The speed readout looks like this:

```
59.8 fps   3.0 ms/frame
audio 70 ms   underruns 0
```

**1. First boot (5 min)**
- Open the app from the Home Screen. Screenshot the bottom of Settings (version, screen size, safe area).
- Add Platinum from Files. It starts by itself.
- Check:
  - no toast saying "Saving is off" or "NAND";
  - no sheet saying "This game needs your DS BIOS";
  - the title screen appears, with sound.
- Send:
  - a screenshot of any toast;
  - roughly how many seconds from choosing the file to the title screen;
  - any error text, word for word.

**2. Intro and first save (15 min)**
- Start a new game; this is recommended for this test. To use your existing save instead:
  1. Menu → Exit to library.
  2. Options (⋯) → Import save file.
  3. Start the game.
- Play through the intro to your room, then save from the X menu.
- Wait 5 s after the save message, then swipe the app away in the app switcher. Reopen it and tap the game.
- Check:
  1. "Resumed where you left off" appears.
  2. Then Menu → Exit to library → Options (⋯) → Restart from the beginning → Continue.
  3. Your name and play time match.
- Send:
  - a screenshot of the Continue screen;
  - one stats screenshot during the intro.

**3. Clock and day/night (5 min)**
- Gen IV's night runs from 20:00 to 03:59 ([Bulbapedia, Time](https://bulbapedia.bulbagarden.net/wiki/Time)).
- Exit to library → Options (⋯) → Game clock → set today at 21:00 → Set the game clock.
- Start the game and go outdoors. Check that the colours are night-time.
- Exit → Game clock → **Use the phone's time**. Start again and check the daytime colours (if it's daytime).
- Send: an outdoor screenshot of each.
- I expect no 24-hour penalty from this (inferred). If berries or daily events stop for a day afterwards, tell me.

**4. 3D battle (10 min)**
- Fight a wild battle in tall grass. Watch the opening camera sweep and use a few moves.
- Check:
  - platforms and backgrounds are drawn;
  - no black boxes, flicker or missing sprites;
  - fps stays near 59.8 and underruns don't rise;
  - no crackle.
- Send:
  - a screenshot mid-battle with stats showing;
  - the highest ms/frame you see during the sweep.
- After 20+ minutes of play, send that number again, to check heat.

**5. Pokétch (5 min, once you have it in Jubilife City)**
- Switch apps with the Pokétch's side button, then use the digital watch and the calculator.
- Check:
  - taps land where you touch;
  - the watch matches the phone's time.
- Send: a screenshot of the watch, plus a note of the phone's time when you took it.

**6. Microphone, Chatot (once you have a Chatot that knows Chatter)**
- Record a Chatter cry. The usual path is party menu → Chatot → Chatter, but I haven't checked the exact menu.
- Hold the mic button while it records.
- Check:
  - recording finishes;
  - playback is a hiss;
  - the game doesn't hang.
- Send: whether it completed.
- If you don't have a Chatot yet, skip this and say so.

**7. Fast-forward (5 min)**
- Note the underrun count. Tap ⏩ (3× by default) and walk for 30 s.
- Try to stop exactly in front of a sign and read it.
- Check:
  - how late stops and turns feel;
  - whether any tap is ignored;
  - sound is off while fast and comes back afterwards.
- Repeat at 6× (Settings → Fast-forward speed).
- Send:
  - a stats screenshot at each speed;
  - the underrun count before and after;
  - the lag, rated none, slight or bad.

**8. Backgrounding mid-battle (5 min)**
- At a battle's move menu, go to the Home Screen. Wait 30 s and return.
- Check: "Paused, tap to continue". Tap it; the battle continues at the same point, with sound.
- Lock the phone mid-battle, then unlock it. Check the same.
- Mid-battle, swipe the app away in the app switcher, then reopen it and tap the game.
- Check: "Resumed where you left off", on the same turn.
- Send: a screenshot of each return, and any error text.

**9. Lid (optional, 2 min)**
- Menu → Close the lid. Wait 10 s, then Menu → Open the lid.
- Check: the game continues, and the sound returns.
- Don't close the app while the lid is closed (bug 8).

**10. Export and restore (10 min)**
- Exit to library → Options (⋯) → Export save file → Save to Files. In Files, long-press → Get Info: it should be 524,288 bytes (512 KB).
- Settings → Back up all saves → Save to Files. The library should say "Last backup …".
- Bug 4 check, part 1: Back up all saves again, and dismiss the sheet without saving. Does the library line change?
- Bug 4 check, part 2: Back up again, tap Save to Files, then cancel in the Files dialog. Does the line change? This tells the fixer what iOS reports.
- From the library: Settings → Restore from a backup file → choose your file. Then start the game → Continue.
- Check: the progress is the same as before.
- Send:
  - both file sizes;
  - the restore toast;
  - the backup line after each try;
  - a screenshot of the Continue screen.

**11. An update (whenever one is released)**
- When the library shows "Update ready", or the version in Settings changes, note the old and new versions.
- If a game is loaded when it arrives, check that the game isn't reloaded mid-play and the update waits until you exit to the library.
- Afterwards, start the game. Check whether it resumes where you were, or starts from your last save.
- Send:
  - both version strings;
  - whether the game was interrupted;
  - which of the two happened.
- If no update arrives while you're testing, say so.

**Send back in one message:**
1. Phone, iOS version, app version, and whether Low Power Mode was on.
2. For each step: pass or fail, plus the screenshots asked for.
3. Every error or toast, word for word.
4. The highest ms/frame you saw in step 4, at the start and after 20 minutes.
5. Any moment the game froze, crackled or lost progress, with the step number.

---

## 8. Briefs for the top three fixes

These three are a reviewer's call:
1. **Save integrity first:** three of the four ways found to lose progress share one theme.
2. **IR cartridges second:** total save failure for three of the most popular DS Pokémon games, for the cost of one line plus a test.
3. **Storage third:** on iOS, eviction or a full disk is the remaining way to lose a whole playthrough, and today the app can't see either.

Fast-forward lag (bug 9) is a real annoyance, but it loses nothing, so it waits.

**Constraints common to all three briefs:**
- Keep the README's "Not included" and DECISIONS.md §13 as they are.
- Add no runtime dependencies and no bundler.
- Offline play and update gating must keep working.
- Use no commercial ROMs. Test with testcart, homebrew, or new test programs added to `testcart/`.
- Any Dust change is a minimal patch, recorded in DECISIONS.md §2.
- Existing resume points must still load, or be dropped safely without losing a save.
- All existing Rust, unit and e2e tests must keep passing.

### Brief 1: Make every save path lossless

**Problem and evidence:**
- **Bug 1:** a restore while a game is loaded is overwritten by the running game, on both an existing and a new install (observed).
- **Bug 2:** a failed save write, then a pause, makes the next launch delete the only copy of the newer progress (observed with fault injection).
- **Bug 4:** the backup reminder clears without a file being saved (observed).
- All three are in section 2, with steps.

**Constraints:**
- The common constraints above.
- Keep DECISIONS.md §5.3's protection: a resume point older than the stored save must never bring the older save back. The SIGKILL test proves this and must still pass.

**Left to the builder:**
- How the restore deals with a running game: exit first and offer to restart, or block it with an explanation.
- How the save and the resume point stay consistent: one transaction, or a sequence number with "newer wins".
- How a kept resume point is shown, and what the persistent save-failure banner says.
- How to inject write failures in tests. A modified `db.js` served by the test server keeps any hook out of production.

**Definition of done:**
1. New e2e tests that fail on `cb77a0b` and pass after the change:
   - (a) The existing-install restore from bug 1: after exiting, the stored save is the restored one, and the game uses it next start.
   - (b) The new-install restore from bug 1, with the same result.
   - (c) Bug 2 under fault injection: after relaunch, progress is kept, or offered back to the player.
   - (d) Dismissing the backup sheet leaves the "Your saves live only on this phone" line.
2. The kill test and the backgrounding test pass unchanged.
3. DECISIONS.md §5 and VERIFICATION.md describe the new rules and tests.

**Deliverables:**
- Code.
- The four tests.
- The doc updates.
- A PR description listing what was run and the results.

### Brief 2: Let IR cartridges save

*Done in `9c49a42`* (see bug 3).

**Problem and evidence:** bug 3.
- `core/src/lib.rs:294` builds every FLASH chip with `has_ir = false`.
- IR cartridges (HG/SS `IPK*`/`IPG*`, B/W `IRB*`/`IRA*`, B2/W2 `IRE*`/`IRD*`) prefix every FLASH command with `00h` ([GBATEK](https://problemkaputt.de/gbatek.htm), "DS Cartridge Backup").
- With the prefix, a stored save reads back as `0xFF` (observed at chip level).
- Upstream Dust and melonDS both choose IR when the game code starts with "I".

**Constraints:**
- The common constraints above.
- Games not starting with "I" must behave exactly as before.
- `has_ir` is not in the savestate, so no format change is needed. Confirm this stays true.

**Left to the builder:**
- Where the decision lives: `make_spi`'s signature, or `Core::new`.
- Whether to show "IR cartridge" in the game info (feature 4).

**Definition of done:**
1. A Rust test in `core`: for an "I…" game code, an IR-prefixed write followed by an IR-prefixed read round-trips, and the bytes land in the save buffer. For other codes, plain commands behave exactly as before.
2. An e2e test using a testcart build with an "I" game code that saves through the `00h` prefix. The counter survives an exit and restart.
3. Existing resume points of non-IR games still load.

**Deliverables:**
- The one-line fix.
- The Rust test.
- The testcart variant and its e2e test.
- A line in DECISIONS.md §5.

### Brief 3: Survive a full or evicting phone

**Problem and evidence:**
- **Bug 6:** a `QuotaExceededError` on the start-of-game Earlier-saves copy stops the game from starting, and shows WebKit's raw "The quota has been exceeded." (observed with fault injection).
- **Persistence unknown:** `navigator.storage.persist()` is requested but never checked (`web/app.js:547`), so neither the app nor the player knows whether iOS may evict the saves. [WebKit's policy](https://webkit.org/blog/14403/updates-to-storage-policy/) grants persistence by heuristics.
- **Peak memory:** the old game's memory is kept through the next load (bug 12, observed RSS). That raises peak memory exactly when a full or tight phone is most fragile.

**Constraints:**
- The common constraints above.
- The in-game save write must stay the highest-priority write. Never skip it in order to write something else.

**Left to the builder:**
- The thresholds and wording of the warnings.
- Where the storage line sits in Settings.
- Whether a low-space warning also appears in the library.

**Definition of done:**
1. With fault injection making the `backups` and `states` writes fail with `QuotaExceededError`, the game still starts and plays, and in-game saves are still written.
2. A lasting, plain-language warning says what's paused (Earlier saves, the resume point) and how to free space.
3. Settings shows whether storage is persisted, and the used and available space.
4. No raw `QuotaExceededError` text reaches the player anywhere.
5. `img` is released with the instance.
6. Tests for 1, 2 and 4.
7. VERIFICATION.md adds "check Settings shows storage as persisted" to the phone checks.

**Deliverables:**
- Code.
- Tests.
- The doc updates.
- A note on what `persisted()` reported on your phone, once you've run test plan step 1.
