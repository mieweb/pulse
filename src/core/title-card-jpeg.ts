import { Buffer } from 'buffer';

export const TITLE_CARD_MAX_BYTES = 512 * 1024;
export const TITLE_CARD_MAX_SIDE = 2048;

/**
 * Our frame grabber and photo encoder emit single-scan baseline JPEGs. Strip APP and comment
 * segments (including EXIF, GPS and embedded thumbnails) before preview, import or publication.
 * Check the sizes and the complete scan again when reading a transferred draft or frozen Send.
 */
export function checkedTitleCardJpeg(input: Uint8Array): Buffer {
  const invalid = () => new Error('Invalid title card. Choose another picture.');
  if (input.length > TITLE_CARD_MAX_BYTES || input[0] !== 0xff || input[1] !== 0xd8)
    throw invalid();
  const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const keep = [data.slice(0, 2)];
  let components = 0;
  let cursor = 2;
  while (cursor + 4 <= data.length) {
    const start = cursor;
    if (data[cursor++] !== 0xff) throw invalid();
    const marker = data[cursor++];
    const length = data.readUInt16BE(cursor);
    const end = cursor + length;
    if (length < 2 || end > data.length) throw invalid();
    if (marker === 0xc0) {
      if (components || length < 11 || data[cursor + 2] !== 8) throw invalid();
      components = data[cursor + 7];
      if ((components !== 1 && components !== 3) || length !== 8 + 3 * components) throw invalid();
      const height = data.readUInt16BE(cursor + 3);
      const width = data.readUInt16BE(cursor + 5);
      if (!width || !height || Math.max(width, height) > TITLE_CARD_MAX_SIDE) throw invalid();
    } else if (marker === 0xda) {
      if (
        !components ||
        length !== 6 + 2 * components ||
        data[cursor + 2] !== components ||
        end + 2 >= data.length
      )
        throw invalid();
      // Only byte stuffing and restart markers may interrupt the scan before the terminal EOI.
      for (let i = end; i < data.length; i++) {
        if (data[i] !== 0xff) continue;
        const code = data[++i];
        if (code === 0 || (code >= 0xd0 && code <= 0xd7)) continue;
        if (code !== 0xd9 || i !== data.length - 1) throw invalid();
        return Buffer.concat([...keep, data.slice(start)]);
      }
      throw invalid();
    } else if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      cursor = end;
      continue;
    } else if (![0xc4, 0xdb, 0xdd].includes(marker) || keep.length > 64) {
      throw invalid();
    }
    keep.push(data.slice(start, end));
    cursor = end;
  }
  throw invalid();
}
