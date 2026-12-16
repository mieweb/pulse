import { stringify } from 'yaml';

export const BEAT_YAML = 'pulse.yaml';
type Row = Record<string, unknown>;

/** File names are assigned by the ZIP writer after resolving basename collisions. */
export function beatYaml(rows: readonly Row[], media: readonly { path: string; entry?: string }[]) {
  const entries = new Map(media.map((m) => [m.path, m.entry]));
  return stringify({
    version: 1,
    beats: [...rows]
      .sort(
        (a, b) =>
          String(a.draftId).localeCompare(String(b.draftId)) || Number(a.order) - Number(b.order),
      )
      .map((row) => ({
        id: row.id,
        draftId: row.draftId,
        order: row.order,
        video: entries.get(String(row.originalFilename)),
        ...(typeof row.stabilization === 'string' && {
          stabilization: {
            ...JSON.parse(row.stabilization),
            sourceVideo: entries.get(String(row.stabilizationSource)),
          },
        }),
      })),
  });
}
