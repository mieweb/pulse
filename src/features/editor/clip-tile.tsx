import { memo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  type DerivedValue,
  type SharedValue,
} from 'react-native-reanimated';

import { Icon } from '@/components/icon';
import { clipA11yLabel } from '@/constants/screen-reader';
import type { ParsedEdit } from '@/utils/segment-window';

import { BeatBadge, cueDescription, warningButton, type TutorCue } from './beat-badge';
import { EditCues } from './edit-cues';
import { WARNING_TARGET } from './timeline-geometry';
import { speakerInset, clipAudioLabel, type ClipAudio } from './track-audio';
import { TimelineSpeaker } from './timeline-speaker';

export const TILE_HEIGHT = 88;
/** The film lane's height (the waveform lane starts just under it). */
export const FILM_HEIGHT = 46;
export const WAVE_TOP = FILM_HEIGHT + 2;
export const TILE_GAP = 2;
export const TILE_RADIUS = 6;

/** Where the clips are and how a trim is moving them, on the UI thread (the strip owns it). */
export type TileMotion = {
  /** Each clip's [start, length] in timeline ms, flattened: the layout. */
  slots: SharedValue<number[]>;
  /** The clip being trimmed (-1: none), which grip (1 left, 2 right) and how far it moved (ms). */
  sel: SharedValue<number>;
  side: SharedValue<number>;
  delta: SharedValue<number>;
  /** The strip's scale as it is this frame (dp per timeline ms; a pinch changes it live). */
  zoom: SharedValue<number>;
};

/** The tile's colours, from the app's theme. */
export type TilePalette = { tile: string; film: string; wave: string; line: string; dim: string };

type Props = {
  index: number;
  id: string;
  onMute: (id: string) => void;
  audioDisabled: boolean;
  label: string;
  title: string | null;
  cue?: TutorCue;
  onWarning: () => void;
  durationMs: number;
  selected: boolean;
  startMs: number;
  onTap?: (ms: number) => void;
  edit: ParsedEdit;
  audio: ClipAudio;
  timeMs: SharedValue<number>;
  motion: TileMotion;
  palette: TilePalette;
};

/**
 * One clip on the strip, over the timeline canvas that draws its filmstrip and waveform
 * (timeline-canvas.tsx): its edits as cues, and a speaker in the sound lane. Placed from the
 * strip's layout and scale on the UI thread, so a trim and a pinch move it live; it re-renders
 * only when its edit does.
 */
export const ClipTile = memo(function ClipTile({
  index,
  id,
  onMute,
  audioDisabled,
  label,
  title,
  cue,
  onWarning,
  durationMs,
  selected,
  startMs,
  onTap,
  edit,
  audio,
  timeMs,
  motion,
  palette,
}: Props) {
  const { slots, sel, side, delta, zoom } = motion;
  const frame = useAnimatedStyle(() => {
    const z = zoom.get();
    const g = slots.get();
    const left = (g[index * 2] ?? 0) * z;
    const w = Math.max(2, (g[index * 2 + 1] ?? 0) * z - TILE_GAP);
    const s = side.get();
    const d = delta.get() * z;
    const t = sel.get();
    if (s === 0 || t < 0 || index < t) return { left, width: w };
    if (index === t) {
      return s === 1
        ? { left: left + d, width: Math.max(2, w - d) }
        : { left, width: Math.max(2, w + d) };
    }
    // After the trimmed clip: a right grip carries them along.
    return { left: s === 2 ? left + d : left, width: w };
  }, [index]);

  const width = useDerivedValue(() =>
    Math.max(2, (slots.get()[index * 2 + 1] ?? 0) * zoom.get() - TILE_GAP),
  );
  const speakerPosition = useAnimatedStyle(() => {
    const x = (timeMs.get() - startMs) * zoom.get();
    const left = speakerInset(x, width.get(), false);
    return {
      paddingLeft:
        audio === 'missing' ? Math.min(left, Math.max(0, width.get() - NO_AUDIO_WIDTH)) : left,
    };
  });
  const audioLabel = clipAudioLabel(audio);
  const select = onTap && (() => onTap(startMs));
  return (
    <Animated.View style={[styles.tile, frame]} pointerEvents="none">
      <View
        style={styles.picture}
        accessible
        accessibilityRole={select ? 'button' : 'text'}
        accessibilityLabel={clipA11yLabel(label, durationMs, title) + cueDescription(cue)}
        accessibilityValue={audioLabel ? { text: audioLabel } : undefined}
        accessibilityHint={select ? 'Opens the tools for this beat.' : undefined}
        accessibilityState={{ selected }}
        onAccessibilityTap={select}
        accessibilityActions={
          select && Platform.OS === 'android' ? [{ name: 'activate' }] : undefined
        }
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'activate') select?.();
        }}>
        <View style={styles.badge}>
          <BeatBadge cue={cue} label={label} title={title} />
        </View>
        <EditCues edit={edit} layout="row" style={styles.cues} />
      </View>
      {cue?.warning && <View style={styles.warning} {...warningButton(label, title, onWarning)} />}
      <Animated.View style={[styles.audioLane, speakerPosition]}>
        {audio === 'muted' && (
          <View
            style={[StyleSheet.absoluteFill, { backgroundColor: palette.wave, opacity: 0.7 }]}
          />
        )}
        {audio === 'missing' ? (
          <MissingAudio width={width} color={palette.dim} />
        ) : (
          <TimelineSpeaker
            width={width}
            muted={audio === 'muted'}
            testID={`editor.clip.mute.${id}`}
            label={`clip ${title || label}`}
            disabled={audioDisabled}
            onToggle={() => onMute(id)}
          />
        )}
      </Animated.View>
    </Animated.View>
  );
});

const NO_AUDIO_WIDTH = 80;

function MissingAudio({ width, color }: { width: DerivedValue<number>; color: string }) {
  const label = useAnimatedStyle(() => ({ opacity: width.get() >= NO_AUDIO_WIDTH ? 1 : 0 }));
  return (
    <View
      style={styles.noAudio}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <Icon name="minus" size={14} tintColor={color} />
      <Animated.Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.1}
        style={[styles.noAudioLabel, { color }, label]}>
        No audio
      </Animated.Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    position: 'absolute',
    top: 0,
    height: TILE_HEIGHT,
    borderRadius: TILE_RADIUS,
    overflow: 'hidden',
  },
  picture: { height: FILM_HEIGHT },
  warning: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: WARNING_TARGET,
    maxWidth: '100%',
    height: WARNING_TARGET,
  },
  audioLane: {
    ...StyleSheet.absoluteFill,
    top: WAVE_TOP,
    flexDirection: 'row',
    alignItems: 'center',
  },
  noAudio: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4 },
  noAudioLabel: { fontSize: 10, fontWeight: '500' },
  badge: {
    position: 'absolute',
    top: 2,
    start: 0,
    end: 0,
    alignItems: 'flex-start',
  },
  cues: { position: 'absolute', bottom: 4, end: 4 },
});
