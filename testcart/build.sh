#!/bin/sh
# Builds testcart.nds, testcart-stress.nds and testcart-ir.nds with a stock arm-none-eabi GCC
# (Ubuntu/Debian: apt install gcc-arm-none-eabi). Output goes to $1 (default: build/).
set -eu
cd "$(dirname "$0")"
OUT=${1:-build}
mkdir -p "$OUT"
CFLAGS="-O2 -marm -ffreestanding -nostdlib -fno-builtin -Wall -Wextra -Werror -Wno-unused-parameter"
for v in "" "-stress" "-ir"; do
    D=""; CODE=NXTC
    [ "$v" = "-stress" ] && D="-DSTRESS"
    [ "$v" = "-ir" ] && D="-DIR" && CODE=INXT
    arm-none-eabi-gcc $CFLAGS $D -mcpu=arm946e-s -T link.ld -Wl,--defsym=__load_addr=0x02000000 \
        -Wl,--defsym=__stack_top=0x023F0000 crt0.s arm9.c -o "$OUT/arm9$v.elf"
    arm-none-eabi-gcc $CFLAGS $D -mcpu=arm7tdmi -T link.ld -Wl,--defsym=__load_addr=0x03800000 \
        -Wl,--defsym=__stack_top=0x0380FD00 crt0.s arm7.c -o "$OUT/arm7$v.elf"
    arm-none-eabi-objcopy -O binary "$OUT/arm9$v.elf" "$OUT/arm9$v.bin"
    arm-none-eabi-objcopy -O binary "$OUT/arm7$v.elf" "$OUT/arm7$v.bin"
    python3 pack.py "$OUT/arm9$v.bin" "$OUT/arm7$v.bin" "$OUT/testcart$v.nds" $CODE
done
ls -l "$OUT"/*.nds
