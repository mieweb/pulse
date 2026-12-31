import { useEventListener } from 'expo';
import {
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
} from 'expo-image-picker';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  I18nManager,
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { REELS_TARGET } from '@/core/media/merge-signature';
import type { TitleCardChoice } from '@/db/title-card';
import { renderSavedCut } from '@/features/export/send-merge';
import { titleCardFrame, titleCardImage } from '@/features/export/title-card';
import { useToast } from '@/features/toast/toast-provider';
import { LessonPlayer } from '@/features/tutor/lessons';
import { useParkedPlayback } from '@/hooks/use-parked-playback';
import { useTheme } from '@/hooks/use-theme';
import { deleteQuietly, toFileUri } from '@/utils/file-store';

import type { TitleCardEntry } from './contract';
import { saveTitleCard } from './persistent-editor-history';
import { clamp, formatTime } from './timeline-geometry';

type Cut = { path: string; durationMs: number };

function FrameControls({
  time,
  duration,
  seek,
}: {
  time: number;
  duration: number;
  seek: (ms: number) => void;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const last = duration - 1;
  const step = (delta: number) => {
    const next =
      Math.abs(delta) === 1000
        ? time + delta
        : (Math.round(time / frame) + Math.sign(delta)) * frame;
    seek(clamp(Math.round(next), 0, last));
  };
  const move = (event: GestureResponderEvent) => {
    if (!width) return;
    const x = clamp(event.nativeEvent.locationX / width, 0, 1);
    seek(Math.round((I18nManager.isRTL ? 1 - x : x) * last));
  };
  const frame = 1000 / REELS_TARGET.targetFps;
  const label = formatTime(time) + Math.floor((time % 100) / 10);
  return (
    <View>
      <View style={styles.row}>
        {[-1000, -frame, 0, frame, 1000].map((delta) => {
          if (!delta)
            return (
              <ThemedText
                key="time"
                type="headline"
                numberOfLines={1}
                adjustsFontSizeToFit
                style={styles.time}>
                {label}
              </ThemedText>
            );
          const second = Math.abs(delta) === 1000;
          const disabled = delta < 0 ? time <= 0 : time >= last;
          return (
            <Pressable
              key={delta}
              accessibilityRole="button"
              accessibilityLabel={
                second
                  ? delta < 0
                    ? 'Back one second'
                    : 'Forward one second'
                  : delta < 0
                    ? 'Previous frame'
                    : 'Next frame'
              }
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() => step(delta)}
              style={({ pressed }) => [
                styles.step,
                { backgroundColor: theme.card, opacity: disabled ? 0.35 : pressed ? 0.6 : 1 },
              ]}>
              <ThemedText type="subheadlineEmphasized">
                {delta < 0 ? '−' : '+'}
                {second ? '1s' : '1f'}
              </ThemedText>
            </Pressable>
          );
        })}
      </View>
      <View
        accessible
        accessibilityLabel="Title card position"
        accessibilityRole="adjustable"
        accessibilityValue={{
          min: 0,
          max: last,
          now: time,
          text: `${label} of ${formatTime(duration)}`,
        }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) =>
          step(nativeEvent.actionName === 'increment' ? 1000 : -1000)
        }
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
        style={styles.scrubber}
        onStartShouldSetResponder={() => true}
        onResponderGrant={move}
        onResponderMove={move}>
        <View pointerEvents="none" style={[styles.track, { backgroundColor: theme.border }]}>
          <View
            style={[
              styles.track,
              { backgroundColor: theme.accent, width: `${(100 * time) / Math.max(1, last)}%` },
            ]}>
            <View style={[styles.thumb, { backgroundColor: theme.accent }]} />
          </View>
        </View>
      </View>
    </View>
  );
}

