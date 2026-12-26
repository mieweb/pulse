import { requireNativeView, requireOptionalNativeModule, useEvent, useEventListener } from 'expo';
import { router, useIsFocused } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ActivityIndicator, Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedRef, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { ScreenFocusProvider, useScreenFocused } from '@/core/navigation/focus';
import { useStatusBarStyle } from '@/core/status-bar/status-bar';
import { getPlayheadSnap } from '@/db/settings';
import { CommandButton } from '@/features/editor/editor-controls';
import {
  FullScreenControls,
  PreviewSurface,
  usePreviewGestures,
} from '@/features/editor/full-screen-controls';
import { playheadSnapTargets } from '@/features/editor/timeline-geometry';
import { usePlayheadClip } from '@/features/editor/use-playhead-clip';
import { useExportPlayback } from '@/features/export/use-export-playback';
import { CloseButton } from '@/features/recorder/close-button';
import { useToast } from '@/features/toast/toast-provider';
import { usePlaybackRate } from '@/hooks/use-playback-rate';
import { useTheme } from '@/hooks/use-theme';
import { createFrameReply } from './create-frame-reply';
import type { ExampleBeat } from './example-beats';
import { movieTransport } from './movie-transport';
import { replySource } from './reply-source';
import {
  usePlayerDismiss,
  type PlayerBack,
  type PlayerPreview,
  type usePlayerNavigation,
} from './player-dismiss';
import { PlayerThread } from './player-thread';

const GestureExclusion =
  Platform.OS === 'android' && requireOptionalNativeModule('PulsePlayerGestureExclusion')
    ? requireNativeView<
        ViewProps & { onGestureInset: (event: { nativeEvent: { inset: number } }) => void }
      >('PulsePlayerGestureExclusion')
    : null;

function PlayerScreen({
  back,
  onClose,
  preview,
  ...props
}: ViewProps & {
  back: PlayerBack;
  onClose: () => void;
  preview?: PlayerPreview;
}) {
  const swipe = usePlayerDismiss(back, onClose, preview);
  return (
    <GestureDetector gesture={swipe}>
      <View {...props} onAccessibilityEscape={onClose} />
    </GestureDetector>
  );
}

