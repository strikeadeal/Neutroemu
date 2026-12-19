//! Neutroemu's WebAssembly core: Dust plus the glue a single-threaded web worker needs.
//!
//! The ABI is plain `extern "C"` functions over linear memory (no wasm-bindgen): the worker
//! allocates buffers with `nx_alloc`, writes into them, and reads results through pointers.
//! There is exactly one emulator instance per wasm instance.

#![feature(new_zeroed_alloc)]

pub mod gamedb;
pub mod render3d;
pub mod rtc;
pub mod spi_log;

use dust_core::{
    audio,
    cpu::{arm7, arm9, interpreter::Interpreter},
    ds_slot::{self, spi::Spi},
    emu::{self, input::Keys, Emu},
    flash::Flash,
    gpu::{SCREEN_HEIGHT, SCREEN_WIDTH},
    spi::{firmware, tsc::MicBackend},
    utils::{
        zeroed_box, BoxedByteSlice, ByteSlice, Bytes, PersistentReadSavestate, PersistentWriteSavestate,
        ReadSavestate, WriteSavestate,
    },
    Model, SaveContents, SaveReloadContents,
};
use std::{
    cell::{Cell, RefCell, UnsafeCell},
    rc::Rc,
};

pub use gamedb::SaveType;

// ---------------------------------------------------------------------------------------------
// Host-side state

/// Interleaved stereo i16 at 32768 Hz. Capped so a stalled consumer can't grow it without bound.
const AUDIO_CAP: usize = 32768 * 2;

struct AudioSink(Rc<RefCell<Vec<i16>>>);

impl audio::Backend for AudioSink {
    fn handle_sample_chunk(&mut self, samples: &mut Vec<[audio::OutputSample; 2]>) {
        let mut out = self.0.borrow_mut();
        if out.len() + samples.len() * 2 > AUDIO_CAP {
            out.clear(); // consumer stalled (e.g. tab hidden): drop, don't build latency
        }
        // Dust outputs 10-bit unsigned samples centred on 0x200.
        out.extend(samples.drain(..).flat_map(|[l, r]| [(l as i16 - 0x200) << 6, (r as i16 - 0x200) << 6]));
    }
}

/// "Blow into the mic" input: while held, the mic hears loud noise. Real microphone capture is
/// deliberately not implemented (see DECISIONS.md).
struct Mic {
    blowing: Rc<Cell<bool>>,
    seed: u32,
}

impl MicBackend for Mic {
    fn start_frame(&mut self) {}
    fn read_frame_samples(&mut self, _offset: usize, samples: &mut [i16]) {
        if !self.blowing.get() {
            samples.fill(0);
            return;
        }
        for s in samples {
            self.seed = self.seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *s = (self.seed >> 16) as i16;
        }
    }
}

