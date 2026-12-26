import { expect, it, jest } from '@jest/globals';

import { digest, parseManifest, Replica } from './replica';
import { deletionEntry } from './shared-activity';
import { documentPreview } from './shared-history';

jest.mock('expo-file-system', () => ({}));
jest.mock('./draft-bridge', () => ({}));
jest.mock('./editor-sync', () => ({}));
jest.mock('./originals', () => ({}));

const beat = (id: string, title: string) => ({
  id,
  title,
  assetId: digest(title) + '.mov',
  sourceDurationMs: 1000,
});

it('waits for the private journal before offering or resolving an older imported deletion', () => {
  const earlier = deletionEntry({ receiptId: 'old', deleted: beat('a', 'First version') });
  const later = deletionEntry({ receiptId: 'new', deleted: beat('a', 'Latest version') });
  const owner = Replica.create({
    id: 'pulse',
    title: 'Draft',
    beats: [beat('b', 'Closing')],
    priorHistory: JSON.stringify({ version: 1, past: [], future: [], earlier: [earlier] }),
    personal: { revision: digest('private'), activity: [later] },
  });
  const [seed, imported, journal] = owner.save().files.values();
  const guest = Replica.fromUpdate(seed);
  guest.receive(imported);
  guest.remove('b');
  const partial = parseManifest(guest.toYAML());
  expect(partial.privateHistoryPending).toBe(true);
  expect(partial.priorHistory?.earlier).toEqual([earlier]);
  const stale = 'recovered:old';
  const { rows, removal } = documentPreview(undefined, partial, stale);
  expect(removal).toBeUndefined();
  expect(rows).toMatchObject([{ restore: { name: 'Closing' } }, { key: 'waiting-private' }]);
  expect(documentPreview(undefined, partial, rows[0].key).removal?.beat.id).toBe('b');

  guest.receive(journal);
  const complete = parseManifest(guest.toYAML());
  const preview = documentPreview(undefined, complete, 'shared:new');
  expect(preview.removal?.beat.title).toBe('Latest version');
  expect(preview.rows.find((row) => row.key === stale)).not.toHaveProperty('restore');
  expect(documentPreview(undefined, complete, stale).removal).toBeUndefined();
});
