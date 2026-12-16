import { thumbnail } from '@mieweb/pulse-editor';
import { useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { deleteQuietly } from '@/utils/file-store';

type Point = { x: number; y: number };

function Patch({
  uri,
  point,
  aspect,
  label,
  placeholder,
}: {
  uri?: string;
  point?: Point;
  aspect: number;
  label: string;
  placeholder?: string;
}) {
  // Identical square fields of view, centered on the measured location even at an edge.
  const side = 80;
  const width = 8 * side * Math.max(1, aspect);
  const height = width / aspect;
  return (
    <View style={{ alignItems: 'center', flexShrink: 1 }}>
      <Text style={{ color: 'white', textAlign: 'center' }}>{label}</Text>
      <View
        style={{
          width: side,
          height: side,
          overflow: 'hidden',
          backgroundColor: '#272727',
          justifyContent: 'center',
        }}>
        {uri && point ? (
          <Image
            accessible
            accessibilityLabel={label + ' detail'}
            source={{ uri }}
            resizeMode="stretch"
            style={{
              position: 'absolute',
              width,
              height,
              left: side / 2 - point.x * width,
              top: side / 2 - point.y * height,
            }}
          />
        ) : (
          <Text style={{ color: 'white', textAlign: 'center' }}>{placeholder}</Text>
        )}
      </View>
    </View>
  );
}

type Region = Point & { ms: number };

function MovingPatch({
  region,
  source,
  playing,
  label,
  aspect,
}: {
  region: Region;
  source: string;
  playing: boolean;
  label: string;
  aspect: number;
}) {
  const latest = useRef(region);
  useEffect(() => {
    latest.current = region;
  }, [region]);
  const [image, setImage] = useState<{ region: Region; uri?: string }>();
  // During playback, sample as fast as the decoder can finish, up to five times per
  // second. Seeking while paused requests the exact held picture immediately.
  const pausedMs = playing ? null : region.ms;
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previousMs: number | undefined;
    let owned: string | undefined;
    async function refresh() {
      const target = latest.current;
      if (target.ms !== previousMs) {
        previousMs = target.ms;
        let uri: string | undefined;
        try {
          uri = (
            await thumbnail(source, { timeMs: Math.ceil(target.ms), maxWidth: 720, maxHeight: 960 })
          ).uri;
        } catch {
          /* The next sample can still succeed. */
        }
        if (!alive) {
          if (uri) deleteQuietly(uri);
          return;
        }
        const old = owned;
        owned = uri;
        setImage({ region: target, uri });
        if (old) deleteQuietly(old);
      }
      if (alive && playing) timer = setTimeout(() => void refresh(), 200);
    }
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
      if (owned) deleteQuietly(owned);
    };
  }, [source, playing, pausedMs]);
  const visible = playing || image?.region.ms === region.ms ? image : undefined;
  return (
    <Patch
      uri={visible?.uri}
      point={visible?.region}
      aspect={aspect}
      label={label}
      placeholder={visible ? 'Image unavailable' : 'Loading…'}
    />
  );
}

export function StabilizationReferences({
  source,
  original,
  point,
  region,
  aspect,
  playing,
  template,
}: {
  source: string;
  original: string;
  point: Point;
  region?: Region;
  aspect: number;
  playing: boolean;
  template: boolean;
}) {
  const label = template ? 'Matcher template' : 'Tracked now';
  return (
    <View style={{ flexDirection: 'row', gap: 12, justifyContent: 'center' }}>
      <Patch uri={original} point={point} aspect={aspect} label="Original reference" />
      {region ? (
        <MovingPatch
          key={label}
          source={source}
          playing={playing}
          region={region}
          aspect={aspect}
          label={label}
        />
      ) : (
        <Patch
          aspect={aspect}
          label={label}
          placeholder={template ? 'No retained template' : 'Tracking lost'}
        />
      )}
    </View>
  );
}
