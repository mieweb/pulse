import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';

import { usePlayerBack, usePlayerNavigation } from '@/shell/standalone/player-dismiss';
import { Player, PlayerMessage } from '@/shell/standalone/player';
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
  const back = usePlayerBack();
  const controls = usePlayerNavigation();
  const [example, setExample] = useState<Example | 'error'>();
  useEffect(() => {
    if (!example) void loadExample().then(setExample, () => setExample('error'));
  }, [example]);

  if (example === 'error')
    return (
      <PlayerMessage
        back={back}
        onClose={controls.close}
        message="Couldn’t open the example."
        retry={() => setExample(undefined)}
      />
    );
  if (!example) return <PlayerMessage back={back} onClose={controls.close} />;
  return (
    <Player {...example} back={back} controls={controls} onError={() => setExample('error')} />
  );
}
