//! Drives the test cartridge (testcart/, built by testcart/build.sh) through the core and
//! checks the results the way a game would see them: pixels on its status panel and bytes in
//! its EEPROM save. See testcart/arm9.c for the panel layout.

use neutro_core::{rom_buffer, Core, Files, SaveType};

const A: u32 = 1;
const START: u32 = 1 << 3;
const X: u32 = 1 << 16;
const Y: u32 = 1 << 17;

fn rom() -> Vec<u8> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../testcart/build/testcart.nds");
    std::fs::read(path).unwrap_or_else(|_| panic!("{path} missing: run testcart/build.sh first (needs gcc-arm-none-eabi)"))
}

fn boot(save: Option<Vec<u8>>, save_type: Option<SaveType>) -> Core {
    let data = rom();
    let mut rom = rom_buffer(data.len());
    rom[..data.len()].copy_from_slice(&data);
    let mut core = Core::new(Files { rom, save, save_type, bios7: None, bios9: None, firmware: None }).unwrap();
    run(&mut core, 30);
    core
}

fn run(core: &mut Core, frames: u32) {
    for _ in 0..frames {
        assert!(core.run_frame());
        core.audio().clear();
    }
}

/// Bottom-screen pixel as 0xBBGGRR (the framebuffer is RGBA8, little-endian).
fn bottom(core: &Core, x: usize, y: usize) -> u32 {
    core.framebuffer()[256 * 192 + y * 256 + x] & 0xFF_FFFF
}

fn yellow(p: u32) -> bool {
    p & 0xFF > 0xF0 && (p >> 8) & 0xFF > 0xF0 && p >> 16 < 0x10
}

fn lit(core: &Core, x: usize, y: usize) -> bool {
    let p = bottom(core, x, y);
    p != 0x41_4141 && p != 0x10_1010 // unlit box / background grey
}

fn key_box(i: usize) -> (usize, usize) {
    (8 + i * 20 + 8, 16)
}

fn counter_bit(core: &Core, bit: usize) -> bool {
    lit(core, 8 + bit * 15 + 6, 38)
}

fn press(core: &mut Core, keys: u32) {
    core.set_input(keys, None);
    run(core, 3);
    core.set_input(0, None);
    run(core, 3);
}

fn saved_counter(core: &Core) -> Option<u32> {
    let s = core.save();
    (&s[..4] == b"NXTC").then(|| u32::from_le_bytes(s[4..8].try_into().unwrap()))
}

#[test]
fn keys_reach_both_cpus() {
    let mut core = boot(None, None);
    core.set_input(A | START | X | Y, None);
    run(&mut core, 3);
    for (i, on) in [(0, true), (1, false), (3, true), (10, true), (11, true)] {
        let (x, y) = key_box(i);
        assert_eq!(lit(&core, x, y), on, "key box {i}");
    }
    core.set_input(0, None);
    run(&mut core, 3);
    assert!(!lit(&core, key_box(0).0, key_box(0).1));
}

#[test]
fn touch_and_lid() {
    let mut core = boot(None, None);
    core.set_input(0, Some((120, 150)));
    run(&mut core, 3);
    assert!(yellow(bottom(&core, 120, 150)), "touch marker at the touched pixel");
    assert!(lit(&core, 56, 64), "pen-down box");
    core.set_input(0, None);
    run(&mut core, 3);
    assert!(!yellow(bottom(&core, 120, 150)), "marker gone after release");

    core.set_lid_closed(true);
    run(&mut core, 3);
    assert!(lit(&core, 36, 64), "lid box shows closed");
    core.set_lid_closed(false);
    run(&mut core, 3);
    assert!(!lit(&core, 36, 64));
}

#[test]
fn eeprom_save_written_and_reloaded() {
    let mut core = boot(None, Some(SaveType::EepromFram64k));
    assert_eq!(core.save().len(), 0x2000);
    assert!(!core.take_save_dirty());
    for _ in 0..3 {
        press(&mut core, A);
    }
    assert!(core.take_save_dirty(), "game writes mark the save dirty");
    assert!(!core.take_save_dirty(), "dirty is reported once");
    assert_eq!(saved_counter(&core), Some(3));
    assert!(counter_bit(&core, 0) && counter_bit(&core, 1) && !counter_bit(&core, 2));

    // "Restart the app": boot again from the persisted bytes; save type detected from length.
    let save = core.save().to_vec();
    let core = boot(Some(save), None);
    assert!(lit(&core, 16, 64), "game found its save at boot");
    assert!(counter_bit(&core, 0) && counter_bit(&core, 1));
}

#[test]
fn savestate_round_trip_restores_save_too() {
    let mut core = boot(None, Some(SaveType::EepromFram64k));
    press(&mut core, A);
    let state = core.save_state().to_vec();
    assert!(!state.is_empty());
    press(&mut core, A);
    assert_eq!(saved_counter(&core), Some(2));

    assert!(core.load_state(&state));
    assert_eq!(saved_counter(&core), Some(1), "save memory rolled back with the state");
    assert!(core.take_save_dirty(), "loaded save is flagged for persisting");
    run(&mut core, 5);
    assert!(counter_bit(&core, 0) && !counter_bit(&core, 1));
    press(&mut core, A);
    assert_eq!(saved_counter(&core), Some(2), "game keeps running and saving after a load");
}

#[test]
fn savestate_rejects_garbage_and_mismatched_saves() {
    let mut core = boot(None, Some(SaveType::EepromFram64k));
    assert!(!core.load_state(&[]));
    assert!(!core.load_state(&[1, 2, 3, 4, 5]));
    let mut other = boot(None, Some(SaveType::Eeprom4k));
    let state = other.save_state().to_vec();
    assert!(!core.load_state(&state), "state with a different save size");
    run(&mut core, 2); // still alive
}

#[test]
fn audio_is_produced_at_32khz() {
    let mut core = boot(None, None);
    let mut n = 0;
    for _ in 0..60 {
        core.run_frame();
        let mut a = core.audio();
        n += a.len() / 2;
        assert!(a.iter().any(|&s| s != 0) || a.is_empty(), "tone is audible");
        a.clear();
    }
    assert!((32_000..33_500).contains(&(n as i32 * 59826 / 60_000)), "{n} samples in 60 frames");
}