pub struct Core {
    pub emu: Emu<Interpreter>,
    audio: Rc<RefCell<Vec<i16>>>,
    clock: Rc<rtc::Clock>,
    blowing: Rc<Cell<bool>>,
    keys: u32,
    touching: bool,
    scratch: Vec<u8>,
    spi_log: Option<spi_log::SpiLog>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum LoadError {
    InvalidRomSize = 1,
    NeedsBios = 2,
    InvalidFirmware = 3,
}

pub struct Files {
    pub rom: BoxedByteSlice,
    pub save: Option<Vec<u8>>,
    pub save_type: Option<SaveType>,
    pub bios7: Option<Vec<u8>>,
    pub bios9: Option<Vec<u8>>,
    pub firmware: Option<Vec<u8>>,
}

/// Pads a ROM image to the power-of-two size Dust's cartridge expects.
pub fn rom_buffer(len: usize) -> BoxedByteSlice {
    BoxedByteSlice::new_zeroed(len.next_power_of_two().max(0x200))
}

impl Core {
    pub fn new(f: Files) -> Result<Core, LoadError> {
        let model = Model::Ds;
        if !ds_slot::rom::is_valid_size(f.rom.len() as u64, model) {
            return Err(LoadError::InvalidRomSize);
        }
        let game_code = f.rom.read_le::<u32>(0xC);
        let save_type = f.save_type.unwrap_or_else(|| resolve_save_type(game_code, f.save.as_deref()));

        let firmware = match f.firmware {
            Some(fw) if firmware::is_valid_size(fw.len()) => {
                let mut buf = BoxedByteSlice::new_zeroed(fw.len());
                buf.copy_from_slice(&fw);
                buf
            }
            Some(_) => return Err(LoadError::InvalidFirmware),
            None => firmware::default(model),
        };
        let firmware = Flash::new(SaveContents::Existing(firmware), firmware::id_for_model(model))
            .map_err(|_| LoadError::InvalidFirmware)?;

        let audio = Rc::new(RefCell::new(Vec::with_capacity(4096)));
        let clock = Rc::new(rtc::Clock::default());
        let blowing = Rc::new(Cell::new(false));
        let (tx3d, rx3d) = render3d::new();

        let mut b = emu::Builder::new(
            firmware,
            Some(Box::new(f.rom)),
            // IR cartridges (game code "I…": Pokémon HG/SS, B/W, B2/W2) send every save command
            // behind a 00h prefix; Dust's FLASH device handles that when told. Same rule as Dust's
            // own frontends and melonDS.
            make_spi(save_type, f.save, game_code as u8 == b'I'),
            Box::new(AudioSink(audio.clone())),
            Some(Box::new(Mic { blowing: blowing.clone(), seed: 1 })),
            Box::new(rtc::Backend(clock.clone())),
            Box::new(dust_soft_2d::sync::Renderer::new(Box::new(rx3d))),
            Box::new(tx3d),
            None,
        );
        b.model = model;
        b.direct_boot = true;
        b.arm7_bios = f.bios7.filter(|b| b.len() == arm7::BIOS_SIZE).map(|v| {
            let mut buf = zeroed_box::<Bytes<{ arm7::BIOS_SIZE }>>();
            buf.copy_from_slice(&v);
            buf
        });
        b.arm9_bios = f.bios9.filter(|b| b.len() == arm9::BIOS_SIZE).map(|v| {
            let mut buf = zeroed_box::<Bytes<{ arm9::BIOS_SIZE }>>();
            buf.copy_from_slice(&v);
            buf
        });

        let emu = match b.build(Interpreter) {
            Ok(emu) => emu,
            Err(emu::BuildError::RomNeedsDecryptionButNoBiosProvided) => return Err(LoadError::NeedsBios),
            Err(_) => return Err(LoadError::InvalidRomSize),
        };
        Ok(Core { emu, audio, clock, blowing, keys: 0, touching: false, scratch: Vec::new(), spi_log: None })
    }

    pub fn run_frame(&mut self) -> bool {
        let done = matches!(self.emu.run(), emu::RunOutput::FrameFinished);
        if let (Some(log), Some(t)) = (&mut self.spi_log, &mut self.emu.ds_slot.spi_trace) {
            log.feed(t.drain(..));
        }
        done
    }

    /// Starts the save chip log (`spi_log.rs`): from now on every transfer with the cartridge's
    /// save chip is summarised. Off unless asked for; it changes nothing the game sees.
    pub fn start_spi_log(&mut self) {
        let save = self.emu.ds_slot.spi.contents();
        let header = format!(
            "save {} bytes fnv1a {:08X} ir {}\n",
            save.len(),
            spi_log::fnv1a(save),
            matches!(&self.emu.ds_slot.spi, Spi::Flash(f) if f.has_ir()),
        );
        self.spi_log = Some(spi_log::SpiLog::new(&header));
        self.emu.ds_slot.spi_trace = Some(Vec::new());
    }

    pub fn spi_log_text(&self) -> Option<String> {
        self.spi_log.as_ref().map(|l| l.text())
    }

    /// 256x384 RGBA8 (top screen first).
    pub fn framebuffer(&self) -> &[u32] {
        let fb = self.emu.gpu.renderer_2d().framebuffer();
        unsafe { core::slice::from_raw_parts(fb.as_ptr().cast(), SCREEN_WIDTH * SCREEN_HEIGHT * 2) }
    }

