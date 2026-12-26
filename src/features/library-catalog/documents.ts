import type { CatalogBeat, CatalogFile, CatalogProject, CatalogSource } from './catalog';
import { currentProjects } from './source';

type References = { assetIds: readonly string[] };
type Summary = Pick<CatalogProject, 'id' | 'title' | 'revision' | 'localEditor'> &
  References & {
    recovered?: boolean;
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

// A manifest can stay byte-for-byte identical when an update is damaged or lost.
function historyFiles(files: readonly CatalogFile[]) {
  const history = new Map<string, CatalogFile[]>();
  for (const file of files) {
    const id = /^drafts\/([^/]+)\/history\/[a-f0-9]{64}$/.exec(file.path)?.[1];
    if (!id) continue;
    const list = history.get(id) ?? [];
    list.push(file);
    history.set(id, list);
  }
  return history;
}

function sameHistory(before: CatalogFile[], after: CatalogFile[]) {
  return (
    before.length === after.length &&
    before.every(
      ({ path, size, modified }, i) =>
        path === after[i].path && size === after[i].size && modified === after[i].modified,
    )
  );
}

/** The scan supplies the inventory. Foreign YAML and arbitrary nested folders stay files only. */
export function withDocuments(
  read: DocumentReader,
  resolveAsset: (assetId: string, projectId: string) => string | null,
  fallback: CatalogSource = currentProjects,
): CatalogSource {
  type Verified = { project: CatalogProject; history: CatalogFile[] };
  let verified = new Map<string, Verified>();
  return async (files = [], signal, scan) => {
    const projects = new Map((await fallback()).map((project) => [project.id, project]));
    const cached = new Map(
      scan?.previous?.projects
        .filter((project) => project.location === `drafts/${project.id}/pulse.yaml`)
        .map((project) => [project.id, project]),
    );
    const history = historyFiles(files);
    const next = new Map<string, Verified>();
    let start = Date.now();
    const seen = new Set<string>();
    for (const { path: candidate } of files) {
      const id = /^drafts\/([a-zA-Z0-9_-]+)\/pulse\.yaml(?:\.previous)?$/.exec(candidate)?.[1];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      // Verify each folder once, always under its canonical manifest path.
      const path = `drafts/${id}/pulse.yaml`;
      if (Date.now() - start >= 8) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        start = Date.now();
      }
      if (signal?.aborted) return [];
      const previous = verified.get(id);
      // Only the current library's scan can supply a fallback. The reader may
      // outlive a library switch and see the same project ID in another folder.
      const retained = scan ? cached.get(id) : previous?.project;
      const records = history.get(id) ?? [];
      try {
        const reusable =
          previous &&
          previous.project.revision === retained?.revision &&
          sameHistory(previous.history, records)
            ? previous.project
            : undefined;
        const doc = await read(path, id, reusable?.revision);
        if (doc === null) {
          if (retained) throw new Error('Document marker has disappeared');
          continue;
        }
        if (doc === 'unchanged') {
          if (!reusable) throw new Error('No verified revision to reuse');
          projects.set(id, reusable);
          next.set(id, { project: reusable, history: records });
          continue;
        }
        if (doc.id !== id) throw new Error('Document does not match its project folder');
        const assets = (ids: readonly string[]) =>
          ids.map((assetId) => ({ id: assetId, path: resolveAsset(assetId, id) }));
        const project = {
          id,
          title: doc.title,
          revision: doc.revision,
          location: path,
          localEditor: doc.localEditor,
          assets: assets(doc.assetIds),
          beats: doc.beats.map(({ id: beatId, title, durationMs, assetIds }) => ({
            id: beatId,
            title,
            durationMs,
            assets: assets(assetIds),
          })),
        };
        if (doc.recovered) {
          scan?.unavailable(path);
          projects.set(id, retained ?? project);
        } else {
          projects.set(id, project);
          next.set(id, { project, history: records });
        }
      } catch {
        // Keep a last-known listing for this path only. Never let a cached or
        // recovered summary bypass verification on the next scan.
        scan?.unavailable(path);
        if (retained) projects.set(id, retained);
      }
    }
    if (!signal?.aborted) verified = next;
    return Array.from(projects.values());
  };
}
