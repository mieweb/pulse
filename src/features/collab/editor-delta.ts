import { equalityDeep } from 'lib0/function';

import {
  beatMetadata,
  projectMetadata,
  type BeatMetadata,
  type ProjectMetadata,
} from './editor-metadata';

// Each Y.Array entry contains only the fields changed by one editor. Yjs supplies
// the same order on every replica, including after a local Undo removes an entry.
function changed<T extends object>(before: T | undefined, after: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => !equalityDeep(before?.[key as keyof T], value)),
  ) as Partial<T>;
}

type Take = ProjectMetadata['voiceovers'][number];
type TakeEdit = { id: string; replaces?: string } & (
  { value: Take | null } | { patch: Partial<Take> }
);
type ProjectDelta = {
  fields: Partial<Omit<ProjectMetadata, 'voiceovers'>>;
  takes: TakeEdit[];
};

export function projectDelta(before: string | undefined, after: string): ProjectDelta {
  const old = projectMetadata(before);
  const { voiceovers, ...fields } = projectMetadata(after)!;
  const prior = new Map(old?.voiceovers.map((t) => [t.id, t]));
  const current = new Map(voiceovers.map((t) => [t.id, t]));
  const bySequence = new Map(voiceovers.map((t) => [t.sequence, t.id]));
  const takes: TakeEdit[] = [];
  for (const [id, value] of current) {
    const previous = prior.get(id);
    if (equalityDeep(value, previous)) continue;
    const replaces =
      value.replacedSequence === null ? undefined : bySequence.get(value.replacedSequence);
    if (!previous || previous.assetId !== value.assetId) {
      takes.push({ id, value, ...(replaces && { replaces }) });
      continue;
    }
    const patch = changed(previous, value);
    // The editor omits optional fields when a mute or recording link is cleared.
    if (previous.muted !== value.muted) patch.muted = value.muted;
    if (previous.recordingId !== value.recordingId) patch.recordingId = value.recordingId;
    // The two ends form one valid cut. Taking one endpoint from each phone
    // can otherwise produce an impossible negative duration.
    if ('trimStartMs' in patch || 'trimEndMs' in patch || 'durationMs' in patch) {
      patch.trimStartMs = value.trimStartMs;
      patch.trimEndMs = value.trimEndMs;
      patch.durationMs = value.durationMs;
    }
    takes.push({ id, patch, ...(replaces && { replaces }) });
  }
  for (const id of prior.keys()) if (!current.has(id)) takes.push({ id, value: null });
  // Removing an optional project field must also clear it on peers.
  if (old?.titleCard && !fields.titleCard) fields.titleCard = undefined;
  return { fields: changed(old, fields), takes };
}

export function projectSettings(seed: string | undefined, changes: ProjectDelta[]) {
  if (!changes.length) return seed;
  const { voiceovers = [], ...initial } = projectMetadata(seed) ?? {};
  const takes = new Map(voiceovers.map((t) => [t.id, t]));
  const replaces = new Map<string, string>();
  const bySequence = new Map(voiceovers.map((t) => [t.sequence, t.id]));
  for (const take of voiceovers) {
    if (take.replacedSequence === null) continue;
    const target = bySequence.get(take.replacedSequence);
    if (target) replaces.set(take.id, target);
  }
  let fields = initial;
  for (const delta of changes) {
    fields = { ...fields, ...delta.fields };
    for (const t of delta.takes) {
      if ('patch' in t) {
        const prior = takes.get(t.id);
        if (!prior) continue;
        takes.set(t.id, { ...prior, ...t.patch });
        if (!('replacedSequence' in t.patch)) continue;
      } else if (t.value) takes.set(t.id, t.value);
      else takes.delete(t.id);
      if (t.replaces) replaces.set(t.id, t.replaces);
      else replaces.delete(t.id);
    }
  }
  // Two offline recordings can take the same sequence number. Reassign only
  // collisions and keep correction receipts attached to their original take.
  const sorted = [...takes.values()].sort(
    (a, b) => a.sequence - b.sequence || (a.id < b.id ? -1 : 1),
  );
  let last = -1;
  const sequences = new Map(sorted.map((t) => [t.id, (last = Math.max(last + 1, t.sequence))]));
  const result = sorted.map((take) => {
    const prior = replaces.get(take.id);
    return {
      ...take,
      sequence: sequences.get(take.id),
      ...(prior && { replacedSequence: sequences.get(prior) ?? null }),
      ...(prior && !takes.has(prior) && { replacedTrimEndMs: null }),
    };
  });
  const raw = JSON.stringify({ ...fields, voiceovers: result });
  projectMetadata(raw);
  return raw;
}

type Transform = NonNullable<BeatMetadata['edit']>;
const defaults: Transform = { speed: 1, muted: false, flipped: false, rotation: 0, crop: null };
type BeatDelta = {
  fields: Partial<Omit<BeatMetadata, 'edit'>>;
  edit?: Partial<Transform>;
  reset?: boolean;
};

export function beatDelta(old: BeatMetadata | undefined, after: BeatMetadata): BeatDelta {
  const { edit, ...fields } = after;
  const next = edit ?? defaults;
  const settings = changed(old?.edit ?? defaults, next);
  // The crop is measured in the rotated, flipped frame. A concurrent edit
  // must replace that entire frame, including unchanged or cleared values.
  if ('crop' in settings || 'rotation' in settings || 'flipped' in settings) {
    settings.crop = next.crop;
    settings.rotation = next.rotation;
    settings.flipped = next.flipped;
  }
  // Omitted flags normally mean unchanged. Moving the hook explicitly clears its old beat.
  const changes = changed(old, fields);
  if (old?.isHook && !after.isHook) changes.isHook = false;
  return {
    fields: changes,
    ...(!old || !equalityDeep(old.edit, edit)
      ? { edit: settings, ...(edit === null && { reset: true }) }
      : {}),
  };
}

export function beatSettings(seed: string | undefined, changes: BeatDelta[]) {
  if (!changes.length) return seed;
  let settings: Partial<BeatMetadata> = beatMetadata(seed) ?? {};
  for (const delta of changes) {
    settings = { ...settings, ...delta.fields };
    if (delta.edit) {
      const edit = { ...(settings.edit ?? defaults), ...delta.edit };
      settings.edit = delta.reset && equalityDeep(edit, defaults) ? null : edit;
    }
  }
  const raw = JSON.stringify(settings);
  beatMetadata(raw);
  return raw;
}
