import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { BeatPlayer, PlayerMessage, PlayerScreen } from '@/shell/standalone/beat-player';
import { exampleBeats, type ExampleBeat } from '@/shell/standalone/example-beats';

type Example = { uri: string; beats: ExampleBeat[] };

// The link can only play the small, public example shipped with this build.
async function loadExample(): Promise<Example> {
  const [asset] = await Asset.loadAsync(require('../../pages/examples/pulse-beats/example.mp4'));
  if (!asset.localUri) throw new Error('Missing bundled example.');
  const bytes = await new File(asset.localUri).bytes();
  return { uri: asset.localUri, beats: exampleBeats(bytes) };
}

export default function ExampleRoute() {
  const [example, setExample] = useState<Example | 'error'>();
  useEffect(() => {
    if (!example) void loadExample().then(setExample, () => setExample('error'));
  }, [example]);

  return (
    <PlayerScreen title="Pulse MP4 example" closeLabel="Close example">
      {example === 'error' ? (
        <PlayerMessage message="Couldn’t open the example." retry={() => setExample(undefined)} />
      ) : example ? (
        <BeatPlayer {...example} onError={() => setExample('error')} />
      ) : (
        <ActivityIndicator style={{ flex: 1 }} accessibilityLabel="Loading example" />
      )}
    </PlayerScreen>
  );
}
