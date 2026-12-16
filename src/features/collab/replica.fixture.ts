import { Replica } from './replica';

export type { Manifest } from './replica';
export { Replica };

export const beat = (id: string) => ({
  id,
  title: id,
  assetId: 'asset-' + id,
  sourceDurationMs: 10_000,
});

export function seedReplica(id = 'pulse', title = 'Pulse', ids = ['A', 'B', 'C', 'D', 'E']) {
  return Replica.create({ id, title, beats: ids.map(beat) });
}
