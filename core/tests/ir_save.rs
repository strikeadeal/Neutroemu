//! Infrared (IR) cartridges: Pokémon HG/SS, B/W and B2/W2 (game codes starting with "I"). An
//! IR chip sits between the DS and the FLASH save: every FLASH command is sent behind a `00h`
//! prefix, and `08h` asks the IR chip for its ID (`AAh`). Commands are fed to the cartridge's SPI
//! device exactly as the DS slot does, one chip-select at a time.

use neutro_core::{rom_buffer, Core, Files};

const MAGIC: &[u8] = b"MELONSAV"; // stands in for an imported melonDS save's bytes at 0x100

/// A 512 KB save (the size of Black 2's) holding MAGIC at 0x100, as imported from a .sav.
fn imported_save() -> Vec<u8> {
    let mut s = vec![0xFF; 0x8_0000];
    s[0x100..0x108].copy_from_slice(MAGIC);
    s
}

/// A core for a cartridge with this game code. Only the header matters here: nothing is run.
fn cart(code: &[u8; 4]) -> Core {
    let mut rom = rom_buffer(0x2_0000);
    rom[0xC..0x10].copy_from_slice(code);
    let files = Files { rom, save: Some(imported_save()), save_type: None, bios7: None, bios9: None, firmware: None };
    let core = Core::new(files).unwrap_or_else(|e| panic!("{e:?}"));
    assert_eq!(core.save().len(), 0x8_0000, "512 KB save resolves to FLASH 4 Mbit");
    core
}

/// One chip-select: sends `bytes`, returns what came back for each.
fn xfer(core: &mut Core, bytes: &[u8]) -> Vec<u8> {
    let spi = &mut core.emu.ds_slot.spi;
    bytes.iter().enumerate().map(|(i, &b)| spi.write_data(b, i == 0, i == bytes.len() - 1)).collect()
}

/// A FLASH command sent the way the game sends it: behind `00h` on IR cartridges.
fn flash(core: &mut Core, ir: bool, cmd: &[u8]) -> Vec<u8> {
    let mut bytes = if ir { vec![0x00] } else { vec![] };
    bytes.extend_from_slice(cmd);
    let out = xfer(core, &bytes);
    out[ir as usize..].to_vec()
}

fn read8(core: &mut Core, ir: bool, addr: u32) -> Vec<u8> {
    let [_, a2, a1, a0] = addr.to_be_bytes();
    flash(core, ir, &[0x03, a2, a1, a0, 0, 0, 0, 0, 0, 0, 0, 0])[4..].to_vec()
}

fn status(core: &mut Core, ir: bool) -> u8 {
    flash(core, ir, &[0x05, 0])[1]
}

fn write(core: &mut Core, ir: bool, addr: u32, data: &[u8]) {
    let [_, a2, a1, a0] = addr.to_be_bytes();
    flash(core, ir, &[0x06]); // write enable
    assert_eq!(status(core, ir) & 3, 2, "write enabled, not busy");
    let mut cmd = vec![0x0A, a2, a1, a0]; // page write
    cmd.extend_from_slice(data);
    flash(core, ir, &cmd);
    assert_eq!(status(core, ir) & 1, 0, "write finished");
}

#[test]
fn ir_cartridge_reaches_its_flash_save() {
    let mut core = cart(b"IREO"); // Pokémon Black 2 (USA, Europe)
    assert_eq!(xfer(&mut core, &[0x08, 0])[1], 0xAA, "IR chip ID");
    assert_eq!(status(&mut core, true), 0, "status: idle, not write-enabled");
    assert_eq!(read8(&mut core, true, 0x100), MAGIC, "imported save is readable");

    write(&mut core, true, 0x100, b"NEWVALUE");
    assert_eq!(read8(&mut core, true, 0x100), b"NEWVALUE");
    assert_eq!(&core.save()[0x100..0x108], b"NEWVALUE", "the write landed in the save buffer");
    assert!(core.take_save_dirty(), "and is flagged for the worker to store");
}

#[test]
fn other_cartridges_take_plain_flash_commands_as_before() {
    let mut core = cart(b"ADAE"); // Pokémon Diamond: FLASH without IR
    assert_eq!(status(&mut core, false), 0);
    assert_eq!(read8(&mut core, false, 0x100), MAGIC);
    write(&mut core, false, 0x100, b"NEWVALUE");
    assert_eq!(&core.save()[0x100..0x108], b"NEWVALUE");
    // No IR chip: a 00h-prefixed command and the IR ID command reach the FLASH chip as
    // unknown commands, which answer FFh (high-Z), as they always did.
    assert_eq!(read8(&mut core, true, 0x100), [0xFF; 8]);
    assert_eq!(xfer(&mut core, &[0x08, 0])[1], 0xFF);
}
