//! Single-threaded replacement for Dust's threaded soft 3D renderer glue.
//!
//! Dust's web build renders 3D on a second wasm thread over `SharedArrayBuffer`, which needs
//! cross-origin isolation (COOP/COEP headers) that GitHub Pages can't send. Here the frame is
//! rendered on the emulation thread instead, lazily: only when the 2D engine first asks for a 3D
//! scanline, so frames whose 3D output is never displayed cost nothing.

use dust_core::{
    gpu::{
        engine_3d::{
            Polygon, RendererTx, RenderingState as CoreRenderingState, ScreenVertex, SoftRendererRx,
        },
        Scanline, SCREEN_HEIGHT,
    },
    utils::mem_prelude::*,
};
use dust_soft_3d::{Renderer, RenderingData};
use std::{cell::UnsafeCell, rc::Rc};

struct Shared {
    data: Box<RenderingData>,
    lines: Box<[Scanline<u32>; SCREEN_HEIGHT]>,
    renderer: Renderer,
    pending: bool,
}

impl Shared {
    fn render(&mut self) {
        self.pending = false;
        let (r, d) = (&mut self.renderer, &*self.data);
        r.start_frame(d);
        r.render_line(0, d);
        for y in 0..SCREEN_HEIGHT as u8 {
            if y < SCREEN_HEIGHT as u8 - 1 {
                r.render_line(y + 1, d);
            }
            r.postprocess_line(y, &mut self.lines[y as usize], d);
        }
    }
}

// ponytail: Rc<UnsafeCell> instead of RefCell because `read_scanline` hands out a reference that
// outlives any borrow guard; Tx and Rx both live on the one emulation thread and never overlap.
type SharedRef = Rc<UnsafeCell<Shared>>;

pub struct Tx(SharedRef);
pub struct Rx {
    shared: SharedRef,
    next: usize,
}

pub fn new() -> (Tx, Rx) {
    let shared = Rc::new(UnsafeCell::new(Shared {
        data: unsafe { Box::new_zeroed().assume_init() },
        lines: unsafe { Box::new_zeroed().assume_init() },
        renderer: Renderer::new(),
        pending: false,
    }));
    (Tx(shared.clone()), Rx { shared, next: 0 })
}

impl Tx {
    fn shared(&mut self) -> &mut Shared {
        unsafe { &mut *self.0.get() }
    }
}

impl RendererTx for Tx {
    fn set_capture_enabled(&mut self, _: bool) {}

    fn swap_buffers(&mut self, vert: &[ScreenVertex], poly: &[Polygon], state: &CoreRenderingState) {
        // An unread pending frame is dropped: nothing displayed it before its inputs changed.
        let s = self.shared();
        s.pending = false;
        s.data.prepare(vert, poly, state);
    }

    fn repeat_last_frame(&mut self, state: &CoreRenderingState) {
        let s = self.shared();
        s.pending = false;
        s.data.repeat_last_frame(state);
    }

    fn start_rendering(&mut self, tex: &Bytes<0x8_0000>, pal: &Bytes<0x1_8000>, state: &CoreRenderingState) {
        let s = self.shared();
        s.data.copy_vram(tex, pal, state);
        s.pending = true;
    }

    fn skip_rendering(&mut self) {}
}

impl SoftRendererRx for Rx {
    fn start_frame(&mut self) {
        self.next = 0;
    }

    fn read_scanline(&mut self) -> &Scanline<u32> {
        let s = unsafe { &mut *self.shared.get() };
        if s.pending {
            s.render();
        }
        let line = &s.lines[self.next];
        self.next += 1;
        line
    }

    fn skip_scanline(&mut self) {
        self.next += 1;
    }
}
