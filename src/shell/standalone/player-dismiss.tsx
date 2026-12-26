import { useIsFocused, useNavigation } from 'expo-router';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { BackHandler, View, type ViewProps } from 'react-native';

import { closeToHome } from './navigation';

// The route survives replacement of its keyed playback request. Keep one listener
// and let the mounted screen supply Close (including cancellation of a pending reply).
export function usePlayerBack() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const handler = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!focused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused() || !handler.current) return false;
      handler.current();
      return true;
    });
    return () => sub.remove();
  }, [focused, navigation]);
  return handler;
}

export type PlayerBack = ReturnType<typeof usePlayerBack>;

export function PlayerScreen({
  back,
  onClose,
  ...props
}: ViewProps & { back: PlayerBack; onClose: () => void }) {
  useImperativeHandle(back, () => onClose, [onClose]);
  return <View {...props} onAccessibilityEscape={onClose} />;
}

// Expo queues pushes and Back. The first action wins until the player regains focus.
export function usePlayerNavigation() {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const available = useRef(false);
  useLayoutEffect(() => {
    available.current = focused;
    return () => {
      // A new playback request can replace this one on the same focused route.
      available.current = false;
    };
  }, [focused]);
  const canAct = useCallback(() => available.current && navigation.isFocused(), [navigation]);
  const navigate = useCallback(
    (action: () => void) => {
      if (!canAct()) return;
      available.current = false;
      try {
        action();
      } catch (error) {
        available.current = true;
        throw error;
      }
    },
    [canAct],
  );
  const close = useCallback(() => navigate(closeToHome), [navigate]);
  return { close, navigate, canAct };
}
