import { Buffer } from 'buffer';

import { children, read64, required } from '@/features/export/mp4/boxes';

export type ExampleBeat = { title: string; startMs: number };

/** Only for the bundled demonstration. FFmpeg included a Nero chapter list alongside the
 * chapter track, so both platforms can read the same titles and times without a sidecar. */
export function exampleBeats(bytes: Uint8Array): ExampleBeat[] {
  const movie = required(children(Buffer.from(bytes)), 'moov');
  const metadata = required(children(movie), 'udta');
  const list = required(children(metadata), 'chpl');
  if (list[0] !== 1 || !list[8]) throw new Error('Missing example chapters.');

  let offset = 9;
  return Array.from({ length: list[8] }, () => {
    const startMs = read64(list, offset) / 10_000; // 100 ns ticks
    const length = list.readUInt8(offset + 8);
    offset += 9;
    if (!length || offset + length > list.length) throw new Error('Invalid example chapter.');
    const title = list.toString('utf8', offset, offset + length);
    offset += length;
    return { title, startMs };
  });
}

export function activeBeat(beats: ExampleBeat[], seconds: number) {
  return beats.findLastIndex((beat) => beat.startMs <= seconds * 1000);
}
