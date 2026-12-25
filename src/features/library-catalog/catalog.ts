/** Paths are relative to the active library, e.g. drafts/abc/segments/123.mp4. */
export type CatalogAsset = { id: string; path: string | null; optional?: boolean };
export type CatalogBeat = {
  id: string;
  title: string;
  durationMs: number;
  assets: readonly CatalogAsset[];
};
export type CatalogProject = {
  id: string;
  title: string;
  revision: string;
  location: string;
  beats: readonly CatalogBeat[];
  /** Narration and other references that belong to a whole project. */
  assets?: readonly CatalogAsset[];
};
export type CatalogSource = (
  files?: readonly CatalogFile[],
  signal?: AbortSignal,
  scan?: { previous: Catalog | null; unavailable: (path: string) => void },
) => Promise<readonly CatalogProject[]>;

export type CatalogFile = {
  path: string;
  type: string;
  size: number | null;
  modified: number | null;
};
export type Catalog = {
  projects: readonly CatalogProject[];
  files: CatalogFile[];
  /** Failed paths (files or whole folders). Retained entries here are last known values. */
  unknown: string[];
};

export function unavailable(path: string, unknown: readonly string[]) {
  return unknown.some((prefix) => path === prefix || path.startsWith(prefix + '/'));
}

/** Match exact paths only. Two beats can share bytes and a beat can reference several files. */
export function browse(catalog: Catalog) {
  const owners = new Map<string, string[]>();
  const documents = new Map<string, string>();
  const paths = new Set(catalog.files.map((file) => file.path));
  function link(assets: readonly CatalogAsset[], owner: string) {
    for (const path of new Set(assets.map((asset) => asset.path))) {
      if (!path) continue;
      const uses = owners.get(path) ?? [];
      uses.push(owner);
      owners.set(path, uses);
    }
  }
  const beats = catalog.projects.flatMap((project) => {
    if (project.location.endsWith('/pulse.yaml')) documents.set(project.id, project.title);
    link(project.assets ?? [], project.title);
    return project.beats.map((beat) => {
      link(beat.assets, `${project.title} · ${beat.title}`);
      const required = beat.assets.filter((asset) => !asset.optional);
      const unknown =
        unavailable(project.location, catalog.unknown) ||
        required.some(({ path }) => path && unavailable(path, catalog.unknown));
      const missing = required.some(({ path }) => !path || !paths.has(path));
      return {
        key: JSON.stringify([project.id, beat.id]),
        projectId: project.id,
        projectTitle: project.title,
        document: project.location.endsWith('/pulse.yaml'),
        beat,
        availability: unknown ? 'unknown' : missing ? 'missing' : 'local',
      };
    });
  });
  // Show recordings before the document bookkeeping, but keep every file searchable.
  // Folder membership identifies working files even if they belong to an older revision.
  const files = catalog.files
    .map((file) => {
      const metadata = /^drafts\/([^/]+)\/(pulse\.yaml(?:\.previous)?|history\/[a-f0-9]{64})$/.exec(
        file.path,
      );
      const title = metadata && documents.get(metadata[1]);
      return {
        ...file,
        owners: owners.get(file.path) ?? (title ? [title] : []),
        documentFile: !!title,
        unknown: unavailable(file.path, catalog.unknown),
      };
    })
    .sort((a, b) => Number(a.documentFile) - Number(b.documentFile));
  return { beats, files };
}