export function PlayerMessage({
  back,
  onClose,
  message,
  retry,
  children,
}: {
  back: PlayerBack;
  onClose: () => void;
  message?: string;
  retry?: () => void;
  children?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  return (
    <PlayerScreen
      back={back}
      onClose={onClose}
      style={[
        styles.message,
        { backgroundColor: theme.groupedBackground, paddingBottom: insets.bottom + Spacing.two },
      ]}>
      {message ? (
        <ThemedText accessibilityRole="alert">{message}</ThemedText>
      ) : (
        <ActivityIndicator accessibilityLabel="Loading example" />
      )}
      {retry && <PrimaryButton label="Try again" onPress={retry} />}
      {children}
      <CloseButton onClose={onClose} label="Close video" testID="player.close" />
    </PlayerScreen>
  );
}

type Movie = {
  uri: string;
  beats: ExampleBeat[];
  playOnOpen?: boolean;
  onError: () => void;
  back: PlayerBack;
  controls: ReturnType<typeof usePlayerNavigation>;
};

export function Player(props: Movie) {
  return (
    <ScreenFocusProvider focused={useIsFocused()}>
      <MoviePreview {...props} />
    </ScreenFocusProvider>
  );
}

function MoviePreview({ uri, beats, playOnOpen, onError, back, controls }: Movie) {
  const { close: onClose, navigate, canAct } = controls;
  const focused = useScreenFocused();
  useStatusBarStyle(focused ? 'hidden' : null);
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const source = replySource(uri);
  const [expanded, setExpanded] = useState(false);
  const [gestureInset, setGestureInset] = useState(0);
  const thread = useAnimatedRef<View>();
  const [hasThread, setHasThread] = useState(false);
  const attachThread = useCallback(
    (view: View | null) => {
      if (view) thread(view);
      setHasThread(!!view);
    },
    [thread],
  );
  const [preparing, setPreparing] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [controlsHeight, setControlsHeight] = useState(0);
  const { rate, chooseRate } = usePlaybackRate();
  const [holding, setHolding] = useState(false);
  const player = useVideoPlayer({ uri, contentType: 'progressive' }, (p) => {
    p.timeUpdateEventInterval = 0.1;
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const track = useEvent(player, 'videoTrackChange', { videoTrack: player.videoTrack }).videoTrack;
  const loaded = useEvent(player, 'sourceLoad');
  const size = track?.size ?? loaded?.availableVideoTracks[0]?.size;
  const aspect = size?.height && size.width ? size.width / size.height : null;
  const picture = useMemo(() => {
    if (!aspect) return viewport;
    const width = Math.min(viewport.width, viewport.height * aspect);
    return { width, height: width / aspect };
  }, [viewport, aspect]);
  const { isPlaying, togglePlay } = useExportPlayback(
    player,
    preparing,
    holding ? 2 : rate,
    chooseRate,
  );
  const duration = loaded?.duration || player.duration;
  const totalMs = Number.isFinite(duration) ? Math.round(duration * 1000) : 0;
  const ready = focused && status === 'readyToPlay' && totalMs > 0 && !preparing;
  // The thread's play button requests playback once. Returning from the editor or
  // a nested reply should leave this video paused at the selected timestamp.
  const autoplay = useRef(playOnOpen);
  useEffect(() => {
    if (ready && autoplay.current) {
      autoplay.current = false;
      player.play();
    }
  }, [player, ready]);
  const layout = useMemo(
    () => ({ starts: beats.length ? beats.map((b) => b.startMs) : [0], totalMs }),
    [beats, totalMs],
  );
  const targets = useMemo(
    () => (getPlayheadSnap() ? playheadSnapTargets(layout, []) : []),
    [layout],
  );
  const timeMs = useSharedValue(0);
  const ctl = useMemo(() => movieTransport(player, timeMs, setHolding), [player, timeMs]);
  const current = usePlayheadClip(layout.starts, timeMs, beats.length > 0);
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (isPlaying) ctl.playbackStarted();
  });
  useEventListener(player, 'timeUpdate', ({ currentTime }) => ctl.update(currentTime));
  useEffect(() => {
    if (status === 'error') onError();
  }, [status, onError]);
  useLayoutEffect(() => {
    if (!focused) return;
    return () => {
      pending.current?.abort();
      ctl.pause();
    };
  }, [focused, ctl]);
  const close = useCallback(() => {
    pending.current?.abort();
    onClose();
  }, [onClose]);
  const cancelReply = () => {
    pending.current?.abort();
    pending.current = null;
    setPreparing(false);
  };
  const reply = async () => {
    if (!ready || pending.current || !canAct()) return;
    ctl.pause();
    const atMs = ctl.replyTimeMs();
    setExpanded(false);
    const controller = new AbortController();
    pending.current = controller;
    setPreparing(true);
    try {
      const draftId = await createFrameReply(uri, atMs, controller.signal);
      if (draftId && !controller.signal.aborted)
        navigate(() => router.push({ pathname: '/editor', params: { draftId, view: 'timeline' } }));
    } catch {
      if (!controller.signal.aborted)
        showToast({
          kind: 'error',
          title: 'Couldn’t prepare this frame',
          message: 'Try Reply again or choose another moment.',
        });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setPreparing(false);
      }
    }
  };
  const gestures = usePreviewGestures({
    id: source,
    enabled: ready,
    fullScreen: true,
    focused,
    canAct,
    holding,
    onPlay: ready ? togglePlay : undefined,
    ctl,
    layout,
    viewport,
    picture,
    controlsHeight,
  });
  const bottom = Math.max(insets.bottom, 12) + controlsHeight + 8;
  const exclusion = GestureExclusion && focused && (
    <GestureExclusion
      onGestureInset={({ nativeEvent }) => setGestureInset(Math.ceil(nativeEvent.inset))}
      pointerEvents="none"
      importantForAccessibility="no"
      style={StyleSheet.absoluteFill}
    />
  );
  return (
    <PlayerScreen
      back={back}
      style={styles.screen}
      preview={{
        ...gestures.zoom.overlay,
        bottom: controlsHeight ? viewport.height - bottom : 0,
        thread: hasThread ? thread : undefined,
      }}
      onClose={close}
      onLayout={({
        nativeEvent: {
          layout: { width, height },
        },
      }) => setViewport({ width, height })}>
      <PreviewSurface gestures={gestures} playing={isPlaying} beatName={beats[current]?.title}>
        <Animated.View pointerEvents="none" style={[viewport, gestures.zoom.pictureStyle]}>
          <VideoView
            player={player}
            nativeControls={false}
            allowsVideoFrameAnalysis={false}
            contentFit="contain"
            style={StyleSheet.absoluteFill}
            surfaceType="textureView"
            fullscreenOptions={{ enable: false }}
          />
        </Animated.View>
      </PreviewSurface>
      {!ready && (
        <ActivityIndicator
          color="#fff"
          size="large"
          accessibilityLabel={preparing ? 'Preparing reply' : 'Loading video'}
        />
      )}
      {preparing && (
        <View style={[styles.cancel, { bottom }]}>
          <PrimaryButton label="Cancel reply" onPress={cancelReply} />
        </View>
      )}
      <PlayerThread
        ref={attachThread}
        maxWidth={Math.min(viewport.width * 0.92, viewport.width - 2 * gestureInset)}
        gestureExclusion={exclusion}
        uri={uri}
        preparing={preparing}
        ready={ready}
        durationMs={totalMs}
        beats={beats}
        current={current}
        expanded={expanded}
        bottom={bottom}
        height={Math.max(
          48,
          Math.min(viewport.height * 0.34, viewport.height - bottom - insets.top - 56),
        )}
        onExpand={(open) => {
          if (open) ctl.pause();
          setExpanded(open);
        }}
        onSelect={(ms, openReply) => {
          const seek = () => {
            ctl.pause();
            ctl.jumpPreviewTo(ms);
            setExpanded(false);
          };
          if (openReply) {
            navigate(() => {
              seek();
              openReply();
            });
          } else if (canAct()) seek();
        }}
      />
      <FullScreenControls
        scrubberGestureExclusion={exclusion}
        ctl={ctl}
        values={{ timeMs }}
        layout={layout}
        targets={targets}
        disabled={!ready}
        onScrub={gestures.jumps.clear}
        onJump={gestures.jumps.onAction}
        onHeight={setControlsHeight}
        zoom={gestures.zoomControls}
        playing={isPlaying}
        onPlay={togglePlay}
        rate={rate}
        onRate={chooseRate}
        holding={holding}
        leadingAction={
          <CommandButton
            testID="player.close"
            icon="xmark"
            size={22}
            tintColor="#fff"
            label="Close video"
            onPress={close}
          />
        }
        action={
          <CommandButton
            testID="player.reply"
            icon="arrowshape.turn.up.left.fill"
            size={22}
            tintColor="#fff"
            label="Reply"
            accessibilityHint="Open this frame as a new draft in the editor."
            disabled={!ready}
            onPress={() => void reply()}
          />
        }
      />
    </PlayerScreen>
  );
}

const styles = StyleSheet.create({
  message: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
  },
  screen: { flex: 1, backgroundColor: '#000', justifyContent: 'center', alignItems: 'center' },
  cancel: { position: 'absolute', alignSelf: 'center' },
});
