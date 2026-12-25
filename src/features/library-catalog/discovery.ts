import { Directory } from 'expo-file-system';

import { documentDir } from '@/utils/storage-root';

import { unavailable, type Catalog, type CatalogFile, type CatalogSource } from './catalog';

export const libraryFolder = () => new Directory(documentDir(), 'drafts');

/** Metadata only. Never follow a document-supplied path, open a movie or modify the library. */
export async function discover(
  source: CatalogSource,
  previous: Catalog | null,
  signal: AbortSignal,
): Promise<Catalog | null> {
  const files: CatalogFile[] = [];
  const unknown: string[] = [];
  let absentRoot = false;
  const root = libraryFolder();
  const pending = [{ directory: root, path: 'drafts' }];
  let start = Date.now();
  while (pending.length) {
    if (signal.aborted) return null;
    const { directory, path } = pending.pop()!;
    let entries;
    try {
      entries = directory.list();
    } catch {
      // Fresh installs have no drafts folder. Once we know about media, assume a failed
      // listing means loss of access and keep the previous entries for that subtree.
      if (directory === root && !previous?.files.length && !root.exists) absentRoot = true;
      else unknown.push(path);
      continue;
    }
    for (const entry of entries) {
      if (Date.now() - start >= 8) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (signal.aborted) return null;
        start = Date.now();
      }
      const child = path + '/' + entry.name;
      if (entry instanceof Directory) {
        pending.push({ directory: entry, path: child });
        continue;
      }
      try {
        const info = entry.info();
        if (!info.exists) {
          unknown.push(child);
          continue;
        }
        files.push({
          path: child,
          type: entry.type || 'application/octet-stream',
          size: info.size ?? null,
          modified: info.modificationTime ?? null,
        });
      } catch {
        unknown.push(child);
      }
    }
  }
  if (signal.aborted) return null;
  // A readable file can fail document verification. Keep its fresh file metadata
  // separate from unreadable paths where we need to retain the previous file row.
  const unverified: string[] = [];
  let projects = await source(files, signal, {
    previous,
    unavailable: (path) => unverified.push(path),
  });
  if (absentRoot && projects.length) unknown.push('drafts');
  if (unknown.length && previous) {
    for (const file of previous.files) if (unavailable(file.path, unknown)) files.push(file);
    const retained = new Map(projects.map((p) => [p.id, p]));
    for (const project of previous.projects) {
      if (project.location.endsWith('/pulse.yaml') && unavailable(project.location, unknown))
        retained.set(project.id, project);
    }
    projects = Array.from(retained.values());
  }
  unknown.push(...unverified);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return signal.aborted ? null : { projects, files, unknown: unknown.sort() };
}
