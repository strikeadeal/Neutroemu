//! Save chip log: one line per transfer between the game and the cartridge's save chip, so a save
//! problem in a game that can't be run here (no ROMs in this repo) can be diagnosed from a log the
//! player exports. Fed from Dust's `DsSlot::spi_trace` (a Neutroemu addition) after each frame.
//! ponytail: diagnostic for IR cartridges (Black 2); remove once their saves are confirmed working.

use dust_core::ds_slot::{SPI_TRACE_CONTROL, SPI_TRACE_DATA, SPI_TRACE_OWNER};
use std::fmt::Write;

const MAX_LINES: usize = 5000;

#[derive(Clone, Default, PartialEq)]
struct Xfer {
    arm7: bool,
    unstarted: bool,  // its first byte came before the log started, or without a chip select
    sent: Vec<u8>,    // first 8 bytes sent
    replies: Vec<u8>, // first 16 replies
    n: u32,
    sum5: u32, // sum of the replies from byte 5 on (the data of an IR read: 00 03 a a a ...)
    ctl: Vec<u16>, // AUXSPICNT values written during it, in order of first appearance (max 6)
    dropped: u32,  // bytes written while the previous one was still in flight
}

#[derive(Clone)]
pub struct SpiLog {
    frame: u32,
    out: String,
    lines: usize,
    cur: Option<(u32, Xfer)>,
    prev: Option<Xfer>,
    repeats: u32,
    transfers: u64,
    bytes: u64,
    idle_ctl: Vec<u16>,
    owner_changes: u32,
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(" ")
}

impl SpiLog {
    pub fn new(header: &str) -> Self {
        let mut out = String::from(header);
        out.push_str(
            "Each line: f<frame> <CPU that owns the slot> sent <first bytes sent> n=<bytes> \
             reply <first 16 replies> sum5=<sum of replies from byte 5> ctl=<AUXSPICNT writes>\n",
        );
        SpiLog {
            frame: 0,
            out,
            lines: 0,
            cur: None,
            prev: None,
            repeats: 0,
            transfers: 0,
            bytes: 0,
            idle_ctl: Vec::new(),
            owner_changes: 0,
        }
    }

    pub fn feed(&mut self, events: impl Iterator<Item = u32>) {
        for e in events {
            let arm7 = e & 1 << 24 != 0;
            match e & 0xF000_0000 {
                SPI_TRACE_CONTROL => {
                    let v = e as u16;
                    let set = match &mut self.cur {
                        Some((_, x)) => &mut x.ctl,
                        None => &mut self.idle_ctl,
                    };
                    if set.len() < 6 && !set.contains(&v) {
                        set.push(v);
                    }
                }
                SPI_TRACE_DATA => {
                    let (sent, reply) = ((e >> 8) as u8, e as u8);
                    let (first, last, dropped) = (e & 1 << 17 != 0, e & 1 << 16 != 0, e & 1 << 18 != 0);
                    if dropped {
                        if let Some((_, x)) = &mut self.cur {
                            x.dropped += 1;
                        }
                        continue;
                    }
                    if first {
                        if let Some((f, x)) = self.cur.take() {
                            self.finish(f, x, " (never ended)");
                        }
                    }
                    let frame = self.frame;
                    let (_, x) = self.cur.get_or_insert_with(|| {
                        (frame, Xfer { arm7, unstarted: !first, ..Default::default() })
                    });
                    if x.sent.len() < 8 {
                        x.sent.push(sent);
                    }
                    if x.replies.len() < 16 {
                        x.replies.push(reply);
                    }
                    if x.n >= 5 {
                        x.sum5 = x.sum5.wrapping_add(reply as u32);
                    }
                    x.n += 1;
                    if last {
                        let (f, x) = self.cur.take().unwrap();
                        self.finish(f, x, "");
                    }
                }
                SPI_TRACE_OWNER => {
                    self.owner_changes += 1;
                    if self.owner_changes <= 40 {
                        self.line(format!("f{} slot -> {}", self.frame, if e & 1 != 0 { "ARM7" } else { "ARM9" }));
                    }
                }
                _ => {}
            }
        }
        self.frame += 1;
    }

    fn finish(&mut self, frame: u32, x: Xfer, note: &str) {
        self.transfers += 1;
        self.bytes += x.n as u64;
        if note.is_empty() && self.prev.as_ref() == Some(&x) {
            self.repeats += 1;
            return;
        }
        self.flush_repeats();
        let mut l = format!(
            "f{frame} {}{} sent {}{} n={} reply {}{} sum5={:X}",
            if x.arm7 { "ARM7" } else { "ARM9" },
            if x.unstarted { " (no start)" } else { "" },
            hex(&x.sent),
            if x.n > 8 { " .." } else { "" },
            x.n,
            hex(&x.replies),
            if x.n > 16 { " .." } else { "" },
            x.sum5,
        );
        if !x.ctl.is_empty() {
            let _ = write!(l, " ctl={}", x.ctl.iter().map(|c| format!("{c:04X}")).collect::<Vec<_>>().join(","));
        }
        if x.dropped > 0 {
            let _ = write!(l, " dropped={}", x.dropped);
        }
        l.push_str(note);
        self.line(l);
        self.prev = Some(x);
    }

    fn flush_repeats(&mut self) {
        if self.repeats > 0 {
            let r = std::mem::take(&mut self.repeats);
            self.line(format!("  (same again x{r})"));
        }
    }

    fn line(&mut self, l: String) {
        if self.lines < MAX_LINES {
            self.out.push_str(&l);
            self.out.push('\n');
        }
        self.lines += 1;
    }

    /// The log so far, with whatever is still pending.
    pub fn text(&self) -> String {
        let mut t = self.clone();
        if let Some((f, x)) = t.cur.take() {
            t.finish(f, x, " (still open)");
        }
        t.flush_repeats();
        let mut out = t.out;
        if t.lines > MAX_LINES {
            let _ = writeln!(out, "... {} more lines not kept", t.lines - MAX_LINES);
        }
        let _ = writeln!(
            out,
            "frames={} transfers={} bytes={} slot owner changes={} AUXSPICNT outside transfers={}",
            t.frame,
            t.transfers,
            t.bytes,
            t.owner_changes,
            t.idle_ctl.iter().map(|c| format!("{c:04X}")).collect::<Vec<_>>().join(","),
        );
        out
    }
}

/// FNV-1a, to check the save the chip was given against the player's file without sending it.
pub fn fnv1a(data: &[u8]) -> u32 {
    data.iter().fold(0x811C_9DC5, |h, &b| (h ^ b as u32).wrapping_mul(0x0100_0193))
}
