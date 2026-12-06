//! Compiles Dust's game database (game code -> save type) into a sorted table, so save-type
//! lookup happens in the core with no JSON shipped to the browser.
use std::{env, fs, path::Path};

fn main() {
    let src = "../dust/game_db.json";
    println!("cargo:rerun-if-changed={src}");
    let json = fs::read_to_string(src).expect("dust/game_db.json");
    let mut entries = Vec::new();
    // ponytail: line-based scan of a file with a fixed, machine-generated layout (one key per
    // line); swap for serde_json if upstream ever reformats it. The assert below catches that.
    let mut code = None;
    for line in json.lines() {
        let line = line.trim().trim_end_matches(',');
        if let Some(v) = line.strip_prefix("\"code\": ") {
            code = Some(v.parse::<u32>().expect("code"));
        } else if let Some(v) = line.strip_prefix("\"save-type\": ") {
            let t = match v.trim_matches('"') {
                "none" => 0,
                "eeprom-4k" => 1,
                "eeprom-fram-64k" => 2,
                "eeprom-fram-512k" => 3,
                "eeprom-fram-1m" => 4,
                "flash-2m" => 5,
                "flash-4m" => 6,
                "flash-8m" => 7,
                n if n.starts_with("nand") => 0xFF,
                other => panic!("unknown save type {other}"),
            };
            entries.push((code.take().expect("code before save-type"), t));
        }
    }
    assert!(entries.len() > 5000, "game_db.json format changed");
    entries.sort();
    entries.dedup_by_key(|e| e.0);
    let body: String = entries.iter().map(|(c, t)| format!("({c},{t}),")).collect();
    let out = Path::new(&env::var("OUT_DIR").unwrap()).join("gamedb.rs");
    fs::write(out, format!("static DB: [(u32, u8); {}] = [{body}];", entries.len())).unwrap();
}
