// Minimal ZIP writer (no compression: JPEGs are already compressed). Used where the browser cannot write to a folder.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = bytes => { let c = ~0; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };

export class Zip {
  parts = []; directory = []; size = 0; count = 0;
  async add(name, blob) {
    const label = new TextEncoder().encode(name), crc = crc32(new Uint8Array(await blob.arrayBuffer())), d = new Date();
    const time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, date = d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate();
    const head = (signature, extra) => {
      const v = new DataView(new ArrayBuffer(signature === 0x04034b50 ? 30 : 46));
      let o = 0; const u16 = n => { v.setUint16(o, n, true); o += 2; }, u32 = n => { v.setUint32(o, n, true); o += 4; };
      u32(signature); if (extra) u16(20); u16(20); u16(0x0800); u16(0); u16(time); u16(date); u32(crc); u32(blob.size); u32(blob.size); u16(label.length); u16(0);
      if (extra) { u16(0); u16(0); u16(0); u32(0); u32(this.size); }
      return v.buffer;
    };
    this.directory.push(head(0x02014b50, true), label);
    this.parts.push(head(0x04034b50, false), label, blob);
    this.size += 30 + label.length + blob.size; this.count++;
  }
  finish() {
    const directory = new Blob(this.directory), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, this.count, true); end.setUint16(10, this.count, true);
    end.setUint32(12, directory.size, true); end.setUint32(16, this.size, true);
    return new Blob([...this.parts, directory, end.buffer], { type: 'application/zip' });
  }
}
