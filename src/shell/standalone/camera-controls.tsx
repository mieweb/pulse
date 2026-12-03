import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { router, usePathname, useRootNavigationState } from 'expo-router';
import { useEffect, useEffectEvent } from 'react';
import { Platform, StyleSheet, type ViewProps } from 'react-native';

type CameraLauncher = {
  takeLaunchRequest(): Promise<boolean>;
  addListener(event: 'onLaunchRequested', listener: () => void): { remove(): void };
};

const launcher =
  Platform.OS === 'ios' ? requireOptionalNativeModule<CameraLauncher>('PulseCameraLauncher') : null;
const ShutterView = launcher
  ? requireNativeView<ViewProps & { onShutter(): void }>('PulseCameraLauncher')
  : null;

export function HardwareShutter({ onShutter }: { onShutter(): void }) {
  return ShutterView ? <ShutterView style={StyleSheet.absoluteFill} onShutter={onShutter} /> : null;
}

/** Subscribe before reading the cold-start request. The library gate mounts this after recovery. */
export function CameraLaunchListener() {
  const pathname = usePathname();
  const ready = !!useRootNavigationState()?.key;
  const openRecorder = useEffectEvent(() => {
    // Keep the underlying screen and its edits. The visible recorder keeps its current draft.
    if (pathname !== '/recorder') router.navigate('/recorder');
  });
  useEffect(() => {
    if (!launcher || !ready) return;
    const camera = launcher;
    const open = async () => {
      if (await camera.takeLaunchRequest()) openRecorder();
    };
    const subscription = camera.addListener('onLaunchRequested', open);
    void open();
    return () => subscription.remove();
  }, [ready]);
  return null;
}
