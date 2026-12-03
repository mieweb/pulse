import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { router, usePathname, useRootNavigationState } from 'expo-router';
import { useEffect, useEffectEvent, useLayoutEffect } from 'react';
import { Platform, StyleSheet, type ViewProps } from 'react-native';

import type { HardwareShutterProps } from '@/features/recorder/contract';

import { openRecorderFromControl } from './navigation';

type CameraLauncher = {
  takeLaunchRequest(): Promise<'recorder' | 'library' | null>;
  addListener(event: 'onLaunchRequested', listener: () => void): { remove(): void };
};

const launcher =
  Platform.OS === 'ios' ? requireOptionalNativeModule<CameraLauncher>('PulseCameraLauncher') : null;
const ShutterView = launcher
  ? requireNativeView<ViewProps & HardwareShutterProps>('PulseCameraLauncher')
  : null;

export function HardwareShutter(props: HardwareShutterProps) {
  // Detached native views can no longer deliver their final event to React.
  const endHold = useEffectEvent(() => props.onHoldEnd());
  useLayoutEffect(() => () => endHold(), []);
  return ShutterView ? <ShutterView style={StyleSheet.absoluteFill} {...props} /> : null;
}

/** Subscribe before reading the cold-start request. The library gate mounts this after recovery. */
export function CameraLaunchListener() {
  const pathname = usePathname();
  const ready = !!useRootNavigationState()?.key;
  const openRecorder = useEffectEvent(() => openRecorderFromControl(pathname));
  useEffect(() => {
    if (!launcher || !ready) return;
    const camera = launcher;
    const open = async () => {
      const destination = await camera.takeLaunchRequest();
      if (destination === 'library') router.dismissTo('/');
      if (destination === 'recorder') openRecorder();
    };
    const subscription = camera.addListener('onLaunchRequested', open);
    void open();
    return () => subscription.remove();
  }, [ready]);
  return null;
}
