import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { Platform } from 'react-native';

import { useScreenFocused } from '@/core/navigation/focus';
import {
  clearClipTranscriptFailures,
  clipWordsOf,
  draftClipTranscriptsQuery,
  type ClipWords,
} from '@/db/clip-transcripts';
import type { Segment } from '@/db/schema';
import { selectedModelQuery } from '@/db/settings';
import { adoptMergedCaptionEdit } from '@/db/transcripts';
import {
  voiceoverSettingsQuery,
  voiceoverTakesQuery,
  clearVoiceoverTranscriptFailures,
} from '@/db/voiceovers';
import { userMessage } from '@/utils/user-message';

import { needsVoiceoverTranscript } from './voiceover-words';
import { requestClipTranscripts, requestVoiceoverTranscripts } from './clip-queue';
import { composeCaptions, type CaptionLine, type ClipLayout } from './compose';
import { useModelReady } from './model';
import { downloadModel } from './model-manager';
import { resolveSelectedModel, type WhisperModel } from './models';
import { generateProjectDescription } from './project-description';
import { useTranscriptionStatus } from './transcription-status';

export type CaptionsState =
  | { status: 'no-model' } // no on-device model selected
  | { status: 'needs-download' } // selected, its weights not on the phone yet
  | { status: 'downloading'; progress: number }
  | { status: 'transcribing' } // clips still being transcribed
  | { status: 'ready' }; // every clip that speaks has its words (some may have failed)

export type DraftCaptions = {
  /** Project description; undefined until the current draft's metadata arrives. */
  description: string | null | undefined;
  descriptionGenerated: boolean;
  model: WhisperModel | null;
  modelReady: boolean;
  /** Speech-model download progress, including when all audible captions are already ready. */
  downloadProgress: number | null;
  state: CaptionsState;
  /** The draft's captions, on its timeline (centiseconds), as far as they're known. */
  lines: CaptionLine[];
  /** Clip transcripts by clip, for edits (compose.ts `clipWords`). */
  clipRows: ReadonlyMap<string, ClipWords>;
  /** Clips the model couldn't transcribe. */
  failed: string[];
  /** The last download's error, until the next try. */
  downloadError: string | null;
  /** Download the selected model (the person asked for captions). */
  download: () => void;
  /** Transcribe the failed clips again. */
  retry: () => void;
};

/**
 * A draft's captions, composed from its clips' words through their edits (compose.ts) whenever
 * the clips change — nothing stored, so they're never stale, and an edit never re-runs the
 * model. `segments` are the draft's clips in order, as they play now (the editor passes its
 * pending edits). Any clip still missing words is queued while the selected model is on the
 * phone. Shared by the editor (where captions are made and edited) and the export screen.
 */
