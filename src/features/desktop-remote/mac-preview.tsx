import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';

import { remote } from './session';

const messages = {
  loading: 'Connecting to preview…',
  unavailable: 'Select a portrait frame on your Mac and check Screen Recording access.',
  unsupported: 'Update Pulse Desktop to see a live preview. You can still record.',
  interrupted: 'Preview interrupted. Retrying…',
};

/** Mounted only while the shutter is visible. Never queue frames behind a slow connection. */
export function MacPreview() {
  const [frame, setFrame] = useState<string | null>(null);
  const [status, setStatus] = useState<keyof typeof messages>('loading');
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const next = await remote.preview().catch(() => null);
      if (closed) return;
      const image = next?.startsWith('data:image/jpeg;base64,') ? next : null;
      setFrame(image);
      if (!image) {
        setStatus(next === 'unsupported' || next === 'unavailable' ? next : 'interrupted');
      }
      if (next !== 'unsupported') timer = setTimeout(refresh, image ? 500 : 2000);
    };
    void refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, []);
  return (
    <View style={styles.monitor}>
      {frame ? (
        <Image
          style={StyleSheet.absoluteFill}
          source={{ uri: frame }}
          accessible
          accessibilityLabel="Live preview of the selected Mac region"
          cachePolicy="none"
          contentFit="contain"
          onError={() => {
            setFrame(null);
            setStatus('interrupted');
          }}
        />
      ) : (
        <>
          {status === 'loading' ? (
            <ActivityIndicator color="white" />
          ) : (
            <Icon name="desktopcomputer" size={28} tintColor="white" />
          )}
          <ThemedText type="subheadline" style={styles.notice} accessibilityLiveRegion="polite">
            {messages[status]}
          </ThemedText>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  monitor: {
    backgroundColor: '#111113',
    borderRadius: Radius.card,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.three,
    gap: Spacing.two,
    minHeight: 165,
    flexGrow: 1,
  },
  notice: { color: '#fff', textAlign: 'center' },
});
