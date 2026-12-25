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

// Membership can be saved long before the media and editor rows are ready.
// Keep a placeholder through the handoff to the live query, without creating a draft.
export function incomingProjects(
  projects: SharingState['projects'],
  drafts: readonly { id: string }[],
) {
  const ready = new Set(drafts.map((draft) => draft.id));
  return projects.filter(
    (project) =>
      !project.left && !project.recovered && (!project.draftId || !ready.has(project.draftId)),
  );
}

type Transfer = Pick<SharedProject, 'activity' | 'download'>;

const percent = new Intl.NumberFormat(undefined, { style: 'percent' });

/** Only the active file has a known byte length. Never imply a percentage of the whole project. */
export function downloadProgress({ activity, download }: Transfer) {
  if (!download) return { label: 'Preparing timeline…' };
  const { total, completed, active } = download;
  const count = total.toLocaleString();
  if (!active) {
    const state = activity === 'Offline' ? 'Waiting for a host' : 'Waiting for recordings';
    return { label: `${state} · ${completed.toLocaleString()} of ${count} ready` };
  }
  const file =
    total === 1
      ? 'Downloading file'
      : `Downloading file ${(completed + 1).toLocaleString()} of ${count}`;
  if (!active.total) return { label: file };
  // The file is only complete after verification and publication.
  const value = Math.min(99, Math.floor((100 * active.received) / active.total));
  return { label: `${file} · ${percent.format(value / 100)}`, value };
}

export function ownerLabel(project: SharedProject) {
  return project.role === 'owner' ? 'You own this' : `Owned by ${project.owner}`;
}

export function sharingLabel(project: SharedProject) {
  if (project.recovered) return 'Recovery required';
  if (project.left) return 'Private · Sharing ended';
  const issue = sharingIssue(project);
  const status =
    project.download && !project.error && !project.conflicts
      ? downloadProgress(project).label
      : (issue ?? project.activity ?? 'Shared');
  return `${status} · ${ownerLabel(project)}`;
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
