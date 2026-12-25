import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { clearPlayback, playbackUrl } from '@/features/upload/pairing/watch-link';
import { BeatPlayer, PlayerMessage, PlayerScreen } from '@/shell/standalone/beat-player';
import type { ExampleBeat } from '@/shell/standalone/example-beats';
import { publishedBeats } from '@/shell/standalone/published-beats';

export default function WatchRoute() {
  const { request } = useLocalSearchParams<{ request?: string }>();
  return (
    <PlayerScreen title="Published Pulse" closeLabel="Close video">
      <Watch key={request} request={request} />
    </PlayerScreen>
  );
}

function Watch({ request }: { request?: string }) {
  const [uri] = useState(() => playbackUrl(request));
  const [beats, setBeats] = useState<ExampleBeat[]>([]);
  const [failed, setFailed] = useState(false);
  const [browserFailed, setBrowserFailed] = useState(false);
  useEffect(() => clearPlayback(request), [request]);
  useEffect(() => {
    if (!uri || failed) return;
    // Playback can start while the optional chapter metadata loads.
    const controller = new AbortController();
    void publishedBeats(uri, controller.signal).then((markers) => {
      if (!controller.signal.aborted) setBeats(markers);
    });
    return () => controller.abort();
  }, [uri, failed]);

  if (!uri) return <PlayerMessage message="This playback link is incomplete or invalid." />;
  if (failed)
    return (
      <PlayerMessage
        message={
          browserFailed
            ? 'Couldn’t open the video in your browser.'
            : 'Couldn’t play this video. The link may have expired.'
        }
        retry={() => {
          setBrowserFailed(false);
          setFailed(false);
        }}>
        <PrimaryButton
          variant="card"
          label="Open in browser"
          onPress={() => void Linking.openURL(uri).catch(() => setBrowserFailed(true))}
        />
      </PlayerMessage>
    );
  return <BeatPlayer uri={uri} beats={beats} onError={() => setFailed(true)} />;
}
