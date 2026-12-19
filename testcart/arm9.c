/* Neutroemu test cartridge, ARM9 side.
 *
 * Top screen: bouncing 3D triangles (300, or 1800 in the STRESS build, which also keeps both
 * CPUs busy all frame: a worst case for benchmarking).
 * Bottom screen, a status panel the end-to-end tests read back as pixels:
 *   row y=8:  12 key boxes  A B SELECT START RIGHT LEFT UP DOWN R L X Y  (white = held)
 *   row y=32: 16 boxes, the save counter in binary, bit 0 leftmost       (green = 1)
 *   row y=56: lid closed (red), pen down (blue), save loaded at boot (green)
 *             IR build only: IR chip check at boot (green = passed, red = failed)
 *   a yellow 7x7 marker at the touch position.
 * Pressing A increments the counter and writes it to a 64 KB EEPROM save.
 * The IR build (game code "INXT") does what Pokémon HG/SS and B/W do instead: its 512 KB FLASH
 * save sits behind an infrared chip, so every FLASH command goes out behind 00h. Its counter is
 * at 0x100. */
#include "common.h"

#define DISPCNT_A R32(0x04000000)
#define DISPSTAT R16(0x04000004)
#define VCOUNT R16(0x04000006)
#define DISP3DCNT R16(0x04000060)
#define KEYINPUT R16(0x04000130)
#define AUXSPICNT R16(0x040001A0)
#define AUXSPIDATA R16(0x040001A2)
#define EXMEMCNT R16(0x04000204)
#define IE R32(0x04000210)
#define IF R32(0x04000214)
#define VRAMCNT_C R8(0x04000242)
#define POWCNT1 R16(0x04000304)
#define DISPCNT_B R32(0x04001000)
#define BG3CNT_B R16(0x0400100E)
#define GX(off) R32(0x04000400 + (off))
#define FB ((volatile uint16_t *)0x06200000)

#ifdef STRESS
#define TRIS 1800
#else
#define TRIS 300
#endif

static void rect(int x, int y, int w, int h, uint16_t c) {
    for (int j = y; j < y + h; j++)
        for (int i = x; i < x + w; i++)
            if (i >= 0 && i < 256 && j >= 0 && j < 192) FB[j * 256 + i] = c | 0x8000;
}

/* 64 KB EEPROM over the DS slot's SPI bus (2 address bytes). */
static uint8_t spi(uint8_t v, int last) {
    if (last) AUXSPICNT = 0xA000; /* CS goes high after this byte */
    AUXSPIDATA = v;
    while (AUXSPICNT & 0x80) {}
    return AUXSPIDATA;
}
static void spi_begin(void) { AUXSPICNT = 0xA040; }

#ifdef IR
#define SAVE_AT 0x100
/* A FLASH command, sent through the IR chip's pass-through command 00h. */
static void flash_cmd(uint8_t c, int last) { spi_begin(); spi(0x00, 0); spi(c, last); }
static void flash_addr(uint32_t a) { spi(a >> 16, 0); spi(a >> 8, 0); spi(a & 0xFF, 0); }
static int flash_busy(void) { flash_cmd(0x05, 0); return spi(0, 1) & 1; }
/* Waits for write-in-progress to clear, giving up like a game's save library would. */
static int flash_wait(void) {
    for (int i = 0; i < 100000; i++)
        if (!flash_busy()) return 1;
    return 0;
}

static void save_read(uint32_t addr, uint8_t *buf, int n) {
    flash_cmd(0x03, 0); flash_addr(addr);
    for (int i = 0; i < n; i++) buf[i] = spi(0, i == n - 1);
}

static void save_write(uint32_t addr, const uint8_t *buf, int n) {
    flash_cmd(0x06, 1); /* write enable */
    flash_cmd(0x0A, 0); flash_addr(addr); /* page write */
    for (int i = 0; i < n; i++) spi(buf[i], i == n - 1);
    flash_wait();
}

