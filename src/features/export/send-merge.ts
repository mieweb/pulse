import { getBurnCaptions } from '@/db/callouts';
import { isCaptionsOff } from '@/db/captions';
import { segmentsForDraft } from '@/db/drafts';
import { voiceoverSettingsQuery } from '@/db/voiceovers';
import { getRecorderFormat } from '@/features/recorder/recorder-format';
import { getDraftCaptions } from '@/features/transcription/draft-captions';
import { effMs } from '@/utils/segment-window';

import { exportAudio, mergeWithEditor } from './editor-merge';
import { loadCalloutFrameMs } from './callout-frame-rates';
import { makeExportOverlays } from './export-overlays';
import { loadMergedExport, resolveMergedExport } from './merged-export';

/**
 * A Send's merge, the same from Export's Send and the host's `upload(id)`: the draft's saved
 * export when it still matches its clips in this device's audio layout, else a fresh merge (which
 * becomes the saved export). The Send uploads the saved `export.mp4` (`writeSendFiles`), so a
 * merge that couldn't be saved over an earlier cut's file fails the Send instead of queuing
 * those older bytes under this cut's key.
 */
export async function mergeForSend(draftId: string): Promise<{ durationMs: number }> {
  const { durationMs } = await renderSavedCut(draftId, new AbortController().signal);
  return { durationMs };
}

/** The title card picker and Send both need the finished picture, including burned overlays. */
export async function renderSavedCut(
  draftId: string,
  signal: AbortSignal,
  onProgress: (fraction: number) => void = () => {},
) {
  async function snapshot() {
    const clips = (await segmentsForDraft(draftId)).filter((s) => effMs(s) > 0);
    const burn = getBurnCaptions(draftId) && !(await isCaptionsOff(draftId));
    const captions = burn ? await getDraftCaptions(draftId) : null;
    if (burn && !captions?.lines.length)
      throw new Error('Add captions or turn caption burn-in off before sending.');
    const layout = clips.some((clip) => clip.callouts)
      ? (await voiceoverSettingsQuery(draftId))[0]?.voiceoverLayout
      : null;
    const frames = await loadCalloutFrameMs(clips);
    return {
      clips,
      overlays: makeExportOverlays(clips, layout, captions?.lines, captions?.y, frames),
    };
  }
  const { clips: segments, overlays } = await snapshot();
  const recorder = await getRecorderFormat();
  const audio = exportAudio(recorder);
  await resolveMergedExport(
    draftId,
    segments,
    audio,
    (voiceover) => mergeWithEditor(segments, recorder, signal, onProgress, voiceover, overlays),
    overlays.key,
    signal,
  );
  const current = await snapshot();
  const saved = await loadMergedExport(
    draftId,
    current.clips,
    audio,
    undefined,
    current.overlays.key,
  );
  if (!saved) throw new Error(`Draft ${draftId}: the merged video couldn't be saved for sending.`);
  return saved;
}
