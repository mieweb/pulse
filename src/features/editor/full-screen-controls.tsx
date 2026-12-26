import { useMemo, type ComponentProps, type ReactNode } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassPill } from '@/components/glass-pill';
import { Icon } from '@/components/icon';
import { PlaybackRateButton, RATE_BUTTON_WIDTH } from '@/components/playback-rate-button';
import { MaxTextScale } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useTextSizeKey } from '@/hooks/use-text-size-key';

import { FullScreenJumps, useFullScreenJumps } from './full-screen-jumps';
import { FullScreenScrubber } from './full-screen-scrubber';
import { PreviewZoomControls } from './preview-zoom-controls';
import { formatTime, type TimelineLayout } from './timeline-geometry';
import type { PreviewTransport } from './use-preview-transport';
import { usePreviewZoom } from './use-preview-zoom';

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);
const alwaysActive = () => true;
type Zoom = ComponentProps<typeof PreviewZoomControls>;
type Scrubber = ComponentProps<typeof FullScreenScrubber>;

/** The video engines only supply playback commands. Gesture recognition stays on the stationary stage. */
export function usePreviewGestures({
  id,
  enabled,
  fullScreen,
  focused = true,
  canAct = alwaysActive,
  holding,
  onPlay,
  ctl,
  layout,
  viewport,
  picture,
  fitScale = 1,
  controlsHeight,
}: {
  id: string;
  enabled: boolean;
  fullScreen: boolean;
  focused?: boolean;
  canAct?: () => boolean;
  holding: boolean;
  onPlay?: () => void;
  ctl: Pick<PreviewTransport['ctl'], 'startHold' | 'endHold' | 'jumpPreviewTo' | 'getPlayheadMs'>;
  layout: TimelineLayout;
  viewport: Zoom['viewport'];
  picture: Zoom['picture'];
  fitScale?: number;
  controlsHeight: number;
}) {
  const insets = useSafeAreaInsets();
  const jumps = useFullScreenJumps(fullScreen && focused && !!onPlay && !holding, ctl, layout, {
    width: viewport.width,
    top: insets.top + 8,
    bottom: viewport.height - Math.max(insets.bottom, 12) - controlsHeight - 8,
  });
  const tap = (x: number, y: number) => {
    // A picture tap can reach JS after a reply has claimed the player's return time.
    if (!canAct()) return;
    if (fullScreen && jumps.tap(x, y)) return;
    onPlay?.();
  };
  const zoom = usePreviewZoom(id, enabled, viewport, picture, onPlay && tap, fitScale);
  const hold = useMemo(
    () =>
      Gesture.LongPress()
        .minDuration(400)
        .maxDistance(12)
        .runOnJS(true)
        .onStart(() => {
          if (canAct()) ctl.startHold();
        })
        .onEnd(ctl.endHold),
    [canAct, ctl],
  );
  const pictureGesture = fullScreen && onPlay ? Gesture.Race(hold, zoom.tap) : zoom.tap;
  const zoomControls = onPlay && {
    transform: zoom.settled,
    viewport,
    picture,
    onChange: zoom.apply,
  };
  return { jumps, zoom, zoomControls, pictureGesture, onPlay };
}

export function PreviewSurface({
  gestures: { zoom, pictureGesture, jumps, onPlay },
  playing,
  beatName,
  accessible = true,
  children,
}: {
  gestures: ReturnType<typeof usePreviewGestures>;
  playing: boolean;
  beatName?: string | null;
  accessible?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <GestureDetector gesture={zoom.surface}>
        <View style={styles.surface} collapsable={false}>
          <GestureDetector gesture={pictureGesture}>
            <View
              style={StyleSheet.absoluteFill}
              accessible={accessible}
              accessibilityRole="button"
              accessibilityLabel={playing ? 'Pause' : 'Play'}
              accessibilityValue={beatName ? { text: beatName } : undefined}
              accessibilityState={{ disabled: !onPlay }}
              accessibilityActions={
                onPlay && Platform.OS === 'android' ? [{ name: 'activate' }] : undefined
              }
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === 'activate') onPlay?.();
              }}
              onAccessibilityTap={onPlay}
              testID="editor.preview"
            />
          </GestureDetector>
          {children}
        </View>
      </GestureDetector>
      {jumps.feedback && <FullScreenJumps feedback={jumps.feedback} />}
    </>
  );
}

