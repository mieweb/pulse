import { clipWordsOf } from '@/db/clip-transcripts';
import { applyProjectCut, createProjectCut, readProjectCutSource } from '@/db/project-cut';
import { getSetting } from '@/db/settings';
import { clipRender } from '@/utils/segment-window';

import { isAiEditingEnabled } from './enabled';
import { planProjectEdit, type ProjectCutOptions } from './project-plan';

export type ProjectCutDestination = 'current' | 'copy';
export type { ProjectCutOptions } from './project-plan';

type Source = ReturnType<typeof readProjectCutSource>;

/** Select one saved transcript per playable file, even when its model is no longer installed. */
function savedClipWords(source: Source, preferredModel: string | null) {
  const files = new Map(source.segments.map((s) => [s.id, clipRender(s).file]));
  const chosen = new Map<string, Source['transcripts'][number]>();
  for (const row of source.transcripts) {
    if (row.status !== 'done' || row.file !== files.get(row.segmentId)) continue;
    const previous = chosen.get(row.segmentId);
    if (
      !previous ||
      row.model === preferredModel ||
      (previous.model !== preferredModel && row.createdAt > previous.createdAt)
    ) {
      chosen.set(row.segmentId, row);
    }
  }
  return clipWordsOf([...chosen.values()]);
}

let active = false;

export async function runProjectCut(
  draftId: string,
  onProgress: (message: string) => void,
  signal: AbortSignal,
  options: ProjectCutOptions,
  destination: ProjectCutDestination,
) {
  if (!isAiEditingEnabled()) throw new Error('AI editing is available in developer builds.');
  if (active) throw new Error('A project cut is already running.');
  active = true;
  try {
    if (signal.aborted) throw new Error('AI edit cancelled.');
    onProgress(
      options.mode === 'narration'
        ? 'Reading narration placements…'
        : 'Reading saved word timings…',
    );
    const model = options.mode === 'cue' ? await getSetting('transcription.model') : null;
    if (signal.aborted) throw new Error('AI edit cancelled.');
    const source = readProjectCutSource(draftId);
    const plan = planProjectEdit(
      {
        segments: source.segments,
        takes: source.takes,
        transcripts: options.mode === 'cue' ? savedClipWords(source, model) : new Map(),
        sourceMuted: source.draft.sourceAudioMuted,
        voiceoverMuted: source.draft.voiceoverMuted,
        voiceoverLayout: source.draft.voiceoverLayout,
      },
      options,
    );
    const savingCopy = destination === 'copy';
    onProgress(savingCopy ? 'Saving your edited copy…' : 'Applying cuts to your timeline…');
    const request = {
      sourceDraftId: draftId,
      expectedSourceSignature: source.signature,
      windows: plan.windows,
      mode: options.mode,
      signal,
    };
    const result = savingCopy
      ? await createProjectCut({
          ...request,
          name: `${source.draft.name || 'Untitled'} · ${options.mode === 'cue' ? 'Spoken cue' : 'Narration only'}`,
        })
      : await applyProjectCut(request);
    return { ...result, matchCount: plan.matchCount };
  } finally {
    active = false;
  }
}
