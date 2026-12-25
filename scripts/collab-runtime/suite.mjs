import '../../src/features/collab/replica.test.ts';
import '../../src/features/collab/concurrent-undo.test.ts';
import '../../src/features/collab/editor-delta.test.ts';
import { Replica } from '../../src/features/collab/replica.ts';
import { expect, passed } from './assertions.mjs';

// Carry the same revision and real update bytes from Hermes into JSC and back.
// The host serializes the in-memory files for transport only.
const prior = globalThis.input;
const title = 'Día de rodaje 🎬';
const beat = { id: 'intro', title, assetId: 'camera-2', sourceDurationMs: 3750 };
const replica = prior
  ? Replica.open({
      yaml: prior.yaml,
      files: new Map(prior.files.map(([id, bytes]) => [id, new Uint8Array(bytes)])),
    })
  : Replica.create({ id: 'shoot', title: 'Interview', beats: [beat] });

if (!prior) replica.trim('intro', 100, 3600);
if (prior && !globalThis.HermesInternal) replica.caption('intro', 'أهلاً');
expect(replica.beat('intro')).toMatchObject({
  ...beat,
  startMs: 100,
  endMs: 3600,
  caption: prior ? 'أهلاً' : '',
});
expect(replica.pending.length).toBe(prior ? 2 : 1);
const { yaml, files } = replica.save();
print(
  JSON.stringify({ passed, yaml, files: [...files].map(([id, bytes]) => [id, Array.from(bytes)]) }),
);
