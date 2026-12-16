import type { CatalogBeat, CatalogProject, CatalogSource } from './catalog';
import { currentProjects } from './source';

type References = { assetIds: readonly string[] };
type Summary = Pick<CatalogProject, 'id' | 'title' | 'revision'> &
  References & {
    beats: readonly (Pick<CatalogBeat, 'id' | 'title' | 'durationMs'> & References)[];
  };
type ReadResult = Summary | 'unchanged' | null;

/**
 * Verify a marked Pulse document, returning null for unrelated or supplemental YAML.
 * Only return 'unchanged' for a previously verified revision. Throw on failed verification.
 */
export type DocumentReader = (
  location: string,
  projectId: string,
  previousRevision?: string,
) => ReadResult | Promise<ReadResult>;

/** The scan supplies the inventory. Foreign YAML and arbitrary nested folders stay files only. */
export function withDocuments(
  read: DocumentReader,
  resolveAsset: (assetId: string, projectId: string) => string | null,
  fallback: CatalogSource = currentProjects,
): CatalogSource {
  let verified = new Map<string, CatalogProject>();
  return async (files = [], signal) => {
    const projects = new Map((await fallback()).map((project) => [project.id, project]));
    const next = new Map<string, CatalogProject>();
    let start = Date.now();
    for (const { path } of files) {
      const id = /^drafts\/([a-zA-Z0-9_-]+)\/pulse\.yaml$/.exec(path)?.[1];
      if (!id) continue;
      if (Date.now() - start >= 8) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        start = Date.now();
      }
      if (signal?.aborted) return [];
      const previous = verified.get(id);
      const doc = await read(path, id, previous?.revision);
      if (doc === null) continue;
      if (doc === 'unchanged') {
        if (!previous) throw new Error('No verified revision to reuse');
        next.set(id, previous);
      } else {
        if (doc.id !== id) throw new Error('Document does not match its project folder');
        const assets = (ids: readonly string[]) =>
          ids.map((assetId) => ({ id: assetId, path: resolveAsset(assetId, id) }));
        next.set(id, {
          id,
          title: doc.title,
          revision: doc.revision,
          location: path,
          assets: assets(doc.assetIds),
          beats: doc.beats.map(({ id: beatId, title, durationMs, assetIds }) => ({
            id: beatId,
            title,
            durationMs,
            assets: assets(assetIds),
          })),
        });
      }
      projects.set(id, next.get(id)!);
    }
    if (!signal?.aborted) verified = next;
    return Array.from(projects.values());
  };
}
