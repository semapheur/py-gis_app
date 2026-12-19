/**
 * Pure-browser 16-bit RGB PNG encoder (RFC 2083) using CompressionStream("deflate").
 * Zero external dependencies.
 */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate");
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  void writer.write(copy);
  void writer.close();
  const buf = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Encodes linear/display RGB float32 values in [0, 1] into a 16-bit-per-channel PNG Blob.
 */
export async function encodePng16(
  width: number,
  height: number,
  rgbFloat: Float32Array,
): Promise<Blob> {
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 16; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  // Filter byte (0 = None) + width * 3 channels * 2 bytes per row
  const rowBytes = 1 + width * 6;
  const raw = new Uint8Array(rowBytes * height);
  const rv = new DataView(raw.buffer);

  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    const srcRow = y * width * 3;
    let dst = rowStart + 1;
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * 3;
      const r = Math.min(1, Math.max(0, rgbFloat[s] ?? 0));
      const g = Math.min(1, Math.max(0, rgbFloat[s + 1] ?? 0));
      const b = Math.min(1, Math.max(0, rgbFloat[s + 2] ?? 0));
      rv.setUint16(dst, Math.round(r * 65535), false);
      rv.setUint16(dst + 2, Math.round(g * 65535), false);
      rv.setUint16(dst + 4, Math.round(b * 65535), false);
      dst += 6;
    }
  }

  const compressed = await zlibDeflate(raw);
  const ihdrChunk = makeChunk("IHDR", ihdr);
  const idatChunk = makeChunk("IDAT", compressed);
  const iendChunk = makeChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let off = 0;
  out.set(signature, off);
  off += signature.length;
  out.set(ihdrChunk, off);
  off += ihdrChunk.length;
  out.set(idatChunk, off);
  off += idatChunk.length;
  out.set(iendChunk, off);

  return new Blob([out], { type: "image/png" });
}