    pub fn audio(&self) -> std::cell::RefMut<'_, Vec<i16>> {
        self.audio.borrow_mut()
    }

    /// `keys` uses Dust's `Keys` bit layout; `touch` is `Some((x, y))` in screen pixels.
    pub fn set_input(&mut self, keys: u32, touch: Option<(u16, u16)>) {
        let keys = keys & Keys::all().bits();
        let changed = keys ^ self.keys;
        if changed != 0 {
            self.emu.press_keys(Keys::from_bits_truncate(changed & keys));
            self.emu.release_keys(Keys::from_bits_truncate(changed & !keys));
            self.keys = keys;
        }
        match touch {
            Some((x, y)) => {
                self.emu.set_touch_pos([x.min(255) << 4, y.min(191) << 4]);
                self.touching = true;
            }
            None if self.touching => {
                self.emu.end_touch();
                self.touching = false;
            }
            None => {}
        }
    }

    pub fn set_blowing(&self, on: bool) {
        self.blowing.set(on);
    }

    pub fn clock(&self) -> &rtc::Clock {
        &self.clock
    }

    pub fn save(&self) -> &[u8] {
        self.emu.ds_slot.spi.contents()
    }

    /// True once per change: the caller is expected to persist `save()` when this returns true.
    pub fn take_save_dirty(&mut self) -> bool {
        let dirty = self.emu.ds_slot.spi.contents_dirty();
        if dirty {
            self.emu.ds_slot.spi.mark_contents_flushed();
        }
        dirty
    }

    /// Savestate layout: [u32 LE save length][save bytes][Dust savestate]. Including the cartridge
    /// save keeps the game's RAM and its save memory consistent when a state is loaded.
    pub fn save_state(&mut self) -> &[u8] {
        // Dust's writer records absolute offsets in its buffer, so it gets its own Vec.
        let mut state = Vec::new();
        let ok = PersistentWriteSavestate::new(&mut state).store(&mut self.emu).is_ok();
        self.scratch.clear();
        if ok {
            let save = self.emu.ds_slot.spi.contents();
            self.scratch.extend_from_slice(&(save.len() as u32).to_le_bytes());
            self.scratch.extend_from_slice(save);
            self.scratch.extend_from_slice(&state);
        }
        &self.scratch
    }

    pub fn load_state(&mut self, data: &[u8]) -> bool {
        let Some(len) = data.get(..4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize) else {
            return false;
        };
        let Some(save) = data.get(4..4 + len) else { return false };
        let state = &data[4 + len..];
        if save.len() != self.emu.ds_slot.spi.contents().len() {
            return false; // state from a different save type / game
        }
        let ok = PersistentReadSavestate::new(state)
            .and_then(|mut s| s.load_into(&mut self.emu).map_err(drop))
            .is_ok();
        if ok {
            let mut buf = BoxedByteSlice::new_zeroed(save.len());
            buf.copy_from_slice(save);
            self.emu.ds_slot.spi.reload_contents(SaveReloadContents::Existing(buf));
            self.emu.ds_slot.spi.mark_contents_dirty();
            // Input state is host-owned; re-apply so a stale pressed key isn't stuck.
            let keys = std::mem::replace(&mut self.keys, !0);
            self.set_input(keys, None);
        }
        ok
    }

    pub fn set_lid_closed(&mut self, closed: bool) {
        self.emu.set_lid_closed(closed);
    }
}

fn resolve_save_type(game_code: u32, existing: Option<&[u8]>) -> SaveType {
    existing
        .and_then(|s| SaveType::from_len(s.len()))
        .or_else(|| gamedb::lookup(game_code))
        .unwrap_or(SaveType::None)
}

