//! Headless runner: `cargo run --release --example run -- game.nds [frames] [out.ppm] [keys@frame,...]`
//! Prints emulation speed and writes the last frame as a PPM (both screens stacked).
use neutro_core::{rom_buffer, Core, Files, SaveType};
use std::{env, fs, time::Instant};

fn main() {
    let a: Vec<String> = env::args().collect();
    let data = fs::read(&a[1]).expect("rom");
    let frames: u32 = a.get(2).map_or(600, |s| s.parse().unwrap());
    let mut rom = rom_buffer(data.len());
    rom[..data.len()].copy_from_slice(&data);
    let files = Files { rom, save: None, save_type: env::var("SAVE_TYPE").ok().and_then(|s| SaveType::from_i32(s.parse().unwrap())), bios7: None, bios9: None, firmware: None };
    let mut core = Core::new(files).map_err(|e| format!("{e:?}")).unwrap();
    // Optional key presses: "1@120,0@130" = keys mask 1 (A) from frame 120, released at 130.
    let script: Vec<(u32, u32)> = a.get(4).map_or(vec![], |s| {
        s.split(',').map(|p| { let (k, f) = p.split_once('@').unwrap(); (k.parse().unwrap(), f.parse().unwrap()) }).collect()
    });
    let t = Instant::now();
    let mut audio = 0;
    for f in 0..frames {
        if let Some(&(k, _)) = script.iter().rev().find(|(_, at)| *at == f) {
            core.set_input(k, None);
        }
        core.run_frame();
        let mut a = core.audio();
        audio += a.len() / 2;
        a.clear();
    }
    let s = t.elapsed().as_secs_f64();
    println!("{} frames in {:.2}s = {:.1} fps ({:.0}% of 59.83), audio {} samples ({:.0} Hz)",
        frames, s, frames as f64 / s, frames as f64 / s / 59.8261 * 100.0, audio, audio as f64 / (frames as f64 / 59.8261));
    if let Some(out) = a.get(3) {
        let mut ppm = format!("P6 256 384 255\n").into_bytes();
        for px in core.framebuffer() {
            ppm.extend_from_slice(&px.to_le_bytes()[..3]);
        }
        fs::write(out, ppm).unwrap();
    }
}
