import { PulsePreview, type MergeOptions } from '@mieweb/pulse-editor';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { toVoiceoverMix } from '@/core/media/voiceover';
import { readPictureLayout } from '@/core/media/voiceover-layout';
import { placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import { segmentsForDraft } from '@/db/drafts';
import type { Segment } from '@/db/schema';
import { getVoiceover } from '@/db/voiceovers';
import { usePreviewTransport } from '@/features/editor/use-preview-transport';
import { mergeOptions, toMergeClip } from '@/features/export/editor-merge';
import { getRecorderFormat } from '@/features/recorder/recorder-format';
import { effMs } from '@/utils/segment-window';

import { previewAudio, previewWindow } from './beat-preview-window';

type Props = {
  segment: Segment;
  /** Both bounds are milliseconds relative to the edited beat. */
  startMs?: number;
  endMs?: number;
  autoPlay?: boolean;
  height?: number;
};

async function previewOptions(segment: Segment, startMs = 0, endMs = effMs(segment)) {
  const [format, mix] = await Promise.all([getRecorderFormat(), getVoiceover(segment.draftId)]);
  const options = mergeOptions(format);
  if (!mix.takes.length) return { ...options, sourceMuted: mix.sourceMuted };
  const picture = await segmentsForDraft(segment.draftId);
  const index = picture.findIndex((row) => row.id === segment.id);
  if (index < 0) throw new Error('The selected beat is no longer available.');
  const layout = readPictureLayout(picture, mix.voiceoverLayout);
  const offset =
    layout?.starts[index] ?? picture.slice(0, index).reduce((ms, row) => ms + effMs(row), 0);
  const takes = placeVoiceoverTakes(mix.takes, picture, layout);
  const audio = toVoiceoverMix({ ...mix, takes });
  return {
    ...options,
    ...audio,
    voiceover: previewAudio(audio.voiceover ?? [], offset + startMs, offset + endMs),
  };
}

/** A new selection owns its own transport, so the previous range cannot keep playing. */
export function BeatPreview(props: Props) {
  return (
    <Selection key={JSON.stringify([props.segment.id, props.startMs, props.endMs])} {...props} />
  );
}

function Selection({ segment, startMs, endMs, autoPlay, height = 200 }: Props) {
  const clips = useMemo(() => {
    const clip = previewWindow(toMergeClip(segment), startMs, endMs);
    return clip ? [clip] : [];
  }, [segment, startMs, endMs]);
  const { ctl, playing, status } = usePreviewTransport();
  const [options, setOptions] = useState<MergeOptions>();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    let live = true;
    void previewOptions(segment, startMs, endMs).then(
      (result) => live && setOptions(result),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [segment, startMs, endMs]);
  useEffect(() => () => ctl.detach(), [ctl]);
  useEffect(() => {
    if (!status?.ready || started.current) return;
    started.current = true;
    if (autoPlay) ctl.play();
  }, [ctl, status, autoPlay]);
  if (!clips.length || failed || status?.error) {
    return <ThemedText accessibilityRole="alert">Couldn’t preview this selection.</ThemedText>;
  }
  return (
    <View style={styles.container}>
      <View style={[styles.picture, { height }]}>
        {options && (
          <PulsePreview
            style={StyleSheet.absoluteFill}
            clips={clips}
            options={options}
            onReady={ctl.onReady}
            onTime={ctl.onTime}
            onStatus={(next) => {
              ctl.setTotal(next.durationMs);
              ctl.onStatus(next);
            }}
          />
        )}
      </View>
      <PrimaryButton
        variant="card"
        label={playing ? 'Pause preview' : 'Play preview'}
        icon={playing ? 'pause.fill' : 'play.fill'}
        onPress={ctl.toggle}
        disabled={!status?.ready}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: Spacing.two },
  picture: { backgroundColor: 'black', overflow: 'hidden', borderRadius: Radius.row },
});
