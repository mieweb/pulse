import type { SharingState } from './sharing';

export type SharedProject = SharingState['projects'][number];

/** A private copy can later be shared again under a new membership. */
export function projectForDraft(projects: SharingState['projects'], draftId: string) {
  return (
    projects.find((project) => project.draftId === draftId && !project.left) ??
    projects.find((project) => project.draftId === draftId && project.recovered) ??
    projects.find((project) => project.draftId === draftId)
  );
}

/** A recovered revision must be protected even though its room is no longer live. */
export const isLinked = (project: SharedProject) => !project.left || !!project.recovered;

export function sharingIssue(project: SharedProject) {
  if (project.recovered) return 'Recovery required';
  if (project.left) return null;
  if (project.error) return 'Sync error';
  if (project.conflicts) return 'Choose a trim';
  if (project.waiting) return 'Waiting for media';
  return null;
}

export function sharingLabel(project: SharedProject) {
  if (project.recovered) return 'Recovery required';
  if (project.left) return 'Private · Sharing ended';
  const issue = sharingIssue(project);
  const byline = project.role === 'owner' ? 'You own this' : `Owned by ${project.owner}`;
  return `${issue ?? project.activity ?? 'Shared'} · ${byline}`;
}

/** De-duplicate only the beat list. The disk view still accounts for every local file. */
export function catalogVisibility(
  projects: SharingState['projects'],
  catalog: readonly { id: string }[],
) {
  const indexed = new Set(catalog.map((project) => project.id));
  const sharedIds = new Set<string>();
  const hiddenBeatProjects = new Set<string>();
  for (const project of projects) {
    const { id, draftId } = project;
    if (isLinked(project)) {
      sharedIds.add(id);
      if (draftId && draftId !== id) {
        if (indexed.has(id)) hiddenBeatProjects.add(draftId);
        else sharedIds.add(draftId);
      }
    } else if (draftId && draftId !== id && indexed.has(draftId)) {
      hiddenBeatProjects.add(id);
    }
  }
  return { sharedIds, hiddenBeatProjects };
}