export function useDraftCaptions(
  draftId: string,
  segments: readonly Segment[],
  /** Where the clips sit (the editor's preview positions); summed lengths without it. */
  layout?: ClipLayout,
  /** An export with captions turned off does not supply the project's speech inputs. */
  describeProject = true,
): DraftCaptions {
  const { data: modelRows } = useLiveQuery(selectedModelQuery, []);
  const model = resolveSelectedModel(modelRows[0]?.value ?? null, Platform.OS);
  const { data: rows } = useLiveQuery(draftClipTranscriptsQuery(draftId, model?.id ?? ''), [
    draftId,
    model?.id,
  ]);
  const { data: takes } = useLiveQuery(voiceoverTakesQuery(draftId), [draftId]);
  const { data: settings } = useLiveQuery(voiceoverSettingsQuery(draftId), [draftId]);
  const currentDraft = settings[0]?.id === draftId ? settings[0] : undefined;
  const voiceoverLayout = settings[0]?.voiceoverLayout;
  const sourceMuted = settings[0]?.sourceAudioMuted ?? false;
  const voiceoverMuted = settings[0]?.voiceoverMuted ?? false;
  const status = useTranscriptionStatus();
  // A failed download's message, with the model it was for: shown only while that model is the
  // selection (switching cancels a download, and its rejection is no one's error then).
  const [failedDownload, setFailedDownload] = useState<{ id: string; message: string } | null>(
    null,
  );
  const downloadError =
    failedDownload && failedDownload.id === model?.id ? failedDownload.message : null;

  // A hand-edit from the old merged-video subtitle editor moves onto the clips, once.
  useEffect(() => {
    void adoptMergedCaptionEdit(draftId).catch((e) =>
      console.warn('[captions] could not carry over the edited captions', e),
    );
  }, [draftId]);

  const clipRows = useMemo(() => clipWordsOf(rows), [rows]);
  const composed = useMemo(
    () =>
      composeCaptions(segments, clipRows, layout, {
        takes,
        voiceoverLayout,
        sourceMuted,
        voiceoverMuted,
        modelId: model?.id ?? null,
      }),
    [segments, clipRows, layout, takes, voiceoverLayout, sourceMuted, voiceoverMuted, model],
  );
  const ready = useModelReady(model);
  const focused = useScreenFocused();
  const canDescribe =
    (currentDraft?.description === null || currentDraft?.descriptionGenerated === true) &&
    currentDraft?.uploadStatus !== 'uploading';
  // Saved inputs wake the description up even when a mute or deletion removes the final
  // line. Animated preview layout updates only affect what captions are drawn on screen.
  useEffect(() => {
    if (!focused || !describeProject || !canDescribe) return;
    try {
      generateProjectDescription(draftId);
    } catch (error) {
      console.warn('[description] could not save a description from speech', error);
    }
  }, [
    focused,
    describeProject,
    canDescribe,
    sourceMuted,
    voiceoverMuted,
    voiceoverLayout,
    segments,
    model,
    rows,
    takes,
    draftId,
  ]);

  // The clips still missing words, asked for whenever that set changes (or the model arrives).
  const missingKey = composed.missing.join('|');
  // `segments` is read for the request (the latest); `missingKey` is what decides to ask again.
  const request = useEffectEvent((key: string, m: WhisperModel) => {
    const ids = new Set(key.split('|'));
    requestClipTranscripts(
      segments.filter((s) => ids.has(s.id)),
      m,
    );
  });
  useEffect(() => {
    if (!model || !ready || !missingKey) return;
    request(missingKey, model);
  }, [model, ready, missingKey]);

  // A muted take can still be corrected in the narration transcript. Request words
  // independently of caption visibility, except when the draft's captions are off
  // (the export screen supplies no segments).
  const takeKey = useMemo(
    () =>
      segments.length && model
        ? takes
            .filter((take) => needsVoiceoverTranscript(take, model.id))
            .map((take) => take.id)
            .join('|')
        : '',
    [segments.length, model, takes],
  );
  const requestTakes = useEffectEvent((key: string, m: WhisperModel) => {
    const ids = new Set(key.split('|'));
    requestVoiceoverTranscripts(
      takes.filter((t) => ids.has(t.id)),
      m,
    );
  });
  useEffect(() => {
    if (model && ready && takeKey) requestTakes(takeKey, model);
  }, [model, ready, takeKey]);

  const downloadProgress =
    status.kind === 'downloading'
      ? status.totalBytes
        ? Math.min(1, status.bytesWritten / status.totalBytes)
        : 0
      : null;
  const state: CaptionsState = !model
    ? { status: 'no-model' }
    : composed.missing.length === 0
      ? { status: 'ready' }
      : downloadProgress !== null
        ? { status: 'downloading', progress: downloadProgress }
        : !ready
          ? { status: 'needs-download' }
          : { status: 'transcribing' };

  const download = () => {
    if (!model || downloadProgress !== null) return;
    setFailedDownload(null);
    downloadModel(model).catch((e) =>
      setFailedDownload({
        id: model.id,
        message: userMessage(e, 'Check your connection and try again.', 'download model'),
      }),
    );
  };

  const retry = () => {
    if (!model) return;
    void Promise.all([
      clearClipTranscriptFailures(composed.failed, model.id),
      clearVoiceoverTranscriptFailures(
        takes
          .filter((t) => t.transcriptModel === model.id && t.transcriptStatus === 'error')
          .map((t) => t.id),
        model.id,
      ),
    ]).catch((e: unknown) => console.warn('[captions] could not retry', e));
  };

  return {
    description: currentDraft?.description,
    descriptionGenerated: currentDraft?.descriptionGenerated ?? false,
    model,
    modelReady: ready,
    downloadProgress,
    state,
    lines: composed.lines,
    clipRows,
    failed: composed.failed,
    downloadError,
    download,
    retry,
  };
}
