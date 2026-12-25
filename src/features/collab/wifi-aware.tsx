import { requireOptionalNativeModule } from 'expo';
import { useEffect, useState } from 'react';
import { AppState, Linking, PermissionsAndroid, Platform, type Permission } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Row, useOperation } from './sharing-controls';

const native = requireOptionalNativeModule<{
  wifiAwareSupported?(): boolean;
  pairWifiAware?(publish: boolean): Promise<void>;
  wifiAwarePermissions?(): Permission[] | null;
  refreshNearby?(): void;
}>('PulseNearby');

function setupNeeded() {
  try {
    if (Platform.OS === 'ios' && native?.pairWifiAware && native.wifiAwareSupported?.())
      return { kind: 'apple' as const, pair: native.pairWifiAware.bind(native) };
    if (Platform.OS === 'android' && native?.refreshNearby) {
      const permissions = native.wifiAwarePermissions?.();
      if (permissions?.length)
        return {
          kind: 'android' as const,
          permissions,
          refresh: native.refreshNearby.bind(native),
        };
    }
  } catch {
    // An unavailable optional route must not prevent local network sharing.
  }
  return null;
}

// Device pairing and Android permissions are separate from granting project access.
export function WifiAwareSetup({ publish, disabled }: { publish: boolean; disabled: boolean }) {
  const [setup] = useState(setupNeeded);
  const [access, setAccess] = useState<'initial' | 'denied' | 'blocked' | 'granted'>('initial');
  const { busy, error, run } = useOperation();
  useEffect(() => {
    if (access !== 'blocked' || setup?.kind !== 'android') return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void run(() => {
        try {
          if (native?.wifiAwarePermissions?.()?.length !== 0) return;
          setup.refresh();
          setAccess('granted');
        } catch {
          throw new Error('Couldn’t refresh nearby connections. Try again.');
        }
      });
    });
    return () => subscription.remove();
  }, [access, run, setup]);

  if (!setup) return null;
  if (access === 'granted')
    return (
      <ThemedText type="footnote" accessibilityLiveRegion="polite">
        Wi-Fi Aware access allowed. Keep Wi-Fi on.
      </ThemedText>
    );
  const blocked = access === 'blocked';
  const permission =
    setup.kind === 'android' &&
    setup.permissions.includes(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION)
      ? 'Location'
      : 'Nearby devices';
  const pair = publish ? 'Pair as host' : 'Pair with host';
  const other = publish ? 'Pair with host' : 'Pair as host';
  const start = async () => {
    try {
      if (setup.kind === 'apple') {
        // The promise only confirms presentation. The user can still cancel.
        await setup.pair(publish);
      } else if (blocked) {
        await Linking.openSettings();
      } else {
        const result = await PermissionsAndroid.requestMultiple(setup.permissions);
        if (setup.permissions.every((p) => result[p] === PermissionsAndroid.RESULTS.GRANTED)) {
          setup.refresh();
          setAccess('granted');
        } else {
          const permanent = setup.permissions.some(
            (p) => result[p] === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN,
          );
          setAccess(permanent ? 'blocked' : 'denied');
        }
      }
    } catch {
      throw new Error('Couldn’t set up Wi-Fi Aware. Try again or use the same network.');
    }
  };
  return (
    <>
      <Row
        testID="sharing.wifiAware"
        title={setup.kind === 'apple' ? pair : blocked ? 'Open Settings' : 'Enable Wi-Fi Aware'}
        detail={
          setup.kind === 'apple'
            ? `For Wi-Fi Aware, tap “${other}” on the other Apple device.`
            : `Allow ${permission} access to connect directly to compatible Android devices.`
        }
        icon="link"
        disabled={busy || disabled}
        onPress={() => void run(start)}
      />
      {!!error || access === 'denied' || blocked ? (
        <ThemedText type="footnote" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error ?? 'Wi-Fi Aware access denied. You can still use the same network.'}
        </ThemedText>
      ) : null}
    </>
  );
}