fn make_spi(save_type: SaveType, save: Option<Vec<u8>>, has_ir: bool) -> Spi {
    let Some(len) = save_type.len() else {
        return ds_slot::spi::Empty::new().into();
    };
    let contents = match save {
        Some(s) => {
            // Wrong-sized saves (e.g. from another emulator that padded them) are truncated/padded.
            let mut buf = BoxedByteSlice::new_zeroed(len);
            let n = s.len().min(len);
            buf[..n].copy_from_slice(&s[..n]);
            SaveContents::Existing(buf)
        }
        None => SaveContents::New(len),
    };
    use ds_slot::spi::{eeprom_4k::Eeprom4k, eeprom_fram::EepromFram, flash::Flash as SaveFlash};
    match save_type {
        SaveType::Eeprom4k => Eeprom4k::new(contents, None).expect("size checked").into(),
        SaveType::EepromFram64k | SaveType::EepromFram512k | SaveType::EepromFram1m => {
            EepromFram::new(contents, None).expect("size checked").into()
        }
        SaveType::Flash2m | SaveType::Flash4m | SaveType::Flash8m => {
            SaveFlash::new(contents, [0; 20], has_ir).expect("size checked").into()
        }
        // Dust doesn't emulate NAND saves; resolve_save_type never returns them (see gamedb).
        SaveType::None => ds_slot::spi::Empty::new().into(),
    }
}

// ---------------------------------------------------------------------------------------------
// C ABI for the web worker

struct Global(UnsafeCell<Option<Core>>);
unsafe impl Sync for Global {}
static CORE: Global = Global(UnsafeCell::new(None));

fn core() -> &'static mut Core {
    unsafe { (*CORE.0.get()).as_mut().expect("no game loaded") }
}

#[cfg(target_arch = "wasm32")]
mod host {
    #[link(wasm_import_module = "env")]
    extern "C" {
        pub fn nx_panic(ptr: *const u8, len: usize);
    }
}

#[no_mangle]
pub extern "C" fn nx_init() {
    #[cfg(target_arch = "wasm32")]
    std::panic::set_hook(Box::new(|info| {
        let msg = info.to_string();
        unsafe { host::nx_panic(msg.as_ptr(), msg.len()) };
    }));
}

/// Plain byte buffer for host -> core transfers (save, BIOS, firmware, savestate). Freed by the
/// call that consumes it, or by `nx_free`.
#[no_mangle]
pub extern "C" fn nx_alloc(len: usize) -> *mut u8 {
    let mut v = std::mem::ManuallyDrop::new(vec![0u8; len]);
    v.as_mut_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn nx_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        drop(Vec::from_raw_parts(ptr, len, len));
    }
}

unsafe fn take(ptr: *mut u8, len: usize) -> Option<Vec<u8>> {
    (!ptr.is_null()).then(|| Vec::from_raw_parts(ptr, len, len))
}

struct Staged(UnsafeCell<Option<BoxedByteSlice>>);
unsafe impl Sync for Staged {}
static ROM: Staged = Staged(UnsafeCell::new(None));

/// Allocates the ROM buffer (padded to a power of two) so the host can stream the file straight
/// into it in chunks, avoiding a second full-size copy.
#[no_mangle]
pub extern "C" fn nx_rom_alloc(len: usize) -> *mut u8 {
    unsafe {
        *CORE.0.get() = None; // free the previous game's memory first
        let rom = &mut *ROM.0.get();
        *rom = Some(rom_buffer(len));
        rom.as_mut().unwrap().as_mut_ptr()
    }
}

/// Starts the staged ROM. `save_type` < 0 means auto-detect. Returns 0 or a `LoadError`.
#[no_mangle]
pub unsafe extern "C" fn nx_load(
    save_ptr: *mut u8,
    save_len: usize,
    save_type: i32,
    bios7_ptr: *mut u8,
    bios7_len: usize,
    bios9_ptr: *mut u8,
    bios9_len: usize,
    fw_ptr: *mut u8,
    fw_len: usize,
) -> i32 {
    let Some(rom) = (*ROM.0.get()).take() else { return LoadError::InvalidRomSize as i32 };
    let files = Files {
        rom,
        save: take(save_ptr, save_len),
        save_type: SaveType::from_i32(save_type),
        bios7: take(bios7_ptr, bios7_len),
        bios9: take(bios9_ptr, bios9_len),
        firmware: take(fw_ptr, fw_len),
    };
    match Core::new(files) {
        Ok(c) => {
            *CORE.0.get() = Some(c);
            0
        }
        Err(e) => e as i32,
    }
}