type Playback = Pick<Scrubber, 'layout' | 'values' | 'disabled'> & {
  zoom?: Zoom;
  playing: boolean;
  onPlay: () => void;
  rate: number;
  onRate: (rate: number) => void;
  holding: boolean;
};

function PlayheadTime({
  timeMs,
  tint,
  reserveFor,
}: {
  timeMs: Scrubber['values']['timeMs'];
  tint: string;
  reserveFor?: string;
}) {
  const timeProps = useAnimatedProps(() => {
    const text = formatTime(timeMs.get());
    return { text, defaultValue: text } as object;
  });
  const elapsed = (
    <AnimatedTextInput
      editable={false}
      underlineColorAndroid="transparent"
      maxFontSizeMultiplier={reserveFor ? MaxTextScale : undefined}
      style={[styles.time, reserveFor ? styles.playerElapsed : styles.timeNow, { color: tint }]}
      animatedProps={timeProps}
      defaultValue={formatTime(0)}
    />
  );
  if (!reserveFor) return elapsed;
  // Reserve the duration's width so adding a minute digit can't move the buttons mid-playback.
  return (
    <View>
      <Text style={[styles.time, styles.measure]} maxFontSizeMultiplier={MaxTextScale}>
        {reserveFor}
      </Text>
      {elapsed}
    </View>
  );
}

