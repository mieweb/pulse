import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Gesture } from 'react-native-gesture-handler';
import { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import {
  boundPreviewTransform,
  PREVIEW_FIT,
  resizePreview,
  zoomPreview,
  type PreviewTransform,
} from './preview-zoom-geometry';

type Size = { width: number; height: number };

/** Gestures operate on the fitted picture. fitScale maps the native canvas to that initial size. */
export function usePreviewZoom(
  draftId: string,
  enabled: boolean,
  viewport: Size,
  picture: Size,
  onPlayPause: (() => void) | undefined,
  fitScale: number,
) {
  const live = useSharedValue(PREVIEW_FIT);
  const start = useSharedValue(PREVIEW_FIT);
  const multiTouch = useSharedValue(false);
  const canInspect = enabled && !!onPlayPause;
  const focal = useSharedValue({ x: 0, y: 0 });
  const [settled, setSettled] = useState(PREVIEW_FIT);
  const apply = useCallback(
    (next: PreviewTransform) => {
      live.set(next);
      setSettled(next);
    },
    [live],
  );

  const previous = useRef({ draftId, picture });
  useLayoutEffect(() => {
    apply(
      enabled && previous.current.draftId === draftId
        ? resizePreview(live.get(), previous.current.picture, viewport, picture)
        : PREVIEW_FIT,
    );
    previous.current = { draftId, picture };
  }, [apply, draftId, enabled, live, picture, viewport]);

  // The pinch measures focal points on the stationary stage, including touches on captions.
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .enabled(canInspect)
        .onTouchesDown((e) => {
          // Remember the second finger until a new touch sequence starts, even if the two
          // fingers landed on different children (picture and caption).
          multiTouch.set(e.numberOfTouches > 1);
        })
        .onStart((e) => {
          start.set(live.get());
          focal.set({ x: e.focalX, y: e.focalY });
        })
        .onUpdate((e) => {
          if (e.numberOfPointers < 2) return;
          const from = start.get();
          live.set(
            zoomPreview(
              from,
              from.scale * e.scale,
              focal.get(),
              { x: e.focalX, y: e.focalY },
              viewport,
              picture,
            ),
          );
        })
        .onEnd(() => {
          scheduleOnRN(setSettled, live.get());
        }),
    [canInspect, focal, live, multiTouch, picture, start, viewport],
  );

  // Pan on the stationary stage so empty parts of a full-picture spotlight layer still
  // work. A drag that starts on a caption or fixed spotlight takes priority over this pan.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(canInspect && settled.scale > 1)
        .maxPointers(1)
        .onChange((e) => {
          if (multiTouch.get()) return;
          const p = live.get();
          live.set(
            boundPreviewTransform(
              { ...p, x: p.x + e.changeX, y: p.y + e.changeY },
              viewport,
              picture,
            ),
          );
        })
        .onEnd(() => {
          scheduleOnRN(setSettled, live.get());
        }),
    [canInspect, live, multiTouch, picture, settled.scale, viewport],
  );
  const surface = useMemo(() => Gesture.Simultaneous(pinch, pan), [pinch, pan]);
  const tap = useMemo(
    () =>
      Gesture.Tap()
        .enabled(!!onPlayPause)
        .maxDistance(10)
        .onEnd((_, success) => {
          if (success && !multiTouch.get() && onPlayPause) scheduleOnRN(onPlayPause);
        }),
    [multiTouch, onPlayPause],
  );

  const pictureStyle = useAnimatedStyle(() => {
    const { x, y, scale } = live.get();
    return { transform: [{ translateX: x }, { translateY: y }, { scale: scale * fitScale }] };
  });
  return {
    surface,
    tap,
    overlay: { pinch, pan, multiTouch, scale: settled.scale * fitScale },
    pictureStyle,
    settled,
    apply,
  };
}