/* The IR chip answers AAh to command 08h, and the FLASH chip behind it isn't busy. */
static int ir_check(void) {
    spi_begin(); spi(0x08, 0);
    return spi(0, 1) == 0xAA && flash_wait();
}
#else
#define SAVE_AT 0
#define save_read eeprom_read
#define save_write eeprom_write

static void eeprom_read(uint16_t addr, uint8_t *buf, int n) {
    spi_begin();
    spi(0x03, 0); spi(addr >> 8, 0); spi(addr & 0xFF, 0);
    for (int i = 0; i < n; i++) buf[i] = spi(0, i == n - 1);
}

static void eeprom_write(uint16_t addr, const uint8_t *buf, int n) {
    spi_begin(); spi(0x06, 1); /* write enable */
    spi_begin();
    spi(0x02, 0); spi(addr >> 8, 0); spi(addr & 0xFF, 0);
    for (int i = 0; i < n; i++) spi(buf[i], i == n - 1);
    for (;;) { /* wait for write-in-progress to clear */
        spi_begin(); spi(0x05, 0);
        if (!(spi(0, 1) & 1)) break;
    }
}
#endif

static struct { int16_t x, y, dx, dy, z; uint16_t c; } t[TRIS];
static uint32_t seed = 12345;
static int rnd(int n) { seed = seed * 1664525 + 1013904223; return (int)((seed >> 16) % (uint32_t)n); }

static void wait_vblank(void) {
#ifdef STRESS
    while (VCOUNT != 192) {}
#else
    IF = 1;
    while (!(IF & 1)) __asm__ volatile("mcr p15, 0, %0, c7, c0, 4" ::"r"(0)); /* halt */
#endif
}

