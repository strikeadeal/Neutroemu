/* Neutroemu test cartridge, ARM7 side: forwards X/Y/pen/hinge and touch position to the ARM9,
 * and plays a quiet continuous 440 Hz square wave so the audio path can be measured. */
#include "common.h"

#define EXTKEYIN R16(0x04000136)
#define SPICNT R16(0x040001C0)
#define SPIDATA R16(0x040001C2)
#define HALTCNT R8(0x04000301)
#define POWCNT2 R16(0x04000304)
#define SOUNDCNT R16(0x04000500)
#define IE R32(0x04000210)
#define IF R32(0x04000214)
#define DISPSTAT R16(0x04000004)
#define VCOUNT R16(0x04000006)

static uint32_t tsc(uint8_t cmd) {
    SPICNT = 0x8A01; /* enable, hold CS, touchscreen, 2 MHz */
    SPIDATA = cmd;
    while (SPICNT & 0x80) {}
    SPIDATA = 0;
    while (SPICNT & 0x80) {}
    uint32_t hi = SPIDATA & 0x7F;
    SPICNT = 0x8201; /* release CS after the last byte */
    SPIDATA = 0;
    while (SPICNT & 0x80) {}
    return (hi << 5) | ((SPIDATA & 0xFF) >> 3);
}

int main(void) {
    POWCNT2 = 1;      /* speakers on */
    SOUNDCNT = 0x807F; /* master enable, full master volume */
    /* Channel 8 (PSG): 440 Hz square, 50% duty, volume 24, centred. */
    R16(0x04000488) = (uint16_t)(0x10000 - 16756991 / (440 * 8));
    R32(0x04000480) = 24 | (64 << 16) | (3 << 24) | (3u << 29) | (1u << 31);

    /* The pen-down bit in EXTKEYIN only works while the touchscreen controller's last command
     * left its power-down bits at 00, so make every last command of a read end that way. */
    tsc(0x90);
    IE = 1; /* VBlank, used only to wake from halt */
    DISPSTAT |= 1 << 3;
    for (;;) {
        uint32_t ext = EXTKEYIN;
        SHARED[SH_EXTKEYS] = ext;
        SHARED[SH_TOUCH] = (ext & 0x40) ? 0xFFFFFFFF : (tsc(0x91) << 16 | tsc(0xD0));
        SHARED[SH_FRAMES7]++;
#ifdef STRESS
        while (VCOUNT != 192) {} /* busy, as a worst case */
        while (VCOUNT == 192) {}
#else
        IF = 1;
        while (!(IF & 1)) HALTCNT = 0x80;
#endif
    }
}
