import { Buffer } from 'buffer';

export const TITLE_CARD_MAX_BYTES = 512 * 1024;
export const TITLE_CARD_MAX_SIDE = 2048;

const invalid = () => new Error('Invalid title card. Choose another picture.');

/** A DHT can pack several tables. Baseline JPEG allows DC 0/1 and AC 0/1. */
function readHuffmanTables(data: Buffer, tables: Set<number>) {
  let i = 0;
  while (i < data.length) {
    const table = data[i++];
    if (![0, 1, 0x10, 0x11].includes(table) || i + 16 > data.length) throw invalid();
    let count = 0;
    let available = 1;
    for (let bits = 1; bits <= 16; bits++) {
      const entries = data[i++];
      count += entries;
      // Each unused prefix branches twice. JPEG reserves the all-ones code.
      available = 2 * available - entries;
      if (available <= 0) throw invalid();
    }
    if (!count || count > 256 || i + count > data.length) throw invalid();
    const symbols = data.subarray(i, i + count);
    for (const symbol of symbols) {
      if (table < 0x10) {
        if (symbol > 11) throw invalid();
      } else {
        // AC run/size pairs. Only end-of-block and a run of 16 zeros have size zero.
        const size = symbol & 15;
        if (size > 10 || (!size && symbol !== 0 && symbol !== 0xf0)) throw invalid();
      }
    }
    tables.add(table);
    i += count;
  }
}

/**
 * Our frame grabber and photo encoder emit single-scan baseline JPEGs. Strip APP and comment
 * segments (including EXIF, GPS and embedded thumbnails) before preview, import or publication.
 * Check the headers, required tables and scan boundaries without decoding the pixels.
 */
export function checkedTitleCardJpeg(input: Uint8Array): Buffer {
  if (input.length > TITLE_CARD_MAX_BYTES || input[0] !== 0xff || input[1] !== 0xd8)
    throw invalid();
  const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const keep = [data.slice(0, 2)];
  const quantization = new Set<number>();
  const huffman = new Set<number>();
  const components = new Map<number, number>(); // Frame component ID to quantization table.
  let restarts = false;
  let cursor = 2;
  while (cursor + 4 <= data.length) {
    const start = cursor;
    if (data[cursor++] !== 0xff) throw invalid();
    const marker = data[cursor++];
    const length = data.readUInt16BE(cursor);
    const end = cursor + length;
    if (length < 2 || end > data.length) throw invalid();
    if (keep.length > 64) throw invalid();
    if (marker === 0xdb) {
      // Each baseline DQT entry has a table ID and 64 nonzero, 8-bit values.
      if (length === 2 || (length - 2) % 65) throw invalid();
      for (let i = cursor + 2; i < end; i += 65) {
        if (data[i] > 3 || data.subarray(i + 1, i + 65).includes(0)) throw invalid();
        quantization.add(data[i]);
      }
    } else if (marker === 0xc4) {
      if (length === 2) throw invalid();
      readHuffmanTables(data.subarray(cursor + 2, end), huffman);
    } else if (marker === 0xdd) {
      if (length !== 4) throw invalid();
      restarts = data.readUInt16BE(cursor + 2) !== 0;
    } else if (marker === 0xc0) {
      if (components.size || length < 11 || data[cursor + 2] !== 8) throw invalid();
      const count = data[cursor + 7];
      if ((count !== 1 && count !== 3) || length !== 8 + 3 * count) throw invalid();
      const height = data.readUInt16BE(cursor + 3);
      const width = data.readUInt16BE(cursor + 5);
      if (!width || !height || Math.max(width, height) > TITLE_CARD_MAX_SIDE) throw invalid();
      let blocks = 0;
      for (let i = cursor + 8; i < end; i += 3) {
        const id = data[i];
        const h = data[i + 1] >> 4;
        const v = data[i + 1] & 15;
        if (components.has(id) || !h || h > 4 || !v || v > 4) throw invalid();
        blocks += h * v;
        components.set(id, data[i + 2]);
      }
      if (count > 1 && blocks > 10) throw invalid();
    } else if (marker === 0xda) {
      if (
        !components.size ||
        length !== 6 + 2 * components.size ||
        data[cursor + 2] !== components.size ||
        data[end - 3] !== 0 ||
        data[end - 2] !== 63 ||
        data[end - 1] !== 0 ||
        end + 2 >= data.length
      )
        throw invalid();
      // Tables may follow SOF. By SOS each component needs its own declared selectors.
      let offset = cursor + 3;
      for (const [id, table] of components) {
        const component = data[offset++];
        const selectors = data[offset++];
        if (
          component !== id ||
          !quantization.has(table) ||
          !huffman.has(selectors >> 4) ||
          !huffman.has(0x10 | (selectors & 15))
        )
          throw invalid();
      }
      // Only byte stuffing and restart markers may interrupt the scan before the terminal EOI.
      let restart = 0;
      for (let i = end; i < data.length; i++) {
        if (data[i] !== 0xff) continue;
        const code = data[++i];
        if (code === 0) continue;
        if (restarts && code === 0xd0 + (restart % 8)) {
          restart++;
          continue;
        }
        if (code !== 0xd9 || i !== data.length - 1) throw invalid();
        return Buffer.concat([...keep, data.slice(start)]);
      }
      throw invalid();
    } else if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      cursor = end;
      continue;
    } else {
      throw invalid();
    }
    keep.push(data.slice(start, end));
    cursor = end;
  }
  throw invalid();
}
