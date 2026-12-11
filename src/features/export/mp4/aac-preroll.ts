import { Buffer } from 'buffer';

import { read64, u32, u64, type Atom } from './boxes';

/** Android muxes two 1024-sample AAC packets before its first audible frame. Its roll group
 * requires just one packet for decoding. Remove the other packet from the copy map rather
 * than granting an exception to the hidden-sample check. Only rewrite this native layout:
 * other edits, chunk maps and sample groups still pass through the usual presentation check. */
export function normalizeAndroidAacPreroll(tables: Atom[], edit: Buffer | null, mdhd: Buffer) {
  if (!edit || edit.readUInt32BE(4) !== 1) return edit;
  const wide = edit[0] === 1;
  const startOffset = wide ? 16 : 12;
  if (
    edit.length !== (wide ? 28 : 20) ||
    (wide && edit.readUInt32BE(startOffset) !== 0) ||
    edit.readUInt32BE(wide ? startOffset + 4 : startOffset) !== 2048 ||
    edit.readInt32BE(wide ? 24 : 16) !== 65536
  )
    return edit;

  const {
    stsd,
    stsc,
    stsz: sizes,
    co64,
    stco,
    stts: times,
    sgpd,
    sbgp: groups,
  } = Object.fromEntries(tables.map((table) => [table.type, table]));
  const offsets = co64 ?? stco;
  if (tables.length !== 7 || !stsd || !stsc || !sizes || !offsets || !times || !sgpd || !groups)
    return edit;
  const count = sizes.data.readUInt32BE(8);
  // One sample per chunk, a single AAC description, and roll distance -1 for every sample.
  const roll = Buffer.from('roll');
  if (
    count < 3 ||
    stsd.data.readUInt32BE(4) !== 1 ||
    stsd.data.toString('latin1', 12, 16) !== 'mp4a' ||
    !stsc.data.equals(Buffer.concat([0, 1, 1, 1, 1].map(u32))) ||
    !sgpd.data.equals(
      Buffer.concat([u32(0x01000000), roll, u32(2), u32(1), Buffer.from([0xff, 0xff])]),
    ) ||
    !groups.data.equals(Buffer.concat([u32(0), roll, u32(1), u32(count), u32(1)])) ||
    offsets.data.readUInt32BE(4) !== count ||
    times.data.readUInt32BE(8) < 2 ||
    times.data.readUInt32BE(12) !== 1024
  )
    return edit;

  // Neither the source file nor its header buffers are modified. The removed chunk will
  // never be visited by mediaChunks, so its compressed bytes cannot reach the publication.
  const dropFirst = (data: Buffer, header: number, width: number) =>
    Buffer.concat([data.slice(0, header - 4), u32(count - 1), data.slice(header + width)]);
  sizes.data = dropFirst(sizes.data, 12, sizes.data.readUInt32BE(4) ? 0 : 4);
  offsets.data = dropFirst(offsets.data, 8, offsets.type === 'co64' ? 8 : 4);
  times.data = Buffer.from(times.data);
  times.data.writeUInt32BE(times.data.readUInt32BE(8) - 1, 8);
  groups.data = Buffer.from(groups.data);
  groups.data.writeUInt32BE(count - 1, 12);

  const durationOffset = mdhd[0] ? 24 : 16;
  const duration = mdhd[0] ? read64(mdhd, durationOffset) : mdhd.readUInt32BE(durationOffset);
  (mdhd[0] ? u64(duration - 1024) : u32(duration - 1024)).copy(mdhd, durationOffset);
  const normalizedEdit = Buffer.from(edit);
  (wide ? u64(1024) : u32(1024)).copy(normalizedEdit, startOffset);
  return normalizedEdit;
}
