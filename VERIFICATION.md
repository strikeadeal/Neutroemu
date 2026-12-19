# Verification notes

What was checked here (in WebKit, the engine Safari uses, on a Linux server) and what can only be
checked on an iPhone. Nothing here was run on a real iPhone.

## Try these first on your iPhone

In this order; each one covers something the server couldn't.

1. **Install it.** Safari → https://strikeadeal.github.io/Neutroemu/ → Share → Add to Home
   Screen → open it. Check: full screen, no empty strip at the top or bottom, in portrait and
   landscape. (Settings, at the bottom, shows the screen size and safe-area numbers the app
   measured; useful if something's off.)
2. **Add your game** and play for 10 minutes or more, including 3D-heavy parts. Turn on
   Settings → Show speed and audio stats. Expect about 60 fps and the underrun count staying
   at 0 after the first second. Listen for crackle.
3. **Kill test:** make the game save ("Saving…"), wait 2 seconds, swipe the app away in the app
   switcher. Reopen and load: the save must be there.
4. **Interruptions:** lock the phone mid-game; unlock; tap to continue. Then do the same with a
   phone call or Siri. The game must pause, keep your progress, and sound must come back.
5. **Silent switch:** with the switch on silent there should be no sound; Settings → Play sound
   in silent mode should bring it back.
6. **Backup:** Settings → Back up all saves → Save to Files (iCloud Drive). Then use Restore
   from a backup file to read it back.
7. **Offline:** Airplane Mode on, open the app, start your game.
8. **Controls:** both orientations; slide a thumb from one button to another; two buttons at
   once; the touchscreen. A Bluetooth controller if you have one.

If something fails, the version number in Settings plus what you saw is enough to start from.

## Black 2 and the other IR Pokémon games (the "save data could not be accessed" fix)

Checked here only with the IR test cartridge (below): no Pokémon ROM was available, so whether
Black 2 now gets past its boot check is for your phone to confirm.

1. **Update the app.** Open Neutroemu from the Home Screen, go back to the library, wait for
   the update banner and tap it (or close the app in the app switcher and reopen it). Settings
   shows the version; it should differ from the one you had.
2. **Check the save type.** Black 2 → ⋯: Save type should read **Automatic**. If it doesn't,
   set it to Automatic.
3. **Start Black 2.** Expect the title screen, not the blue error, and a toast: "Started from
   your in-game save: the resume point was made before this update fixed saving in this
   game." (That toast appears once, only if a resume point from before the update was there.)
4. **Continue** on the title menu should show your melonDS progress: name, badges, play time.
5. **Save in the game** (Start menu → Save), wait for it to finish, then 2 more seconds.
6. **Kill the app:** swipe it away in the app switcher. Reopen it and start Black 2. If it
   resumes where you were, that's the resume point: also try ⋯ → Restart from the beginning
   → Continue. Either way your progress from step 5 must be there.
7. **Export:** ⋯ → Export save file → Save to Files. The file should be 512 KB. Open it in
   melonDS (same file name as the ROM, `.sav`, next to it) and Continue: same progress.

If step 3 still shows the error: ⋯ → Restart from the beginning once. If that still shows it,
note the version in Settings; the cause would then be something the IR test cartridge doesn't
exercise.

**If the title menu has no CONTINUE** (seen after the first fix): don't pick NEW GAME and don't
save. Then:

1. Update the app (step 1).
2. Black 2 → ⋯ → **Restart from the beginning**. Wait on the title menu for 10 seconds.
3. ⋯ menu → Exit to library. Black 2 → ⋯ → **Export save chip log** → Save to Files.
4. Send that `.txt` file. It lists what the game sent its save chip and the first few bytes of
   each reply, plus a checksum of the save it was given; no game data. It shows whether Black 2
   reads your save, where from, and what the emulator answered.

## Checked here, automatically

Every push runs these (`.github/workflows/deploy.yml`); they also ran here. 15 Rust tests, 28
unit tests and 19 end-to-end tests pass.

**End-to-end, WebKit 26.6 with iPhone 13 emulation, site served under `/Neutroemu/`**
(`tests/e2e.test.mjs`). Each test also fails on any console error or uncaught exception.

| Test | What it proves |
| --- | --- |
| Loads a game from a file | The file is checked, stored and started in a few taps; the first visit doesn't reload itself; ~60 fps; both screens drawn; a new page lists the game and starts it without the file |
| Rejects a non-DS file | Clear message, nothing stored |
| Touch controls | A on the face buttons; sliding from A to the d-pad releases A and presses Up; L; the keyboard; the touchscreen position reaches the game exactly |
| Installed app, shortened view | With iOS showing the page 793 of 852 pt tall (as seen on an iPhone), the app fills exactly the shown area and every control is on screen; in that state, full-height portrait and landscape, the menu shows at least five options at once, spans the screen, slides in, and opens with no row pre-selected; the launch-height fix is on and doesn't make a full-height page scroll |
| Rotation and re-entry | Six rotations, then both on-page screens are still drawn; controls work in landscape, after leaving and re-entering a game, and after rotating back |
| Saves survive a kill | The save is written during play with no pause or exit; every browser process is then killed with `SIGKILL`; after a restart the save is intact, the older resume point is discarded, and the game keeps saving |
| Backgrounding | Hiding the page pauses emulation (frames stop changing), writes the save and resume point; returning shows "Tap to continue", resumes, keeps saving; leaving and coming back resumes exactly |
| Savestates | Save, change, load: the game and its in-game save roll back; the replaced save is kept under Earlier saves |
| Export and import | Whole-library backup file downloads and restores; closing the backup sheet without saving the file keeps the backup reminder; per-game `.sav` is the raw 8 KB EEPROM image and imports back |
| Restore during a game | Restoring from the game's menu leaves the game first, so the restored save stays after leaving and is what the game loads; the replaced save is kept under Earlier saves; the same on a new install, where adding the game starts it |
| Failed save write | With save writes failing (injected in a copy of the site), the game saves, the failure is reported, the app is switched away from and closed; on relaunch the progress comes back from the resume point and is stored |
| IR cartridge saves | The IR test cart (game code `INXT`, like Pokémon HG/SS, B/W, B2/W2) with an imported 512 KB `.sav` (counter 41 at `0x100`): its IR chip check passes, it reads 41, saves 42 through the `00h` prefix; after closing the app and starting from the in-game save alone it reads 42; the exported `.sav` is the imported file with only the counter changed; "Export save chip log" gives a log of that run with the IR check, the read at `0x100` and the save's checksum |
| IR resume point from before the fix | The cart run once the way the old core ran it (IR off) fails its check and doesn't see its save; its resume point, without the new `ir` mark, is set aside on the next start with an explanation; the game reads the imported save (41) and saves again; the stored save was byte-identical to the imported file throughout |
| Non-IR resume point from before the fix | A resume point without the `ir` mark still resumes a game that isn't IR; other games' options have no save chip log row |
| Quick taps | A press and release sent back to back, before the next frame, still reach the game: five instant taps count five |
| Fast-forward | On the stress cart at 6×, the worker answers a message in under 30 ms (median; it was about 50-90 ms) while running faster than real time; turning fast-forward on and off adds no audio underrun |
| Menu during a slow write | With resume-point writes delayed 1.5 s (injected), the menu still opens at once; Resume keeps emulation stopped until the write lands, then runs |
| Offline | After the first launch, with the server refusing every request, the app opens and a stored game starts and runs at full speed |
| Updates | A new deploy installs in the background during play without reloading or interrupting the game; after exiting to the library the update applies and the library and game are kept |

The tests were also checked against planted bugs (a save never written, a stale resume point
accepted, A mapped to B, an update applied mid-game, a non-DS file accepted): each made the
intended test fail. The IR tests were run against the core from before the fix (both IR e2e
tests, `ir_save.rs` and the IR testcart test fail) and the worker from before the fix (the
older-resume-point test fails).

**Screenshot** of the IR test cart after importing its save, at 393×852 pt (iPhone 14 Pro,
59 pt top and 34 pt bottom safe areas, installed-app mode): counter 41 (boxes 1, 4 and 6 on),
"save loaded" and "IR check" boxes green. Taken in WebKit; it isn't committed.

**Rust** (`cargo test`): keys on both CPUs, touch, lid, EEPROM saves, savestates with their
embedded save, rejection of bad savestates, audio at 32,768 Hz, save-type database, clock maths.
IR cartridges: with Black 2's game code, the IR ID (`AAh`), the status register, and a read and
write at `0x100` through the `00h` prefix that lands in the save buffer; with a non-IR code,
plain FLASH commands work and prefixed ones answer `FFh`, as before; the IR test cart reads and
writes its 512 KB save across a restart, and its save chip log shows the IR check, the status
read and the save read with the right bytes (the log is off until started).

**Unit** (`tests/unit.test.mjs`): d-pad and face-button geometry, multi-touch and sliding, the
stylus, controller mapping and remapping, layouts for five iPhone sizes in both orientations
and both landscape modes (inside the safe area, screens not covered in the default layouts; on
an iPhone 14 Pro in landscape the screens span at least 90% of the usable width),
ROM header and checksum parsing, banner icon decoding, save-file normalisation.

## Measured here

Speed and audio in the app, WebKit, 20 s per program (`npm run bench`):

| Program | fps | Emulation time per frame | Headroom | Underruns |
| --- | --- | --- | --- | --- |
| testcart (3D scene, saves, tone) | 59.8 | 3.0 ms | 5.6× | 0 |
| testcart-stress (worst case: 1,800 textured alpha triangles, both CPUs flat out) | 59.8 | 11.5 ms | 1.45× | 0 |
| DSPONG (libnds homebrew game) | 59.9 | 1.9 ms | 8.6× | 0 |
| rockwrestler (hardware test ROM) | 59.8 | 2.9 ms | 5.8× | 0 |

The server core is an Intel Xeon at 2.1 GHz.

**Stability.** The first version drew from the worker into transferred canvases. In WebKit
that crashed the page intermittently (after 28 s to 3 minutes of the stress cart) and quickly
when the screen rotated. Rotating every 2 seconds crashed it after 8 and 20 rotations. Drawing
now happens on the page: 60 rotations and a 4-minute stress-cart soak ran without a crash. See
DECISIONS.md section 3. Long sessions on the phone are still worth watching (item 2 above). Accuracy: rockwrestler passes 23/23 hardware
tests. See DECISIONS.md sections 1 and 3.

## Not verifiable here (needs your iPhone)

- **Speed on an iPhone.** The full-speed claims for iPhone 12 and later are estimates from
  single-core benchmark ratios against the server. JavaScriptCore on iOS uses the same wasm
  compilers as the WebKit tested here, but thermal limits and Low Power Mode aren't modelled.
- **Commercial games.** None were available or used, so how well Dust runs your game is
  unmeasured. Dust's own list of missing features is in DECISIONS.md section 1. That includes
  whether Black 2 passes its boot save check with the IR fix (steps above).
- **melonDS reading an exported save.** The export is checked to be the raw 512 KB bytes;
  melonDS opening it is step 7 above.
- **Audio quality.** Underruns were counted here, but the server has no sound card; crackle can
  only be judged by ear on the phone. The audio-session behaviour (silent switch) is iOS-only.
- **Standalone mode.** Playwright can't run a Home Screen web app. The viewport fix, safe-area
  insets, status bar, splash and icon were reasoned from iOS's documented behaviour and the
  unit-tested layout, not observed. Above all, the launch-height fix (the app filling the
  screen without a double tap first; DECISIONS.md section 7) can only be confirmed on a phone.
  To check it: once the update has applied, close the app in the app switcher, then open it
  from the Home Screen.
- **iOS process death and real interruptions.** The kill test kills WebKit's processes on
  Linux; iOS suspends and kills differently. Calls, Siri, the lock screen and Control Centre
  were simulated with page-visibility events.
- **Files and sharing.** The file picker, "Save to Files" through the iOS share sheet, and
  storage persistence are iOS-specific. In WebKit here the export falls back to a download.
- **Bluetooth controllers.** The Gamepad API mapping is unit-tested; no controller was paired.
- **The deploy itself.** The workflow has run on GitHub for this branch: build, Rust, unit and
  end-to-end tests all passed, and the benchmark there measured the stress cart at 2.1× real
  time. The deploy job only runs on `main` and hasn't run yet.
