// DS cartridge header and banner parsing (everything the library needs without the emulator).

export function crc16(bytes, crc = 0xffff) {
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

const ascii = (b) => String.fromCharCode(...b).replace(/\0.*$/s, '').trim();

// `head` must hold at least the first 0x4008 bytes of the file (or the whole file if smaller).
export function parseHeader(head) {
  if (head.length < 0x200) throw new Error('This file is too small to be a DS game.');
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (crc16(head.subarray(0, 0x15e)) !== v.getUint16(0x15e, true)) {
    throw new Error('This file isn’t a DS game (its header checksum doesn’t match). Choose a .nds file.');
  }
  const code = ascii(head.subarray(0xc, 0x10));
  const arm9Offset = v.getUint32(0x20, true);
  let encrypted = false;
  if (arm9Offset >= 0x4000 && arm9Offset < 0x8000 && head.length >= 0x4008) {
    const a = v.getUint32(0x4000, true), b = v.getUint32(0x4004, true);
    encrypted = !(a === 0xe7ffdeff && b === 0xe7ffdeff) && !(a === 0 && b === 0);
  }
  return {
    title: ascii(head.subarray(0, 12)),
    code,
    codeNum: v.getUint32(0xc, true),
    headerCrc: v.getUint16(0x15e, true),
    bannerOffset: v.getUint32(0x68, true),
    encrypted, // secure area still encrypted: Dust needs the ARM7 BIOS to decrypt it
    id: `${code.replace(/[^\w#]/g, '_') || 'GAME'}-${v.getUint16(0x15e, true).toString(16).padStart(4, '0')}`,
  };
}

// Banner: 32x32 4bpp tiled icon + 16-colour palette + UTF-16 titles. Returns the English
// title's first line and the icon as RGBA (or nulls if the banner is missing/garbled).
export function parseBanner(b) {
  if (!b || b.length < 0x440) return { name: null, icon: null };
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const pal = [];
  for (let i = 0; i < 16; i++) {
    const c = v.getUint16(0x220 + i * 2, true);
    pal.push([(c & 31) * 255 / 31, ((c >> 5) & 31) * 255 / 31, ((c >> 10) & 31) * 255 / 31, i ? 255 : 0]);
  }
  const icon = new Uint8ClampedArray(32 * 32 * 4);
  for (let t = 0; t < 16; t++) {
    for (let p = 0; p < 64; p++) {
      const byte = b[0x20 + t * 32 + (p >> 1)];
      const idx = p & 1 ? byte >> 4 : byte & 15;
      const x = (t & 3) * 8 + (p & 7), y = (t >> 2) * 8 + (p >> 3);
      icon.set(pal[idx], (y * 32 + x) * 4);
    }
  }
  const title = new TextDecoder('utf-16le').decode(b.subarray(0x340, 0x440)).replace(/\0.*$/s, '');
  const name = title.split('\n')[0].trim() || null;
  return { name, icon };
}

// Reads what the library needs from a game file (a Blob/File) without loading all of it.
export async function inspect(file) {
  const head = new Uint8Array(await file.slice(0, 0x4008).arrayBuffer());
  const h = parseHeader(head);
  let banner = { name: null, icon: null };
  if (h.bannerOffset && h.bannerOffset + 0x840 <= file.size) {
    banner = parseBanner(new Uint8Array(await file.slice(h.bannerOffset, h.bannerOffset + 0x840).arrayBuffer()));
  }
  return { ...h, name: banner.name || h.title || file.name, icon: banner.icon, size: file.size };
}

// Save sizes Dust supports, matching core/src/gamedb.rs SaveType (index = type).
export const SAVE_TYPES = [
  { name: 'No save', len: 0 },
  { name: 'EEPROM 512 B', len: 0x200 },
  { name: 'EEPROM 8 KB', len: 0x2000 },
  { name: 'EEPROM 64 KB', len: 0x10000 },
  { name: 'FRAM 128 KB', len: 0x20000 },
  { name: 'Flash 256 KB', len: 0x40000 },
  { name: 'Flash 512 KB', len: 0x80000 },
  { name: 'Flash 1 MB', len: 0x100000 },
];

// Accepts raw saves (.sav, melonDS) and DeSmuME .dsv (raw + 122-byte footer). Returns the raw
// save bytes or throws with a message for the player.
export function normaliseSave(bytes) {
  const footer = new TextEncoder().encode('|-DESMUME SAVE-|');
  const tail = bytes.subarray(bytes.length - footer.length);
  if (bytes.length > 122 && tail.every((b, i) => b === footer[i])) bytes = bytes.subarray(0, bytes.length - 122);
  if (!SAVE_TYPES.some((t) => t.len && t.len === bytes.length)) {
    throw new Error(`A ${bytes.length}-byte file isn’t a DS save. Saves are 512 B, 8 KB, 64 KB, 128 KB, 256 KB, 512 KB or 1 MB.`);
  }
  return bytes;
}