/** Always preview the pixels that will be published, including crops and burned overlays. */
export function TitleCardPicker({
  draftId,
  entry: { playheadMs, current, layout, cutKey },
  onClose,
}: {
  draftId: string;
  entry: TitleCardEntry;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const { showToast } = useToast();
  const [cut, setCut] = useState<Cut | null>(null);
  const [progress, setProgress] = useState(0);
  const [time, setTime] = useState<number | null>(null);
  const [picture, setPicture] = useState(current?.kind === 'image' ? current.jpegBase64 : null);
  const [frame, setFrame] = useState<{ time: number; jpeg: string } | null>(null);
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [operation, setOperation] = useState<'import' | 'save' | null>(null);
  const busy = operation !== null;
  const [showLesson, setShowLesson] = useState(false);
  const saving = useRef(false);
  const cancel = () => {
    if (showLesson) setShowLesson(false);
    else if (!saving.current) onClose();
  };
  const preview = picture ?? (frame?.time === time ? frame?.jpeg : null);
  const duration = cut?.durationMs ?? 0;
  const player = useVideoPlayer(cut ? toFileUri(cut.path) : null, (video) => {
    video.timeUpdateEventInterval = 0.1;
  });
  const { isPlaying: playing, seekTo } = useParkedPlayback(player);
  const seek = (ms: number) => {
    player.pause();
    setError(undefined);
    setTime(clamp(Math.round(ms), 0, duration - 1));
  };
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    if (playing && player.playing) setTime(clamp(Math.round(currentTime * 1000), 0, duration - 1));
  });
  useEventListener(player, 'playToEnd', () => seek(duration - 1));
  useLayoutEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') player.pause();
    });
    return () => {
      subscription.remove();
      player.pause();
    };
  }, [player]);
  const togglePlayback = () => {
    if (playing) return seek(player.currentTime * 1000);
    if (time === null) return;
    setError(undefined);
    seekTo(time >= duration - 1 ? 0 : time / 1000);
    player.play();
  };
  const initial = current?.kind === 'frame' ? current.timeMs : playheadMs;

  useEffect(() => {
    const abort = new AbortController();
    void renderSavedCut(draftId, abort.signal, setProgress)
      .then((video) => {
        if (abort.signal.aborted) return;
        setCut(video);
        setTime(
          clamp(Math.round((initial * video.durationMs) / layout.totalMs), 0, video.durationMs - 1),
        );
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Couldn’t prepare the video. Retry or choose a photo.');
      });
    return () => abort.abort();
  }, [draftId, initial, layout.totalMs, retry]);

  useEffect(() => {
    if (!cut || time === null || picture || playing) return;
    let active = true;
    // Debounce rapid seeks. A slow decode must never replace a more recent choice.
    const timer = setTimeout(() => {
      void titleCardFrame(cut.path, time)
        .then((jpeg) => {
          if (active) setFrame({ time, jpeg });
        })
        .catch(() => {
          if (active) setError('Couldn’t show this frame. Try a nearby frame or choose a photo.');
        });
    }, 80);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cut, time, picture, playing]);

  const choosePhoto = async () => {
    if (playing) seek(player.currentTime * 1000);
    setOperation('import');
    try {
      const result = await launchImageLibraryAsync({
        mediaTypes: ['images'],
        preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Compatible,
        shouldDownloadFromNetwork: Platform.OS === 'ios',
      });
      if (result.canceled) return;
      const { uri } = result.assets[0];
      try {
        setPicture(await titleCardImage(uri));
        setError(undefined);
      } finally {
        deleteQuietly(uri);
      }
    } catch {
      setError('Couldn’t open this photo. Choose another image.');
    } finally {
      setOperation(null);
    }
  };
  const save = async (choice: TitleCardChoice | null) => {
    if (busy || saving.current) return;
    saving.current = true;
    setOperation('save');
    try {
      await saveTitleCard(draftId, choice, layout, duration, cutKey);
      onClose();
      showToast({ kind: 'success', title: choice ? 'Title card saved' : 'Title card cleared' });
    } catch {
      setError('Couldn’t save the title card. Reopen the editor and try again.');
    } finally {
      saving.current = false;
      setOperation(null);
    }
  };
  const usePicture = () => {
    if (picture) void save({ kind: 'image', jpegBase64: picture });
    else if (time !== null && preview) void save({ kind: 'frame', timeMs: time });
  };
  const message =
    error ??
    (current?.kind === 'cut'
      ? 'Your saved frame was cut. Choose a new picture or clear the card.'
      : 'This picture stays in the MP4. Anyone with the preview link can see it.');
  return (
    <Modal onRequestClose={cancel} animationType="slide">
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={cancel}
        style={[
          styles.screen,
          {
            backgroundColor: showLesson ? theme.background : theme.groupedBackground,
            paddingTop: insets.top + 8,
            paddingBottom: Math.max(12, insets.bottom),
          },
        ]}>
        {showLesson ? (
          <View style={[styles.controls, styles.lesson]}>
            <LessonPlayer lesson="titleCard" onClose={cancel} closeLabel="Back to title card" />
          </View>
        ) : (
          <>
            <ThemedText type="title2" accessibilityRole="header" style={styles.heading}>
              Title card
            </ThemedText>
            <View style={styles.preview}>
              {playing ? (
                <VideoView
                  player={player}
                  nativeControls={false}
                  surfaceType="textureView"
                  contentFit="contain"
                  style={StyleSheet.absoluteFill}
                />
              ) : preview ? (
                <Image
                  resizeMode="contain"
                  accessibilityLabel="Title card preview"
                  accessible
                  source={{ uri: `data:image/jpeg;base64,${preview}` }}
                  style={StyleSheet.absoluteFill}
                />
              ) : (
                !error && (
                  <>
                    <ActivityIndicator color={theme.accent} />
                    <ThemedText type="subheadline">
                      {cut ? 'Finding frame…' : `Preparing video… ${Math.round(progress * 100)}%`}
                    </ThemedText>
                  </>
                )
              )}
            </View>
            <View style={styles.controls}>
              <ThemedText
                type="footnote"
                accessibilityLiveRegion="polite"
                style={styles.note}
                themeColor={error || current?.kind === 'cut' ? 'text' : 'textSecondary'}>
                {message}
              </ThemedText>
              <Pressable
                testID="titleCard.lesson"
                accessibilityRole="button"
                disabled={busy}
                accessibilityState={{ disabled: busy }}
                onPress={() => {
                  if (playing) seek(player.currentTime * 1000);
                  setShowLesson(true);
                }}
                style={({ pressed }) => [styles.step, { opacity: busy || pressed ? 0.5 : 1 }]}>
                <ThemedText type="subheadlineEmphasized" themeColor="accent">
                  Watch lesson
                </ThemedText>
              </Pressable>
              {!picture && cut && time !== null && (
                <FrameControls time={time} duration={duration} seek={seek} />
              )}
              <View style={styles.row}>
                <PrimaryButton
                  label="Choose photo"
                  variant="card"
                  disabled={busy}
                  onPress={choosePhoto}
                  style={styles.flex}
                  testID="titleCard.photo"
                />
                {!picture && cut ? (
                  <PrimaryButton
                    label={playing ? 'Pause' : 'Play'}
                    icon={playing ? 'pause.fill' : 'play.fill'}
                    variant="card"
                    disabled={busy}
                    onPress={togglePlayback}
                    style={styles.flex}
                    testID="titleCard.play"
                  />
                ) : picture && cut ? (
                  <PrimaryButton
                    label="Video frame"
                    variant="card"
                    disabled={busy}
                    onPress={() => {
                      setPicture(null);
                      setError(undefined);
                    }}
                    style={styles.flex}
                  />
                ) : !cut && error ? (
                  <PrimaryButton
                    label="Retry"
                    variant="card"
                    disabled={busy}
                    onPress={() => {
                      setError(undefined);
                      setRetry(retry + 1);
                    }}
                    style={styles.flex}
                  />
                ) : null}
              </View>
              <PrimaryButton
                label={picture ? 'Use this photo as title card' : 'Use this frame as title card'}
                disabled={playing || !preview || busy}
                busy={busy}
                onPress={usePicture}
                testID="titleCard.use"
              />
              <View style={styles.row}>
                <PrimaryButton
                  label="Cancel"
                  variant="card"
                  disabled={operation === 'save'}
                  onPress={cancel}
                  style={styles.flex}
                />
                {current && (
                  <PrimaryButton
                    label="Clear card"
                    variant="card"
                    disabled={busy}
                    onPress={() => void save(null)}
                    style={styles.flex}
                  />
                )}
              </View>
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16, gap: 12 },
  lesson: { flex: 1, justifyContent: 'flex-end', gap: 16 },
  heading: { fontWeight: '600', textAlign: 'center' },
  preview: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
  controls: { width: '100%', maxWidth: 500, alignSelf: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  note: { textAlign: 'center', paddingHorizontal: 8 },
  time: { flex: 1, textAlign: 'center', fontVariant: ['tabular-nums'] },
  step: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  scrubber: { height: 44, justifyContent: 'center', paddingHorizontal: 9 },
  track: { height: 5, borderRadius: 3 },
  thumb: { width: 18, height: 18, borderRadius: 9, position: 'absolute', end: -9, top: -6.5 },
});