/// Runs one frame; returns 0 normally, 1 if the game shut the system down.
#[no_mangle]
pub extern "C" fn nx_run_frame() -> i32 {
    !core().run_frame() as i32
}

#[no_mangle]
pub extern "C" fn nx_framebuffer() -> *const u32 {
    core().framebuffer().as_ptr()
}

#[no_mangle]
pub extern "C" fn nx_audio_ptr() -> *const i16 {
    core().audio().as_ptr()
}

/// Number of i16 values (2 per stereo frame) waiting since the last `nx_audio_clear`.
#[no_mangle]
pub extern "C" fn nx_audio_len() -> usize {
    core().audio().len()
}

#[no_mangle]
pub extern "C" fn nx_audio_clear() {
    core().audio().clear();
}

/// `touch` is `x | y << 8`, or negative for no touch.
#[no_mangle]
pub extern "C" fn nx_set_input(keys: u32, touch: i32) {
    let t = (touch >= 0).then(|| ((touch & 0xFF) as u16, ((touch >> 8) & 0xFF) as u16));
    core().set_input(keys, t);
}

#[no_mangle]
pub extern "C" fn nx_set_mic(blowing: i32) {
    core().set_blowing(blowing != 0);
}

#[no_mangle]
pub extern "C" fn nx_set_lid(closed: i32) {
    core().set_lid_closed(closed != 0);
}

/// Host local wall-clock time, as seconds since 1970-01-01 in the local time zone.
#[no_mangle]
pub extern "C" fn nx_set_clock(local_secs: f64) {
    core().clock().set_host(local_secs as i64);
}

/// Seconds the game's clock runs ahead of the host clock (changed when the game sets the time).
#[no_mangle]
pub extern "C" fn nx_clock_offset() -> f64 {
    core().clock().offset() as f64
}

#[no_mangle]
pub extern "C" fn nx_set_clock_offset(secs: f64) {
    core().clock().set_offset(secs as i64);
}

#[no_mangle]
pub extern "C" fn nx_save_ptr() -> *const u8 {
    core().save().as_ptr()
}

#[no_mangle]
pub extern "C" fn nx_save_len() -> usize {
    core().save().len()
}

#[no_mangle]
pub extern "C" fn nx_save_take_dirty() -> i32 {
    core().take_save_dirty() as i32
}

/// Serialises a savestate; read it via `nx_state_ptr` (valid until the next call). 0 on failure.
#[no_mangle]
pub extern "C" fn nx_state_save() -> usize {
    core().save_state().len()
}

#[no_mangle]
pub extern "C" fn nx_state_ptr() -> *const u8 {
    core().scratch.as_ptr()
}

/// Loads a savestate from a buffer allocated with `nx_alloc` (consumed). Returns 1 on success.
#[no_mangle]
pub unsafe extern "C" fn nx_state_load(ptr: *mut u8, len: usize) -> i32 {
    let data = take(ptr, len).unwrap_or_default();
    core().load_state(&data) as i32
}

#[no_mangle]
pub extern "C" fn nx_save_type() -> i32 {
    SaveType::from_len(core().save().len()).map_or(0, |t| t as i32)
}

/// Starts the save chip log (`spi_log.rs`).
#[no_mangle]
pub extern "C" fn nx_spi_log_start() {
    core().start_spi_log();
}

/// Writes the save chip log (UTF-8) to the buffer `nx_state_ptr` points at (valid until the next
/// call); returns its length, 0 if the log wasn't started.
#[no_mangle]
pub extern "C" fn nx_spi_log_text() -> usize {
    let c = core();
    let text = c.spi_log_text().unwrap_or_default();
    c.scratch.clear();
    c.scratch.extend_from_slice(text.as_bytes());
    c.scratch.len()
}
