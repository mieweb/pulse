import { Canvas, Picture, Skia } from '@shopify/react-native-skia';
import { useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useCaptionFont } from './caption-font';
import { CAPTION_Y_MAX, CAPTION_Y_MIN, type CaptionStyle } from './caption-style';
import {
  captionFontSize,
  captionHitRect,
  drawOverlay,
  OVERLAY_HEIGHT,
  prepareOverlay,
} from './overlay-compositor';
import { overlayBoundaries, overlayTimeAt, type OverlayCallout } from './overlay-timing';
import {
  useCalloutGesture,
  type CalloutInteraction,
  type PreviewGesture,
} from './use-callout-gesture';
import type { TranscriptLine } from './whisper';

const NO_CALLOUTS: OverlayCallout[] = [];

type Props = {
  lines: readonly TranscriptLine[];
  /** Static callouts, drawn by the same timed overlay compositor as the subtitles. */
  callouts?: readonly OverlayCallout[];
  calloutInteraction?: CalloutInteraction;
  previewGesture?: PreviewGesture;
  /** Playback time, ms (UI thread). */
  timeMs: SharedValue<number>;
  style: CaptionStyle;
  /** The picture's size, dp. */
  width: number;
  height: number;
  /** Drag to move (`onMove` with the new centre, a fraction of the height) and tap; omitted: a
   * caption that only shows. */
  onPickUp?: () => void;
  /** (If what it returns fails, the caption goes back to the style's place.) */
  onMove?: (y: number) => Promise<unknown> | void;
  onTap?: () => void;
};

export function SkiaCaption({
  lines,
  callouts = NO_CALLOUTS,
  calloutInteraction,
  previewGesture,
  timeMs,
  style,
  width,
  height,
  onPickUp,
  onMove,
  onTap,
}: Props) {
  const font = useCaptionFont(style.font, captionFontSize(style));
  const scale = Math.max(1, height) / OVERLAY_HEIGHT;
  const model = useMemo(
    () => prepareOverlay(width / scale, font, lines, callouts, style),
    [width, scale, font, lines, callouts, style],
  );
  const edges = useMemo(() => overlayBoundaries(callouts, lines), [callouts, lines]);
  const time = useDerivedValue(() => overlayTimeAt(edges, timeMs.get()));
  const { gesture: calloutGesture, live: moved } = useCalloutGesture(
    model.callouts,
    timeMs,
    width,
    height,
    scale,
    calloutInteraction,
    previewGesture,
  );
  const yv = useSharedValue(style.y);
  const dragging = useSharedValue(false);
  useEffect(() => {
    if (!dragging.get()) yv.set(style.y);
  }, [style.y, yv, dragging]);
  const recorder = useMemo(() => Skia.PictureRecorder(), []);
  const picture = useDerivedValue(() => {
    const c = recorder.beginRecording(Skia.XYWHRect(0, 0, width, height));
    c.scale(scale, scale);
    drawOverlay(c, model, time.get(), yv.get(), moved.get());
    return recorder.finishRecordingAsPicture();
  });
  const touch = useAnimatedStyle(() => {
    const b = captionHitRect(model, time.get(), yv.get());
    return b
      ? { left: b.x * scale, top: b.y * scale, width: b.w * scale, height: b.h * scale }
      : { left: 0, top: 0, width: 0, height: 0 };
  });
  const interactive = !!(onMove || onTap);
  const from = useSharedValue(0);
  const callbacks = useMemo(
    () => ({
      pickUp: () => onPickUp?.(),
      move: (v: number) => {
        void Promise.resolve(onMove?.(v)).catch(() => yv.set(style.y));
      },
      tap: () => onTap?.(),
    }),
    [onPickUp, onMove, onTap, yv, style.y],
  );
  const { pickUp, move, tap } = callbacks;
  const { pinch, pan: previewPan, multiTouch, scale: previewScale = 1 } = previewGesture ?? {};
  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .maxPointers(1)
      .activeOffsetY([-6, 6])
      .onStart(() => {
        if (multiTouch?.get()) return;
        dragging.set(true);
        from.set(yv.get());
        scheduleOnRN(pickUp);
      })
      .onUpdate((e) => {
        if (height > 0 && dragging.get() && !multiTouch?.get())
          yv.set(
            Math.min(
              CAPTION_Y_MAX,
              Math.max(CAPTION_Y_MIN, from.get() + e.translationY / (height * previewScale)),
            ),
          );
      })
      .onEnd((_, success) => {
        if (!dragging.get()) return;
        if (success && !multiTouch?.get()) scheduleOnRN(move, yv.get());
        else yv.set(from.get());
      })
      .onFinalize(() => {
        dragging.set(false);
      });
    if (pinch) pan.simultaneousWithExternalGesture(pinch);
    if (previewPan) pan.blocksExternalGesture(previewPan);
    const press = Gesture.Tap()
      .maxDistance(10)
      .onEnd((_, success) => {
        if (success && !multiTouch?.get()) scheduleOnRN(tap);
      });
    return Gesture.Exclusive(pan, press);
  }, [dragging, from, yv, height, pickUp, move, tap, previewScale, pinch, previewPan, multiTouch]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        <Picture picture={picture} />
      </Canvas>
      {calloutInteraction && callouts.length > 0 && (
        <GestureDetector gesture={calloutGesture}>
          <Animated.View
            testID="editor.calloutGesture"
            accessible={false}
            style={StyleSheet.absoluteFill}
            onStartShouldSetResponder={() => true}
          />
        </GestureDetector>
      )}
      {interactive && (
        <GestureDetector gesture={gesture}>
          {/* Takes the touch from the preview under it, so a drag or a tap never plays or pauses. */}
          <Animated.View
            style={[styles.touch, touch]}
            onStartShouldSetResponder={() => true}
            accessibilityRole="button"
            accessibilityLabel="Caption"
            accessibilityHint="Edits the captions. Drag up or down to move them."
          />
        </GestureDetector>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  touch: { position: 'absolute' },
});
