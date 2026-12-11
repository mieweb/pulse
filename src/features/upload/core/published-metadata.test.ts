import { describe, expect, it, jest } from '@jest/globals';

import type { Segment } from '@/db/schema';

import { readPublishedMetadata } from './published-metadata';

const mockDraft = { description: 'Authored description', descriptionGenerated: false };
jest.mock('@/db/drafts', () => ({
  draftDescriptionQuery: () => Promise.resolve([mockDraft]),
  getDraftName: () => Promise.resolve('Public title'),
}));
jest.mock('@/db/local-settings', () => ({ installationId: () => 'install-a' }));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (algorithm: string, text: string) =>
    jest
      .requireActual<typeof import('node:crypto')>('node:crypto')
      .createHash(algorithm)
      .update(text)
      .digest('hex'),
}));

const draft = 'eb7c639a-3693-43e8-854a-27152ff9987c';
const publication = '39841548-c1c3-461e-a2ac-6b3e0ec3f648';
const beat = '9071e038-43eb-40b8-9cf7-aea703edf740';
const clip = (id: string, durationMs: number) =>
  ({
    id,
    durationMs,
    title: 'Beat title',
    originalFilename: 'private-path',
    editedFilename: null,
    editState: null,
    holdEndMs: 0,
  }) as Segment;

describe('publishable metadata', () => {
  it('selects public text, preserves UUIDs, and omits clips with no playback duration', async () => {
    const result = await readPublishedMetadata(draft, publication, 930, [
      clip('zero', 0),
      clip(beat, 1000),
    ]);
    expect(result).toEqual({
      pulseId: draft,
      publicationId: publication,
      title: 'Public title',
      description: 'Authored description',
      beats: [{ segmentId: beat, title: 'Beat title', startMs: 0, endMs: 930 }],
    });
  });

  it('omits automatically generated text until the author has supplied a description', async () => {
    mockDraft.descriptionGenerated = true;
    try {
      expect(
        (await readPublishedMetadata(draft, publication, 1000, [clip(beat, 1000)])).description,
      ).toBeNull();
    } finally {
      mockDraft.descriptionGenerated = false;
    }
  });

  it('gives legacy local text keys stable scoped UUIDs, independent of publication', async () => {
    const first = await readPublishedMetadata('legacy-pulse', publication, 1000, [
      clip('legacy-beat', 1000),
    ]);
    const again = await readPublishedMetadata('legacy-pulse', draft, 1000, [
      clip('legacy-beat', 1000),
    ]);
    const other = await readPublishedMetadata('another-pulse', publication, 1000, [
      clip('legacy-beat', 1000),
    ]);
    const uuidV8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(first.pulseId).toMatch(uuidV8);
    expect(first.beats[0].segmentId).toMatch(uuidV8);
    expect(again.pulseId).toBe(first.pulseId);
    expect(again.beats).toEqual(first.beats);
    expect(other.beats[0].segmentId).not.toBe(first.beats[0].segmentId);
  });
});