/** Both editor layouts use the same buttons, but the inline ribbon also has Snap and Cards/Tracks. */
export function usePlaybackRow({
  layout,
  values,
  zoom,
  playing,
  onPlay,
  rate,
  onRate,
  holding,
  disabled,
  fullScreen = false,
  timeAtEnd = false,
  showRate = true,
  narration = false,
  rateDisabled = disabled,
  dimmed = disabled,
}: Playback & {
  fullScreen?: boolean;
  timeAtEnd?: boolean;
  showRate?: boolean;
  narration?: boolean;
  rateDisabled?: boolean;
  dimmed?: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const theme = useTheme();
  const tint = fullScreen ? '#fff' : theme.text;
  // Keep Play centered as the timer and then the speed move above the row on narrow screens.
  const ribbonInset = width < 400 ? 6 : 16;
  const rateWithTimer =
    !fullScreen && showRate && width - 2 * ribbonInset < 5 * 44 + 2 * RATE_BUTTON_WIDTH;
  const sideSpace =
    width - 2 * ribbonInset - 3 * 44 - (!fullScreen && showRate ? RATE_BUTTON_WIDTH : 0);
  const timeSlot = Math.min(sideSpace / 2, sideSpace - 3 * 44);
  const wrapTransport = timeSlot < (layout.totalMs >= 600_000 ? 116 : 98) * Math.max(1, fontScale);
  const splitTimes = fullScreen && !timeAtEnd && !wrapTransport;
  const duration = formatTime(layout.totalMs);
  // Narration has no view switcher. Give both sides equal space so zoom clears the timer.
  const inlineTimes = narration ? styles.narrationSide : styles.inlineTimes;
  const timeStyle = wrapTransport ? styles.wrappedTimes : inlineTimes;
  const times = (
    <View
      style={[styles.times, !timeAtEnd && (splitTimes ? styles.splitTimes : timeStyle)]}
      pointerEvents="none"
      accessibilityElementsHidden={fullScreen}
      importantForAccessibility={fullScreen ? 'no-hide-descendants' : 'auto'}>
      <PlayheadTime
        timeMs={values.timeMs}
        tint={tint}
        reserveFor={timeAtEnd ? duration : undefined}
      />
      <Text
        maxFontSizeMultiplier={timeAtEnd ? MaxTextScale : undefined}
        style={[
          styles.time,
          { color: fullScreen ? 'rgba(255,255,255,0.8)' : theme.textSecondary },
        ]}>
        {!splitTimes && ' / '}
        {duration}
      </Text>
    </View>
  );
  const zoomButton = zoom && <PreviewZoomControls {...zoom} tintColor={tint} />;
  const rateButton = showRate && (
    <PlaybackRateButton
      rate={rate}
      onChange={onRate}
      tintColor={tint}
      holding={holding}
      disabled={rateDisabled}
      testID="editor.playbackRate"
    />
  );
  const play = (
    <Pressable
      onPress={onPlay}
      disabled={disabled}
      hitSlop={{ top: 10, bottom: 10 }}
      accessibilityRole="button"
      accessibilityLabel={playing ? 'Pause' : 'Play'}
      accessibilityState={{ disabled }}
      testID="editor.play"
      style={[styles.buttonSlot, dimmed && styles.playBlocked]}>
      <Icon name={playing ? 'pause.fill' : 'play.fill'} size={22} tintColor={tint} />
    </Pressable>
  );
  return { ribbonInset, rateWithTimer, wrapTransport, times, zoomButton, rateButton, play };
}

/** The last slot exits to the editor or starts a reply, depending on who opened the player. */
export function FullScreenControls({
  onHeight,
  leadingAction,
  action,
  ...controls
}: Scrubber &
  Playback & {
    onHeight: (height: number) => void;
    leadingAction?: ReactNode;
    action: ReactNode;
  }) {
  const insets = useSafeAreaInsets();
  const { wrapTransport, times, zoomButton, play, rateButton } = usePlaybackRow({
    ...controls,
    fullScreen: true,
    timeAtEnd: !!leadingAction,
  });
  const buttons = (
    <View style={[styles.row, !!leadingAction && styles.playerButtons]}>
      {/* Keep the player timer and scrubber in place while Zoom is unavailable. */}
      {zoomButton || (leadingAction && <View style={styles.buttonSlot} pointerEvents="none" />)}
      {play}
      {rateButton}
      {action}
    </View>
  );
  return (
    <GlassPill
      key={useTextSizeKey()}
      tintColor="rgba(0,0,0,0.6)"
      onLayout={({ nativeEvent }) => onHeight(nativeEvent.layout.height)}
      style={[styles.controls, { bottom: Math.max(insets.bottom, 12) }]}>
      <FullScreenScrubber {...controls} />
      {leadingAction ? (
        <View style={[styles.row, styles.playerRow]}>
          <View style={[styles.row, styles.playerCommands]}>
            {leadingAction}
            {buttons}
          </View>
          {times}
        </View>
      ) : (
        <View style={[styles.row, wrapTransport && styles.wrapped]}>
          {times}
          {buttons}
        </View>
      )}
    </GlassPill>
  );
}

const styles = StyleSheet.create({
  surface: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  controls: {
    position: 'absolute',
    left: 12,
    right: 12,
    borderRadius: 24,
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  // Keep Close at the physical swipe edge, even when the timer wraps above the buttons.
  playerRow: {
    direction: 'ltr',
    flexWrap: 'wrap-reverse',
    justifyContent: 'flex-end',
    marginStart: -8,
  },
  playerCommands: { flexGrow: 1, maxWidth: '100%', alignItems: 'flex-end' },
  playerButtons: { marginHorizontal: 'auto', flexShrink: 1, flexWrap: 'wrap' },
  measure: { opacity: 0 },
  playerElapsed: { ...StyleSheet.absoluteFill, textAlign: 'right' },
  wrapped: { flexDirection: 'column', alignItems: 'stretch' },
  times: { flexDirection: 'row', alignItems: 'center' },
  splitTimes: { ...StyleSheet.absoluteFill, justifyContent: 'space-between' },
  narrationSide: { flex: 1 },
  inlineTimes: { flexBasis: 3 * 44, flexGrow: 1, flexShrink: 1 },
  wrappedTimes: { justifyContent: 'center' },
  time: { fontSize: 13, fontVariant: ['tabular-nums'], padding: 0, margin: 0 },
  timeNow: { minWidth: 46 },
  buttonSlot: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  playBlocked: { opacity: 0.4 },
});
