import * as Clipboard from 'expo-clipboard';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { EditorMediaClipboard } from '@/features/editor/contract';
import { deleteQuietly } from '@/utils/file-store';

type State = { revision: string; kind: 'image' | 'video' | 'none' };
const native = requireOptionalNativeModule<{
  pulseMediaState?: () => Promise<State>;
  pulseReadMovie: () => Promise<string>;
}>('ExpoClipboard');

export function useMediaClipboard(focused: boolean): EditorMediaClipboard | undefined {
  const [state, setState] = useState<State>();
  const requests = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++requests.current;
    const next = await native?.pulseMediaState?.().catch(() => undefined);
    if (request === requests.current) {
      setState((previous) =>
        previous?.revision === next?.revision && previous?.kind === next?.kind ? previous : next,
      );
    }
  }, []);
  useEffect(() => {
    if (!focused || !native?.pulseMediaState) return;
    refresh();
    const changes = Clipboard.addClipboardListener(refresh);
    const foreground = AppState.addEventListener('change', (status) => {
      if (status === 'active') refresh();
    });
    return () => {
      changes.remove();
      foreground.remove();
    };
  }, [focused, refresh]);
  if (!state || !native) return;
  return {
    refresh,
    revision: state.revision,
    kind: state.kind,
    async read() {
      const current = await native.pulseMediaState?.();
      if (current?.revision !== state.revision)
        throw new Error('The clipboard changed. Try Paste again.');
      if (state.kind === 'video') return { type: 'video', uri: await native.pulseReadMovie() };
      const image = await Clipboard.getImageAsync({ format: 'png' });
      if (!image) throw new Error('The clipboard no longer contains an image.');
      const file = new File(Paths.cache, randomUUID() + '.png');
      try {
        file.write(image.data.slice(image.data.indexOf(',') + 1), { encoding: 'base64' });
        return { type: 'image', uri: file.uri };
      } catch (error) {
        deleteQuietly(file.uri);
        throw error;
      }
    },
  };
}
