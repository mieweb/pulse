import { useLayoutEffect, useMemo, useState } from 'react';
import { Gesture, type PanGesture, type PinchGesture } from 'react-native-gesture-handler';
import { useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { calloutAt, movedTarget } from './callout-drag';
import type { prepareCallouts } from './overlay-callout';

type Point = { id: string; x: number; y: number };
/** Overlay positions are local to the player, but gesture distances arrive in screen points. */
export type PreviewGesture = {
  pinch: PinchGesture;
  pan: PanGesture;
  multiTouch: SharedValue<boolean>;
  scale: number;
};

export type CalloutInteraction = {
  selectedId?: string;
  pickUp: () => void;
  move: (id: string, x: number, y: number) => void;
  select: (id: string) => void;
  tapPicture: () => void;
};

export function useCalloutGesture(
  items: ReturnType<typeof prepareCallouts>,
  timeMs: SharedValue<number>,
  width: number,
  height: number,
  scale: number,
  interaction?: CalloutInteraction,
  previewGesture?: PreviewGesture,
) {
  const origin = useSharedValue<Point | null>(null);
  const live = useSharedValue<Point | null>(null);
  const generation = useSharedValue(0);
  const [dropped, setDropped] = useState(0);

  // Hold the final preview until React has committed the optimistic callout edit. If saving is
  // refused or fails, the authoritative model automatically puts the callout back.
  useLayoutEffect(() => {
    if (dropped && generation.get() === dropped) live.set(null);
  }, [dropped, generation, live]);

  const targets = useMemo(
    () =>
      items.map(({ id, x, y, startMs, endMs, hit, motion, body }) => ({
        id,
        x,
        y,
        startMs,
        endMs,
        hit,
        motion,
        bubble: body.type === 'text' ? { pad: body.pad, scale: body.scale } : undefined,
      })),
    [items],
  );
  const { pinch, pan: previewPan, multiTouch, scale: previewScale = 1 } = previewGesture ?? {};
  const gesture = useMemo(() => {
    const selectedId = interaction?.selectedId;
    const pickUp = () => interaction?.pickUp();
    const tap = (id?: string) => {
      if (id) interaction?.select(id);
      else interaction?.tapPicture();
    };
    const drop = (point: Point, token: number) => {
      try {
        interaction?.move(point.id, point.x, point.y);
      } finally {
        setDropped(token);
      }
    };
    const targetAt = (x: number, y: number) => {
      'worklet';
      return calloutAt(
        targets,
        timeMs.get(),
        x / scale,
        y / scale,
        12 / (scale * previewScale),
        selectedId,
        width / scale,
        height / scale,
      );
    };
    const moveBy = (from: Point, dx: number, dy: number) => {
      'worklet';
      return {
        id: from.id,
        ...movedTarget(from, dx, dy, width * previewScale, height * previewScale),
      };
    };
    const pan = Gesture.Pan()
      .minDistance(5)
      .maxPointers(1)
      .shouldCancelWhenOutside(false)
      .onTouchesDown((event, manager) => {
        const touch = event.allTouches[0];
        const item = touch && targetAt(touch.x, touch.y);
        if (event.numberOfTouches !== 1 || !item?.id || item.motion) {
          manager.fail();
          return;
        }
        generation.set(generation.get() + 1);
        origin.set({ id: item.id, x: item.x, y: item.y });
      })
      .onStart(() => {
        if (origin.get() && !multiTouch?.get()) scheduleOnRN(pickUp);
      })
      .onUpdate((event) => {
        const from = origin.get();
        if (from && !multiTouch?.get())
          live.set(moveBy(from, event.translationX, event.translationY));
      })
      .onEnd((event, success) => {
        const from = origin.get();
        if (!from || !success || multiTouch?.get()) return;
        const point = moveBy(from, event.translationX, event.translationY);
        if (point.x === from.x && point.y === from.y) {
          live.set(null);
          return;
        }
        live.set(point);
        scheduleOnRN(drop, point, generation.get());
      })
      .onFinalize((_event, success) => {
        origin.set(null);
        if (!success || multiTouch?.get()) live.set(null);
      });
    if (pinch) pan.simultaneousWithExternalGesture(pinch);
    if (previewPan) pan.blocksExternalGesture(previewPan);
    const press = Gesture.Tap()
      .maxDistance(10)
      .onEnd((event, success) => {
        if (success && !multiTouch?.get()) scheduleOnRN(tap, targetAt(event.x, event.y)?.id);
      });
    return Gesture.Exclusive(pan, press);
  }, [
    interaction,
    origin,
    live,
    generation,
    height,
    width,
    scale,
    targets,
    timeMs,
    pinch,
    previewPan,
    multiTouch,
    previewScale,
  ]);
  return { gesture, live };
}
