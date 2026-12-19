#!/usr/bin/env python3
"""Packs ARM9/ARM7 binaries into a minimal .nds image (no logo, no filesystem, not encrypted).
Usage: pack.py arm9.bin arm7.bin out.nds [game code, default NXTC]"""
import struct, sys

def crc16(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc

arm9, arm7 = open(sys.argv[1], 'rb').read(), open(sys.argv[2], 'rb').read()
ARM9_ADDR, ARM7_ADDR = 0x02000000, 0x03800000
pad = lambda b: b + b'\0' * (-len(b) % 0x200)
arm9_off = 0x200  # outside 0x4000..0x7FFF, so no secure area
arm7_off = arm9_off + len(pad(arm9))
body = pad(arm9) + pad(arm7)
total = 0x200 + len(body)
size = 1 << max(17, (total - 1).bit_length())
h = bytearray(0x200)
h[0:12] = b'NEUTROTEST'.ljust(12, b'\0')
h[12:16] = (sys.argv[4] if len(sys.argv) > 4 else 'NXTC').encode()
h[16:18] = b'00'
h[0x14] = max(0, (size >> 17).bit_length() - 1)  # capacity: 128 KiB << n
struct.pack_into('<4I', h, 0x20, arm9_off, ARM9_ADDR, ARM9_ADDR, len(arm9))
struct.pack_into('<4I', h, 0x30, arm7_off, ARM7_ADDR, ARM7_ADDR, len(arm7))
struct.pack_into('<II', h, 0x60, 0x00586000, 0x001808F8)  # usual ROM control values
struct.pack_into('<II', h, 0x80, total, 0x4000)
struct.pack_into('<H', h, 0x15E, crc16(h[:0x15E]))
open(sys.argv[3], 'wb').write(bytes(h) + body + b'\xFF' * (size - total))
