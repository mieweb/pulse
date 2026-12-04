import { type ReactElement, useMemo } from 'react';
import { type EdgeInsets, useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ScreenCapturePort } from './contract';
import { useScreenTake } from './screen-take';

/**
 * A screen take's Stop in a full-screen sheet (a React Native Modal: From another Pulse, the
 * transcript editors, #354). The sheet covers the app-wide dock and the screen's own pill, so
 * while a take is live it shows the port's bar at its foot: `stopBar`, to place as the sheet's
 * last child, under its own bottom controls. `insets` are the sheet's: no bottom inset while the
 * bar shows, since the bar keeps it. Without screen recording (the embed) there is no bar and the
 * insets are the safe area's.
 */
export function useSheetStopBar(port: ScreenCapturePort | undefined): {
  insets: EdgeInsets;
  stopBar: ReactElement | null;
} {
  const insets = useSafeAreaInsets();
  const take = useScreenTake(port);
  const StopBar = take.phase !== 'idle' ? port?.StopBar : undefined;
  const sheetInsets = useMemo(
    () => (StopBar ? { ...insets, bottom: 0 } : insets),
    [StopBar, insets],
  );
  return {
    insets: sheetInsets,
    stopBar:
      StopBar && port ? (
        <StopBar
          began={take.began}
          draftId={take.draftId}
          stopping={take.phase === 'stopping'}
          onStop={() => void port.stop()}
          bottomInset={insets.bottom}
        />
      ) : null,
  };
}
