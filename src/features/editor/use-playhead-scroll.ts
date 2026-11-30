import { useAnimatedScrollHandler } from 'react-native-reanimated';

/** Only a finger can start a scrub. Both strips use the native event's final offset for the
 * exact seek, since a throttled scroll update can precede the release by several points. */
export function usePlayheadScroll(
  begin: () => void,
  move: (offsetDp: number) => void,
  finish: () => void,
) {
  return useAnimatedScrollHandler<{ coasting?: boolean }>({
    onBeginDrag: (_event, context) => {
      context.coasting = false;
      begin();
    },
    onScroll: (event) => move(event.contentOffset.x),
    onEndDrag: (event, context) => {
      const x = event.contentOffset.x;
      move(x);
      // iOS provides the projected resting offset, including a fling stopped by the edge.
      // Android supplies its release velocity and reports the resting offset at momentum end.
      context.coasting =
        event.targetContentOffset != null
          ? Math.abs(event.targetContentOffset.x - x) >= 0.5
          : Math.abs(event.velocity?.x ?? 0) >= 0.01;
      if (!context.coasting) finish();
    },
    onMomentumEnd: (event, context) => {
      if (!context.coasting) return;
      context.coasting = false;
      move(event.contentOffset.x);
      finish();
    },
  });
}
