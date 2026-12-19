# Neutroemu

A Nintendo DS emulator that runs as an app on your iPhone, installed from Safari. You add your
own game files from the Files app; they stay on the phone. It plays with sound, touch controls
for both screens, Bluetooth controllers, and saves that are written within a second or two and
backed up.

**https://strikeadeal.github.io/Neutroemu/**

The emulation is [Dust](https://github.com/kelpsyberry/dust) by kelpsyberry, a DS emulator
written in Rust, compiled to WebAssembly. Neutroemu is the iPhone app around it: a
single-threaded build of Dust's core, the touch controls, saving, offline support and updates.
No games, BIOS or firmware are included, downloaded or uploaded.

## Credit

All emulation is Dust's work: CPUs, graphics (2D and 3D), sound, cartridge and save chips,
touchscreen, real-time clock and the built-in BIOS replacement. Dust is licensed under the GNU
GPL v3. Its source is vendored unchanged in [`dust/`](dust/) with its `LICENSE` and `README`,
apart from four small patches listed in [DECISIONS.md](DECISIONS.md#2-how-neutroemu-builds-on-dust).

- Upstream: kelpsyberry/dust, commit `76d79f25e4ea3ce355c4ac868f5ac9a233e64b89` (2025-12-17).
- Pulling newer Dust: see [DECISIONS.md § Updating Dust](DECISIONS.md#updating-dust).

## Install on iPhone

1. Open **https://strikeadeal.github.io/Neutroemu/** in Safari.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Open **Neutroemu** from the Home Screen. It runs full screen and works offline from then on.

It also works in a Safari tab, but the installed app and Safari keep **separate storage**:
games and saves added in one don't appear in the other. Pick one. The installed app is better:
it's full screen, and under WebKit's published policy its storage isn't cleared for
inactivity, while a Safari tab's can be after 7 days without a visit.

Needs iOS 16.4 or later.

## Add a game

Tap **Add a game** and choose a `.nds` file (from iCloud Drive, On My iPhone, or anywhere the
Files app reaches). It's copied into the app's storage once, then starts. After that it's in your
library: tap it to play. You can delete the original file.

`.zip` and `.7z` files need unzipping first (tap the file in Files).

A few ROM dumps still have their start-up code encrypted. For those the app asks for the ARM7
BIOS from your own DS (`bios7.bin`, 16 KB), once. Other games need no BIOS or firmware. You can
optionally add your own `bios7.bin`, `bios9.bin` and `firmware.bin` in Settings.

## Saves

- **In-game saves** (when the game says "Saving…") are stored within about 1.5 seconds, while
  you play. Nothing else needs doing: closing the app, a call, locking the phone or iOS killing
  the app won't lose them.
- **Resume point**: leaving the game, switching apps or locking the phone pauses the game and
  stores exactly where you were. Next time, tap the game to carry on from there. If the game
  saved again after that point (only possible if the app was killed), the app starts from the
  newer in-game save instead, so a resume point can never undo a save.
- **Savestates**: Menu → Save state / Load state, three slots per game. Loading one also
  restores the in-game save from that moment; the save it replaces is kept under Earlier saves.
- **Earlier saves**: the last 8 versions of each game's save, copied automatically each time
  the game starts and before anything replaces it. Game options (⋯) → Earlier saves.
- **Backups**: everything above lives on the phone only. Deleting the app (or "Clear History
  and Website Data" for a Safari tab) deletes it. Back up regularly:
  - All saves in one file: Settings → **Back up all saves** → save to iCloud Drive.
    Restore with Settings → **Restore from a backup file**. The library reminds you when saves
    have changed since your last backup.
  - One game: its options (⋯) → **Export save file** gives a standard `.sav` that other DS
    emulators read. **Import save file** takes `.sav` or `.dsv` (DeSmuME).
  - A melonDS `.sav` imports as it is, no conversion. melonDS savestates (`.ml1`, `.ml2` …)
    don't: they're a snapshot of melonDS itself, not a save. Save in the game in melonDS, then
    import its `.sav`.
- **Pokémon HeartGold/SoulSilver, Black/White and Black 2/White 2** save normally. Their
  cartridges have an infrared chip in front of the save; until the version of December 2026 the
  app didn't handle it, and Black 2 stopped on "The save data could not be accessed". A resume
  point made before that fix is skipped (the app says so), and the game loads your in-game save.

Games not in Dust's save database (homebrew, some rare games) start with saving off and say so.
Pick the save type in the game's options. The few games with NAND saves can't save in-game (the
app tells you); use savestates for those.

## Controls

On the touchscreen: the bottom DS screen is touch; tap or drag with your finger. The buttons work
with several fingers at once, and you can slide a thumb from one button to another without
lifting it (the d-pad does diagonals). The ☰ button opens the menu (savestates, screenshot,
swap screens, lid, settings, exit), ⏩ toggles fast-forward (2–6×, set in Settings, sound off
while fast), and the microphone button blows into the mic while held.

In landscape the two screens sit side by side across the top, as large as fits, with the
controls below: the d-pad and face buttons in the bottom corners under your thumbs, and L and R
next to them. To stack the screens in the middle instead (smaller), turn off Menu → Screens
side by side.

**Controllers** (any controller iOS supports: Xbox, PlayStation, Switch Pro, MFi): pair it in
iPhone Settings → Bluetooth. Buttons follow their position (bottom face button = DS B, right =
DS A). Where iOS passes it through, the controller's Home button opens the menu; otherwise tap
☰. Change the mapping in Settings → Controller buttons.

**Keyboard** (iPad or a Bluetooth keyboard): arrows = d-pad, X = A, Z = B, S = X, A = Y, Q = L,
W = R, Return = Start, Right Shift or Backspace = Select, Esc = menu.

Closing the lid (Menu → Close the lid) makes games that support it sleep. The DS clock follows
the phone; you can set a different date and time per game in its options.

## Supported devices

- **Needs iOS 16.4 or later**, the release that added web features it relies on. On older
  versions it shows a message instead of the library.
- **Full speed target: iPhone 12 and later** (A14 chip or newer). On the test server the
  heaviest 3D test ran at 1.45–2× real time; iPhone 12 and later are faster than that server
  per core. *This is an estimate: no iPhone was available to measure. See
  [VERIFICATION.md](VERIFICATION.md).*
- iPhone XS/XR and 11 (A12/A13): expected to be full speed for most games, with possible slow
  spots in heavy 3D.
- Slower phones, or Low Power Mode: when a phone can't keep up, the game runs in slow motion
  and the sound breaks up. There's no frame skipping (Dust doesn't support it). Settings →
  Show speed and audio stats shows the frame rate and audio buffer.

## Build and run locally

Needs Rust via rustup (the pinned nightly in `rust-toolchain.toml` installs itself), Python 3,
Node 22, and, for the test cartridge, `gcc-arm-none-eabi` (`apt install gcc-arm-none-eabi`).

```sh
scripts/build.sh                 # core → wasm, then site/ with version stamps
npm run serve                    # http://localhost:8125/Neutroemu/
```

To try it on your iPhone from your computer, serve `site/` over HTTPS (service workers need it),
or push to a branch and use the deployed site.

Tests:

```sh
testcart/build.sh                                  # GPL test cartridge used by the tests
cargo test --release --manifest-path core/Cargo.toml   # Rust: core, saves, savestates, input
npm ci && npx playwright install --with-deps webkit
npm test                                           # unit + end-to-end in WebKit
npm run bench                                      # real-time fps/audio in WebKit
```

`npm run bench -- your-game.nds` measures one of your own games locally. Never commit games:
`.gitignore` excludes `*.nds`, `*.sav` and `*.dsv`.

## Deploying

Every push to `main` builds the core, runs all tests, and publishes `site/` to GitHub Pages
(`.github/workflows/deploy.yml`). One-time setting: repository **Settings → Pages → Build and
deployment → Source: GitHub Actions**. Players get the new version the next time they're in the
library (never in the middle of a game).

## Not included, on purpose

- **Wi-Fi / online play and DS Download Play.** Dust doesn't emulate the DS's Wi-Fi.
- **Real microphone input.** The mic button sends "blowing" noise, which is what most games use
  the mic for. Live mic capture would need a permission prompt and more audio plumbing for rare
  uses (voice commands).
- **GBA slot, DSi mode, NAND saves, 3D anti-aliasing and shadow polygons.** Not in Dust yet.
- **Frame skipping.** Not in Dust; aimed at full speed on recent iPhones instead.
- **Zip support, cheats, rewind, cloud sync, shaders.** Left out to keep the app small and
  dependable; files can be unzipped in the Files app and backups go to iCloud Drive.
- **Multithreading.** Would need cross-origin isolation, which GitHub Pages can't provide
  reliably on iOS (see DECISIONS.md). Not needed for speed.

## Next

1. Measure on real iPhones (see [VERIFICATION.md](VERIFICATION.md)); tune the audio buffer from
   the numbers.
2. Frame skipping in the core for older phones, if measurements show they need it.
3. Real microphone input behind a setting.
4. Zip import (a small Rust inflater in the core, no third-party service).
5. Pull Dust updates as they land (NAND saves and Wi-Fi would unlock more games).

## Licence

GPL-3.0-or-later, the same as Dust (see [LICENSE](LICENSE)). The vendored Dust source keeps its
own licence file in `dust/`. "Nintendo DS" is a trademark of Nintendo; this project isn't
affiliated with Nintendo.
