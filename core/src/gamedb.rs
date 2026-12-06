//! Save type per game code, from Dust's (melonDS-derived) game database.

include!(concat!(env!("OUT_DIR"), "/gamedb.rs"));

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum SaveType {
    None = 0,
    Eeprom4k = 1,
    EepromFram64k = 2,
    EepromFram512k = 3,
    EepromFram1m = 4,
    Flash2m = 5,
    Flash4m = 6,
    Flash8m = 7,
}

const ALL: [SaveType; 8] = [
    SaveType::None,
    SaveType::Eeprom4k,
    SaveType::EepromFram64k,
    SaveType::EepromFram512k,
    SaveType::EepromFram1m,
    SaveType::Flash2m,
    SaveType::Flash4m,
    SaveType::Flash8m,
];

impl SaveType {
    pub fn from_i32(v: i32) -> Option<Self> {
        ALL.get(usize::try_from(v).ok()?).copied()
    }

    pub fn len(self) -> Option<usize> {
        Some(match self {
            SaveType::None => return None,
            SaveType::Eeprom4k => 0x200,
            SaveType::EepromFram64k => 0x2000,
            SaveType::EepromFram512k => 0x1_0000,
            SaveType::EepromFram1m => 0x2_0000,
            SaveType::Flash2m => 0x4_0000,
            SaveType::Flash4m => 0x8_0000,
            SaveType::Flash8m => 0x10_0000,
        })
    }

    pub fn from_len(len: usize) -> Option<Self> {
        ALL.into_iter().find(|t| t.len() == Some(len))
    }
}

/// Raw DB value: `None` if the game isn't listed, `Some(0xFF)` for NAND saves (unsupported by
/// Dust), else a `SaveType` discriminant.
pub fn lookup_raw(game_code: u32) -> Option<u8> {
    DB.binary_search_by_key(&game_code, |e| e.0).ok().map(|i| DB[i].1)
}

pub fn lookup(game_code: u32) -> Option<SaveType> {
    lookup_raw(game_code).and_then(|t| SaveType::from_i32(t as i32))
}

/// For the UI: -1 unknown game, -2 NAND save (unsupported), else the `SaveType`.
#[no_mangle]
pub extern "C" fn nx_db_lookup(game_code: u32) -> i32 {
    match lookup_raw(game_code) {
        None => -1,
        Some(0xFF) => -2,
        Some(t) => t as i32,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_round_trip() {
        for t in ALL {
            if let Some(len) = t.len() {
                assert_eq!(SaveType::from_len(len), Some(t));
            }
        }
        assert_eq!(SaveType::from_len(12345), None);
        assert_eq!(SaveType::from_i32(-1), None);
        assert_eq!(SaveType::from_i32(8), None);
    }

    #[test]
    fn db_is_sorted_and_finds_entries() {
        assert!(DB.windows(2).all(|w| w[0].0 < w[1].0));
        // First entry of Dust's game_db.json: code 1095123265 ("AKCA"... little-endian) -> eeprom-fram-1m.
        assert_eq!(lookup(1_095_123_265), Some(SaveType::EepromFram1m));
        assert_eq!(nx_db_lookup(1_095_582_037), -2); // nand-64m
        assert_eq!(nx_db_lookup(0), -1);
    }
}
