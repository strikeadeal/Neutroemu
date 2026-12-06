#include <stdint.h>
#define R8(a) (*(volatile uint8_t *)(a))
#define R16(a) (*(volatile uint16_t *)(a))
#define R32(a) (*(volatile uint32_t *)(a))

/* ARM7 -> ARM9 mailbox in main RAM. */
#define SHARED ((volatile uint32_t *)0x023FE000)
enum { SH_EXTKEYS, SH_TOUCH, SH_FRAMES7, SH_COUNT };