int main(void) {
    POWCNT1 = 0x820F; /* LCDs, 2D A+B, 3D, engine A on top */
    EXMEMCNT &= ~(1 << 11); /* DS slot belongs to the ARM9 */
    IE = 1;
    R32(0x04000208) = 1; /* IME: the ARM9's halt only wakes on the IRQ line (CPSR still masks it) */
    DISPSTAT |= 1 << 3;

    VRAMCNT_C = 0x84; /* bank C -> engine B background */
    DISPCNT_B = 0x10805; /* mode 5, BG3 */
    BG3CNT_B = 0x4084; /* 256x256 direct-colour bitmap */
    R16(0x04001030) = 0x100; R16(0x04001036) = 0x100;
    rect(0, 0, 256, 192, 0x0842);

    DISPCNT_A = 0x10108; /* BG0 shows 3D */
#ifdef STRESS
    /* 64x64 direct-colour texture in VRAM bank A, then textured + alpha-blended polygons. */
    R8(0x04000240) = 0x80; /* bank A -> LCDC to write it */
    for (int i = 0; i < 64 * 64; i++) ((volatile uint16_t *)0x06800000)[i] = 0x8000 | ((i ^ i >> 6) & 0x7FFF);
    R8(0x04000240) = 0x83; /* bank A -> texture slot 0 */
    DISP3DCNT = 1 | 1 << 3; /* texturing, alpha blending */
#else
    DISP3DCNT = 0;
#endif
    R32(0x04000350) = (10 << 10) | (31 << 16); /* clear colour: dark blue, opaque */
    R16(0x04000354) = 0x7FFF;
    GX(0x180) = 255 << 16 | 191u << 24; /* VIEWPORT 0,0,255,191 */
    GX(0x40) = 0; GX(0x54) = 0; /* projection = identity */
    GX(0x40) = 2; GX(0x54) = 0; /* position/vector = identity */

    for (int i = 0; i < TRIS; i++) {
        t[i].x = rnd(7000) - 3500; t[i].y = rnd(7000) - 3500;
        t[i].dx = rnd(97) - 48; t[i].dy = rnd(97) - 48;
        t[i].z = rnd(2048) - 1024; t[i].c = rnd(0x8000);
    }

    uint8_t save[8];
#ifdef IR
    rect(68, 56, 16, 16, ir_check() ? 0x03E0 : 0x001F);
#endif
    save_read(SAVE_AT, save, 8);
    int loaded = save[0] == 'N' && save[1] == 'X' && save[2] == 'T' && save[3] == 'C';
    uint32_t counter = loaded ? save[4] | save[5] << 8 | save[6] << 16 | (uint32_t)save[7] << 24 : 0;
    int prev_a = 1, mx = -100, my = -100;
    rect(8, 56, 16, 16, loaded ? 0x03E0 : 0x2108);

    for (;;) {
        uint32_t ext = SHARED[SH_EXTKEYS];
        uint32_t held = (~KEYINPUT & 0x3FF) | (~ext & 3) << 10;

        int a = held & 1;
        if (a && !prev_a) {
            counter++;
            save[0] = 'N'; save[1] = 'X'; save[2] = 'T'; save[3] = 'C';
            save[4] = counter; save[5] = counter >> 8; save[6] = counter >> 16; save[7] = counter >> 24;
            save_write(SAVE_AT, save, 8);
        }
        prev_a = a;

        for (int i = 0; i < 12; i++) rect(8 + i * 20, 8, 16, 16, (held >> i & 1) ? 0x7FFF : 0x2108);
        for (int i = 0; i < 16; i++) rect(8 + i * 15, 32, 12, 12, (counter >> i & 1) ? 0x03E0 : 0x2108);
        rect(28, 56, 16, 16, (ext & 0x80) ? 0x001F : 0x2108);
        rect(48, 56, 16, 16, (ext & 0x40) ? 0x2108 : 0x7C00);

        uint32_t touch = SHARED[SH_TOUCH];
        rect(mx - 3, my - 3, 7, 7, 0x0842);
        if (touch != 0xFFFFFFFF) {
            mx = (touch & 0xFFF) >> 4; my = (touch >> 16 & 0xFFF) >> 4;
            rect(mx - 3, my - 3, 7, 7, 0x03FF);
        } else {
            mx = my = -100;
        }

#ifdef STRESS
        GX(0xA4) = 0x001400C0; /* POLYGON_ATTR: both sides, alpha 20/31 */
        GX(0xA8) = 3 << 16 | 3 << 20 | 3 << 23 | 7u << 26; /* TEXIMAGE_PARAM: 64x64 direct, repeat */
#else
        GX(0xA4) = 0x001F00C0; /* POLYGON_ATTR: both sides, opaque */
#endif
        GX(0x100) = 0; /* BEGIN_VTXS triangles */
        for (int i = 0; i < TRIS; i++) {
            t[i].x += t[i].dx; t[i].y += t[i].dy;
            if (t[i].x < -3800 || t[i].x > 3400) t[i].dx = -t[i].dx;
            if (t[i].y < -3800 || t[i].y > 3300) t[i].dy = -t[i].dy;
            int x = t[i].x, y = t[i].y, z = t[i].z;
            GX(0x80) = t[i].c; /* COLOR */
            GX(0x88) = 0; /* TEXCOORD (ignored when texturing is off) */
            GX(0x8C) = (uint16_t)x | (uint32_t)(uint16_t)y << 16; GX(0x8C) = (uint16_t)z;
            GX(0x88) = 1024;
            GX(0x8C) = (uint16_t)(x + 384) | (uint32_t)(uint16_t)y << 16; GX(0x8C) = (uint16_t)z;
            GX(0x88) = 1024u << 16;
            GX(0x8C) = (uint16_t)x | (uint32_t)(uint16_t)(y + 512) << 16; GX(0x8C) = (uint16_t)z;
        }
        GX(0x104) = 0; /* END_VTXS */
        GX(0x140) = 0; /* SWAP_BUFFERS */
        wait_vblank();
    }
}
