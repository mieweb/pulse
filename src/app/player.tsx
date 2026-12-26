import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { clearPlayback, playbackUrl } from '@/features/upload/pairing/player-link';
import {
  usePlayerBack,
  usePlayerNavigation,
  type PlayerBack,
} from '@/shell/standalone/player-dismiss';
import { Player, PlayerMessage } from '@/shell/standalone/player';
import type { ExampleBeat } from '@/shell/standalone/example-beats';
import { publishedBeats } from '@/shell/standalone/published-beats';

export default function PlayerRoute() {
  const { request, playOnOpen } = useLocalSearchParams<{ request?: string; playOnOpen?: string }>();
  const back = usePlayerBack();
  return (
    <PlaybackRequest key={request} back={back} request={request} playOnOpen={playOnOpen === '1'} />
  );
}

function PlaybackRequest({
  back,
  request,
  playOnOpen,
}: {
  back: PlayerBack;
  request?: string;
  playOnOpen: boolean;
}) {
  const controls = usePlayerNavigation();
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

  if (!uri)
    return (
      <PlayerMessage
        back={back}
        onClose={controls.close}
        message="This playback link is incomplete or invalid."
      />
    );
  if (failed)
    return (
      <PlayerMessage
        back={back}
        onClose={controls.close}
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
  return (
    <Player
      uri={uri}
      beats={beats}
      playOnOpen={playOnOpen}
      back={back}
      controls={controls}
      onError={() => setFailed(true)}
    />
  );
}
