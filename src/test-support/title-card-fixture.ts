import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { children, required } from '@/features/export/mp4/boxes';

/** Read the standard JPEG cover independently of a Pulse draft or the writer's inputs. */
export function embeddedJpeg(mp4: Buffer): Buffer {
  const movie = children(required(children(mp4), 'moov'));
  const metadata = required(children(required(movie, 'udta')), 'meta');
  const tags = required(children(metadata.slice(4)), 'ilst');
  const data = required(children(required(children(tags), 'covr')), 'data');
  if (data.readUInt32BE(0) !== 13 || data.readUInt32BE(4) !== 0) throw new Error('Expected JPEG.');
  return data.slice(8);
}

export const sampleCard = embeddedJpeg(
  readFileSync(resolve(__dirname, '../../pages/examples/pulse-beats/title-card.mp4')),
);
