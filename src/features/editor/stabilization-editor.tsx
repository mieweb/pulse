import {
  merge,
  probe,
  thumbnail,
  PulsePreview,
  type MergeOptions,
  type MergeClip,
} from '@mieweb/pulse-editor';
import { usePreviewTransport } from './use-preview-transport';
import { referencePoint, savedRenderCrops, stabilizationPreview } from './stabilization-preview';
import { StabilizationReferences } from './stabilization-references';
import { POINT_DIRECTIONS } from './callout-controls';
import { Icon } from '@/components/icon';
import { MaxTextScale } from '@/constants/theme';
import { useTextSizeKey } from '@/hooks/use-text-size-key';
import {
  confidenceBins,
  frameIndexAt,
  savedTrackingWindow,
  stabilizationWindow,
  UNMEASURED,
} from './stabilization-confidence';
import { randomUUID } from 'expo-crypto';
import {
  Children,
  isValidElement,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AccessibilityInfo,
  AppState,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  trackTarget,
  type ReferenceTrackingFrame,
  type TrackingFrame,
} from '../../../modules/pulse-callout-detector';
import { encodeStabilization } from '../../../modules/pulse-overlay-export';
import { cameraCrops } from '@/core/media/stabilization-camera';
import { stabilizationGeometry } from '@/core/media/stabilization-follow';
import { sceneShake, stabilizationCrops } from '@/core/media/stabilization';
import { holdMediaPaths } from '@/core/media-holds';
import { stabilizationAlgorithm, trackingSummary } from '@/core/media/stabilization-provenance';
import { storeClip } from '@/features/recorder/add-external-clip';
import { absolutize, deleteQuietly, toFileUri } from '@/utils/file-store';
import { displaySize } from '@/utils/import-normalization';
import { trackingStamp, readTrackingStamp, type TrackingDetails } from './stabilization-stamp';
import { replaceBeatPicture, saveBeatTrackingDetails } from '@/db/drafts';
import type { Segment } from '@/db/schema';
import type { EditorClip } from './use-editor-draft';

type Point = { x: number; y: number };
type Source = {
  uri: string;
  image: string;
  duration: number;
  fps: number;
  window: ReturnType<typeof stabilizationWindow>;
  savedWindow: ReturnType<typeof stabilizationWindow>;
  savedImage: string;
};
const center = { x: 0.5, y: 0.5 };
const pointButton = ({ pressed }: { pressed: boolean }) => ({
  width: 44,
  height: 44,
  borderRadius: 12,
  backgroundColor: '#303941',
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
  opacity: pressed ? 0.6 : 1,
});

function describePoint(p: Point) {
  const percent = (n: number) =>
    n.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 });
  return `${percent(p.x)} from left, ${percent(p.y)} from top`;
}

const landmarks = [
  { x: 0.2, y: 0.25 },
  { x: 0.8, y: 0.25 },
  { x: 0.2, y: 0.75 },
  { x: 0.8, y: 0.75 },
  center,
];

function PreviewPane({
  clips,
  options,
  playing,
  elapsedMs,
  onTime,
  onError,
}: {
  clips: MergeClip[];
  options: MergeOptions;
  playing: boolean;
  elapsedMs: number;
  onTime?: (ms: number) => void;
  onError: (message: string) => void;
}) {
  // The editor behind the sheet already owns the audio session.
  const { ctl, status } = usePreviewTransport(false, false);
  const durationMs = status?.ready && !status.error ? status.durationMs : 0;
  useEffect(() => () => ctl.detach(), [ctl]);
  useEffect(() => {
    if (!durationMs) return;
    // A pane opened while paused still needs an exact seek to draw its
    // first frame, even when its clock already reports zero.
    if (!playing) {
      ctl.pause();
      ctl.seekTo(elapsedMs);
      return;
    }
    // The stabilized pane drives playback. Sync the muted original when it
    // joins or drifts by more than the players' two 12 Hz reporting intervals.
    if (!onTime && Math.abs(ctl.lastMs - elapsedMs) > 170) ctl.seekTo(elapsedMs);
  }, [ctl, durationMs, playing, elapsedMs, onTime]);
  useEffect(() => {
    if (durationMs && playing) ctl.play();
  }, [ctl, durationMs, playing]);
  return (
    <PulsePreview
      style={{ flex: 1 }}
      clips={clips}
      options={options}
      onReady={ctl.onReady}
      onStatus={(next) => {
        ctl.setTotal(next.durationMs);
        ctl.onStatus(next);
        if (next.error) onError(next.error);
      }}
      onTime={(ms, running) => {
        const wasPlaying = ctl.playing;
        ctl.onTime(ms, running);
        if (!playing || !durationMs) return;
        if (running) onTime?.(Math.max(0, ms));
        else if (
          wasPlaying &&
          !ctl.seeking() &&
          ms >= durationMs - Math.max(50, 1000 / options.fps / clips[0].speed + 1)
        ) {
          ctl.seekTo(0);
          ctl.play();
          onTime?.(0);
        }
      }}
    />
  );
}

function Button({
  label,
  press,
  disabled,
  primary,
  selected,
}: {
  label: string;
  press: () => void;
  disabled?: boolean;
  primary?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      accessibilityState={{ disabled: !!disabled, selected }}
      onPress={press}
      style={({ pressed }) => ({
        padding: 10,
        paddingHorizontal: 16,
        borderRadius: 12,

        borderWidth: 1,
        borderColor: primary || selected ? '#6db4cc' : '#47525c',
        backgroundColor: pressed ? '#395769' : primary || selected ? '#24556a' : '#262e35',
        minHeight: 44,
        justifyContent: 'center',
        opacity: disabled ? 0.45 : 1,
      })}>
      <Text style={{ color: 'white', textAlign: 'center', fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

function ControlRow({ children }: { children: ReactNode }) {
  const { width, fontScale } = useWindowDimensions();
  return (
    <View style={{ flexDirection: width / fontScale < 320 ? 'column' : 'row', gap: 8 }}>
      {Children.toArray(children)
        .filter(isValidElement)
        .map((child, index) => (
          <View
            key={index}
            style={{ flexGrow: 1, flexBasis: width / fontScale < 320 ? 'auto' : 0 }}>
            {child}
          </View>
        ))}
    </View>
  );
}

export function StabilizationEditor({
  draftId,
  clip,
  segment,
  options,
  nextId,
  inline = false,
  referenceMs,
  onClose,
}: {
  draftId: string;
  clip: EditorClip;
  segment: Segment;
  options: MergeOptions;
  nextId?: string;
  inline?: boolean;
  referenceMs: number;
  onClose: () => void;
}) {
  const textSizeKey = useTextSizeKey();
  const [saved] = useState(() => {
    if (!segment.stabilizationSource || !segment.stabilization) return null;
    try {
      const recipe = JSON.parse(segment.stabilization);
      return { recipe, file: segment.stabilizationSource, render: clip.uri };
    } catch {
      return null;
    }
  });
  const [debug, setDebug] = useState(false);
  const [compare, setCompare] = useState(false);
  const [nudge, setNudge] = useState(false);
  const [dimensions, setDimensions] = useState(options);
  const [source, setSource] = useState<Source | null>(null);
  const [pickedPoint, setPoint] = useState<Point | null>(null);
  const [scene, setScene] = useState(saved?.recipe.mode === 'scene');
  const [strength, setStrength] = useState<number>(saved?.recipe.strength ?? 1);
  const [result, setResult] = useState('');
  const inspectingSaved = !!saved && result === saved.render;
  const selectedPoint = referencePoint(
    inspectingSaved ? null : pickedPoint,
    saved?.recipe.anchor,
    !inspectingSaved && source?.savedWindow.referenceMs !== source?.window.referenceMs,
  );
  const point = selectedPoint ?? center;
  const needsPoint = !scene && selectedPoint === null;
  const [more, setMore] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [showMarkers, setShowMarkers] = useState(true);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [compareReferences, setCompareReferences] = useState(false);
  const [showTemplate, setShowTemplate] = useState(false);
  const [landmark, setLandmark] = useState(0);
  const timelineWidth = useRef(1);

  const [savedDetails, setSavedDetails] = useState(() =>
    readTrackingStamp(saved?.recipe.trackingDetails),
  );
  const [analysis, setAnalysis] = useState<TrackingDetails | null>(null);
  const [stampedPreview, setStampedPreview] = useState(false);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setPlaying(false);
    });
    return () => subscription.remove();
  }, []);
  const [status, setStatus] = useState('Preparing clip…');
  const [error, setError] = useState('');
  const [lost, setLost] = useState(false);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const active = useRef<AbortController | null>(null);
  const provenance = useRef<string | null>(null);
  const cachedTrack = useRef<{
    key: string;
    tracks: ReferenceTrackingFrame[][];
    summaries: ReturnType<typeof trackingSummary>[];
    frames: readonly Readonly<TrackingFrame>[];
  } | null>(null);
  const files = useRef(new Set<string>());
  // Freeze the selected beat at entry; live draft queries may publish fresh objects during export.
  const [selection] = useState(() => ({
    target: { id: clip.id, sourceKey: clip.sourceKey },
    merge: clip.merge,
    options,
    referenceMs: saved?.recipe.sourceReferenceMs ?? referenceMs,
    sourceFile: saved?.file ?? segment.originalFilename,
    originBeatId: clip.id,
    originDraftId: draftId,
  }));
  const playback = useMemo(
    () =>
      source && result
        ? stabilizationPreview(selection.merge, source, result, dimensions, selection.options)
        : null,
    [selection, source, result, dimensions],
  );
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const owned = files.current;
    const releaseSource = holdMediaPaths([selection.sourceFile]);
    async function prepare() {
      let uri = absolutize(selection.sourceFile);
      let duration: number;
      let fps: number;
      let reference = selection.referenceMs;
      if (saved && !saved.recipe.fullSource) {
        const m: MergeClip = { ...saved.recipe.sourceEdit, uri };
        const base = await merge([m], saved.recipe.renderOptions, { signal: controller.signal });
        uri = toFileUri(base.uri);
        if (controller.signal.aborted) {
          deleteQuietly(uri);
          return;
        }
        owned.add(uri);
        duration = base.durationMs;
        fps = saved.recipe.renderOptions.fps;
        reference = saved.recipe.referenceMs;
        setDimensions(saved.recipe.renderOptions);
      } else {
        const info = await probe(uri);
        if (controller.signal.aborted) return;
        if (!info.video) throw new Error('This video could not be opened.');
        duration = info.video.durationMs || info.durationMs;
        fps = info.video.fps;
        setDimensions({ ...selection.options, ...displaySize(info.video) });
      }
      const window = stabilizationWindow(selection.merge, duration, reference);
      const savedWindow = saved ? savedTrackingWindow(saved.recipe, duration) : window;
      async function referenceImage(timeMs: number) {
        const frame = await thumbnail(uri, { timeMs, maxWidth: 720, maxHeight: 960 });
        if (controller.signal.aborted) {
          deleteQuietly(frame.uri);
          return;
        }
        owned.add(frame.uri);
        return frame.uri;
      }
      const image = await referenceImage(window.referenceMs);
      if (!image) return;
      const savedImage =
        savedWindow.referenceMs === window.referenceMs
          ? image
          : await referenceImage(savedWindow.referenceMs);
      if (!savedImage) return;
      setSource({ uri, image, savedImage, duration, window, savedWindow, fps });
      if (saved) setResult(saved.render);
      setStatus('');
    }
    void prepare()
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(String(e));
          setStatus('');
        }
      })
      .finally(() => {
        if (active.current === controller) active.current = null;
      });
    return () => {
      controller.abort();
      active.current?.abort();
      for (const uri of owned) deleteQuietly(uri);
      owned.clear();
      releaseSource();
    };
  }, [selection, saved]);
  function reset() {
    if (result && files.current.has(result)) {
      deleteQuietly(result);
      files.current.delete(result);
    }
    setCompare(false);
    setDebug(false);
    setMore(false);
    setCompareReferences(false);
    setShowTemplate(false);
    setLandmark(0);
    setAnalysis(null);
    setStampedPreview(false);

    setElapsedMs(0);
    setResult('');
    provenance.current = null;
    setLost(false);

    setPlaying(true);
    setError('');
  }
  async function preview(chosenPoint = point, inspectSaved = false) {
    if (!source || status || active.current || needsPoint) return;
    if (inspectSaved) {
      setPlaying(false);
      setError('');
    } else reset();
    const controller = new AbortController();
    active.current = controller;
    try {
      const anchor = scene ? center : chosenPoint;
      const measuredWindow = inspectSaved ? source.savedWindow : source.window;
      const key = JSON.stringify([scene ? 'scene' : chosenPoint, measuredWindow]);
      let frames = cachedTrack.current?.key === key ? cachedTrack.current.frames : undefined;
      if (!frames) {
        const tracks: { point: Point; frames: ReferenceTrackingFrame[] }[] = [];
        for (const landmark of scene ? landmarks : [chosenPoint]) {
          setStatus(
            scene
              ? `Tracking scene ${tracks.length + 1} of ${landmarks.length}…`
              : 'Tracking point…',
          );
          tracks.push({
            point: landmark,
            frames: await trackTarget(
              source.uri,
              {
                ...landmark,
                includeReferences: true,
                includeMotion: tracks.length === 0,
                ...measuredWindow,
              },
              controller.signal,
            ),
          });
        }
        frames = scene ? sceneShake(tracks, anchor) : tracks[0].frames;
        cachedTrack.current = {
          key,
          frames,
          tracks: tracks.map((t) => t.frames),
          summaries: tracks.map((t) => trackingSummary(t.point, t.frames)),
        };
      }
      if (!frames.some((f) => f[4])) throw new Error('Tracking lost. Pick a more distinct detail.');
      setLost(frames.some((f) => !f[4]));
      const details = {
        frames,
        tracks: cachedTrack.current!.tracks,
        bins: confidenceBins(frames, { ...selection.merge, ...source.window }, 64, measuredWindow),
      };
      if (inspectSaved) {
        setAnalysis({ ...details, crops: savedRenderCrops(frames, segment.stabilization) });
        setDebug(true);
        setCompareReferences(true);
        return;
      }
      const camera = details.tracks[0];
      const crops =
        !scene || camera.some((f) => f.motion)
          ? cameraCrops(
              frames,
              camera,
              anchor,
              strength,
              dimensions.width / dimensions.height,
              scene,
            )
          : stabilizationCrops(frames, anchor, strength);
      setStatus(inline ? 'Stabilizing beat…' : 'Rendering preview…');
      const uri = await encodeStabilization(
        source.uri,
        dimensions.width,
        dimensions.height,
        crops,
        controller.signal,
      );
      if (controller.signal.aborted) {
        deleteQuietly(uri);
        return;
      }
      const { uri: _sourceUri, ...sourceEdit } = selection.merge;
      const fullSource = !saved || !!saved.recipe.fullSource;
      provenance.current = JSON.stringify({
        schemaVersion: 1,
        algorithm: stabilizationAlgorithm,
        originBeatId: saved?.recipe.originBeatId ?? selection.originBeatId,
        originDraftId: saved?.recipe.originDraftId ?? selection.originDraftId,
        sourceEdit: fullSource ? sourceEdit : saved.recipe.sourceEdit,
        fullSource,
        renderOptions: dimensions,
        sourceReferenceMs: fullSource ? source.window.referenceMs : selection.referenceMs,
        trackingWindow: source.window,
        referenceMs: source.window.referenceMs,
        durationMs: source.duration,
        coordinateSpace: fullSource
          ? 'upright-source-video-normalized'
          : 'upright-edited-beat-normalized',
        mode: scene ? 'scene' : 'point',
        anchor,
        strength,
        zoom: 1 / crops[0].w,
        ...stabilizationGeometry(crops, dimensions.width, dimensions.height),
        landmarks: cachedTrack.current!.summaries,
        sampledFrames: frames.length,
        lockedFrames: frames.filter((f) => f[4]).length,
      });
      files.current.add(uri);
      if (inline) {
        setStatus('Saving beat…');
        await storeRender(uri, provenance.current, controller.signal, true);
        return;
      }
      setAnalysis({ ...details, crops });
      setResult(uri);
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e));
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setStatus('');
    }
  }
  async function storeRender(
    uri: string,
    recipe: string | null,
    signal: AbortSignal,
    replace: boolean,
  ) {
    const stored = await storeClip(uri, {
      replace: replace ? selection.target : undefined,
      copyEdits: segment,
      draftId,
      segmentId: randomUUID(),
      owned: false,
      provenance: recipe
        ? { stabilization: recipe, stabilizationSource: selection.sourceFile }
        : undefined,
      signal,
      anchor: nextId ? { before: nextId } : { at: 'end' },
    });
    // A committed replacement can unmount this sheet and abort the signal while
    // storeClip finishes cleanup. The commit result still needs to dismiss the picker.
    if (stored) onClose();
  }
  async function stamp() {
    if (!analysis || status) return;
    const existing = !!saved && result === saved.render;
    const original = existing ? segment.stabilization : provenance.current;
    if (!original) return;
    setError('');
    setStatus('Saving tracking details…');
    try {
      const recipe = JSON.stringify({
        ...JSON.parse(original),
        trackingDetails: trackingStamp(analysis, existing),
      });
      if (existing) {
        await saveBeatTrackingDetails(draftId, clip.id, original, recipe);
        setSavedDetails(analysis);
      } else {
        provenance.current = recipe;
        setStampedPreview(true);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setStatus('');
    }
  }
  async function save(action: 'apply' | 'copy' | 'restore') {
    if (!result || !source || status || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus('Saving beat…');
    try {
      const replace = selection.target;
      if (action === 'restore' && saved?.recipe.fullSource) {
        await replaceBeatPicture(
          draftId,
          replace,
          { id: randomUUID(), originalFilename: saved.file, thumbnail: null },
          controller.signal,
        );
        onClose();
        return;
      }
      const recipe = provenance.current ?? segment.stabilization;
      if (action !== 'restore' && !recipe) throw new Error('Preview stabilization before saving.');
      await storeRender(
        action === 'restore' ? source.uri : result,
        action === 'restore' ? null : (recipe ?? null),
        controller.signal,
        action !== 'copy',
      );
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(String(e));
        setStatus('');
      }
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  const canvas = playback ? selection.options : dimensions;
  const scale = Math.min(
    stage.width / (canvas.width * (compare ? 2 : 1)),
    stage.height / canvas.height,
  );
  const width = canvas.width * scale,
    height = canvas.height * scale;
  const move = (dx: number, dy: number) => {
    const next = {
      x: Math.min(1, Math.max(0, point.x + dx)),
      y: Math.min(1, Math.max(0, point.y + dy)),
    };
    setError('');
    setPoint(next);
    AccessibilityInfo.announceForAccessibility(describePoint(next));
  };
  const timeMs = playback?.sourceMs(elapsedMs) ?? 0;
  const measuredWindow = inspectingSaved ? source?.savedWindow : source?.window;
  const measuredNow =
    measuredWindow && timeMs >= measuredWindow.startMs && timeMs < measuredWindow.endMs;
  const frameIndex = analysis ? frameIndexAt(analysis.frames, timeMs) : 0;
  const sample = measuredNow ? analysis?.frames[frameIndex] : undefined;
  const confidenceText = !sample
    ? 'Not analyzed'
    : sample[4]
      ? Math.round(sample[3] * 100) + '% confidence'
      : 'Tracking lost';
  const selectedTrack = measuredNow ? analysis?.tracks[landmark] : undefined;
  const measured = selectedTrack?.[frameIndexAt(selectedTrack, timeMs)];
  const region = showTemplate
    ? measured?.recentReference
    : measured?.[4]
      ? { ms: measured[0], x: measured[1], y: measured[2] }
      : undefined;
  const windowMs = playback?.durationMs ?? 1;
  function seek(ms: number) {
    setPlaying(false);
    setElapsedMs(Math.max(0, Math.min(windowMs - 1, ms)));
  }
  function previewFailed(message: string) {
    setPlaying(false);
    setError(message);
  }
  if (inline) {
    const value = { text: describePoint(point) };
    return (
      <View style={[StyleSheet.absoluteFill, { backgroundColor: '#151515' }]}>
        <View
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
          onLayout={(e) => setStage(e.nativeEvent.layout)}>
          {source && width > 0 && (
            <Pressable
              disabled={!!status}
              accessibilityRole="button"
              accessibilityLabel="Choose stabilization point"
              accessibilityValue={value}
              accessibilityHint="Use the arrow buttons to move the target, or double tap to apply it."
              onAccessibilityTap={() => void preview(point)}
              onPress={(e) => {
                const { locationX, locationY } = e.nativeEvent;
                const anchor = {
                  x: Math.max(0, Math.min(1, locationX / width)),
                  y: Math.max(0, Math.min(1, locationY / height)),
                };
                setPoint(anchor);
                void preview(anchor);
              }}
              style={{ width, height }}>
              <Image source={{ uri: source.image }} style={{ width, height }} />
              <View
                pointerEvents="none"
                style={{
                  position: 'absolute',
                  left: width * point.x - 10,
                  top: height * point.y - 10,
                  width: 20,
                  height: 20,
                  borderRadius: 10,
                  borderColor: 'yellow',
                  borderWidth: 2,
                  outlineColor: '#191919',
                  outlineWidth: 1,
                }}
              />
            </Pressable>
          )}
        </View>
        <Text
          key={textSizeKey}
          accessibilityLiveRegion="polite"
          maxFontSizeMultiplier={MaxTextScale}
          style={{ textAlign: 'center', color: 'white', padding: 6 }}>
          {status || error || 'Tap a point, or use the arrows and apply.'}
        </Text>
        {!status && source ? (
          <View
            style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, paddingBottom: 6 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              onPress={onClose}
              style={pointButton}>
              <Icon name="xmark" size={19} tintColor="white" />
            </Pressable>
            {POINT_DIRECTIONS.map(({ label, icon, dx, dy }) => (
              <Pressable
                key={label}
                accessibilityRole="button"
                accessibilityLabel={'Move target ' + label.toLowerCase()}
                accessibilityValue={value}
                onPress={() => move(dx * 0.025, dy * 0.025)}
                style={pointButton}>
                <Icon name={icon} size={19} tintColor="white" />
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Apply stabilization"
              accessibilityValue={value}
              onPress={() => void preview(point)}
              style={({ pressed }) => [pointButton({ pressed }), { backgroundColor: '#24556a' }]}>
              <Icon name="checkmark" size={21} weight="semibold" tintColor="white" />
            </Pressable>
          </View>
        ) : (
          <Button label="Cancel" press={onClose} />
        )}
      </View>
    );
  }
  return (
    <Modal visible onRequestClose={onClose}>
      <SafeAreaProvider>
        <StatusBar barStyle="light-content" />
        <SafeAreaView style={{ flex: 1, backgroundColor: '#151515' }}>
          <Text
            accessibilityRole="header"
            style={{
              color: 'white',
              fontSize: 20,
              fontWeight: '600',
              paddingHorizontal: 18,
              paddingVertical: 8,
            }}>
            {saved ? 'Stabilized beat' : 'Stabilize beat'}
          </Text>
          <View
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
            onLayout={(e) => setStage(e.nativeEvent.layout)}>
            {playback ? (
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                {compare && (
                  <View style={{ width, height }}>
                    <PreviewPane
                      clips={playback.original}
                      options={selection.options}
                      elapsedMs={elapsedMs}
                      playing={playing}
                      onError={previewFailed}
                    />
                    <Text
                      style={{
                        color: 'white',
                        position: 'absolute',
                        bottom: 4,
                        left: 4,
                        backgroundColor: '#171717',
                      }}>
                      Original
                    </Text>
                  </View>
                )}
                <View style={{ width, height, overflow: 'hidden' }}>
                  <PreviewPane
                    clips={playback.stabilized}
                    options={selection.options}
                    elapsedMs={elapsedMs}
                    playing={playing}
                    onTime={setElapsedMs}
                    onError={previewFailed}
                  />
                  {compare && (
                    <Text
                      style={{
                        color: 'white',
                        position: 'absolute',
                        bottom: 4,
                        left: 4,
                        backgroundColor: '#171717',
                      }}>
                      Stabilized
                    </Text>
                  )}
                  {debug &&
                    !compare &&
                    analysis &&
                    measuredNow &&
                    showMarkers &&
                    analysis.tracks.map((track, index) => {
                      const frame = track[frameIndexAt(track, timeMs)];
                      if (!frame?.[4]) return null;
                      const crop = analysis.crops?.[frameIndex];
                      if (!crop) return null;
                      const measured = { x: frame[1], y: frame[2] };
                      const marker = playback.marker(measured, crop);
                      if (!marker) return null;
                      const { x, y } = marker;
                      return (
                        <View
                          key={index}
                          pointerEvents="none"
                          accessible={false}
                          style={{
                            position: 'absolute',
                            left: x * width - 9,
                            top: y * height - 9,
                            width: 18,
                            height: 18,
                            borderRadius: 9,
                            borderWidth: 2,
                            borderColor: 'yellow',
                            backgroundColor: 'transparent',
                          }}
                        />
                      );
                    })}
                </View>
              </View>
            ) : (
              source &&
              width > 0 && (
                <Pressable
                  disabled={!!status || scene}
                  accessibilityLabel="Pick tracking point"
                  onPress={(e) =>
                    setPoint({
                      x: Math.max(0, Math.min(1, e.nativeEvent.locationX / width)),
                      y: Math.max(0, Math.min(1, e.nativeEvent.locationY / height)),
                    })
                  }
                  style={{ width, height }}>
                  <Image source={{ uri: source.image }} style={{ width, height }} />
                  {!scene && !needsPoint && (
                    <View
                      pointerEvents="none"
                      style={{
                        position: 'absolute',
                        left: point.x * width - 11,
                        top: point.y * height - 11,
                        width: 22,
                        height: 22,
                        borderRadius: 11,
                        borderColor: 'yellow',
                        borderWidth: 2,
                      }}
                    />
                  )}
                </Pressable>
              )
            )}
          </View>
          {result && !status && (
            <View style={{ paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#191e23' }}>
              <ControlRow>
                <Button label="Preview" selected={!debug} press={() => setDebug(false)} />
                <Button
                  label="Tracking details"
                  selected={debug}
                  press={() => {
                    if (debug) return;
                    if (!analysis && savedDetails && source && result === saved?.render) {
                      setAnalysis({
                        ...savedDetails,
                        crops: savedRenderCrops(
                          savedDetails.frames,
                          segment.stabilization,
                          saved?.recipe.trackingDetails?.recalculated === false
                            ? savedDetails.crops
                            : null,
                        ),
                        bins: confidenceBins(
                          savedDetails.frames,
                          { ...selection.merge, ...source.window },
                          64,
                          source.savedWindow,
                        ),
                      });
                    } else if (!analysis && saved) {
                      void preview(point, true);
                      return;
                    }
                    setDebug(!debug);
                    if (!debug) {
                      setPlaying(false);
                      setCompareReferences(true);
                    }
                  }}
                />
              </ControlRow>
            </View>
          )}
          <ScrollView
            style={{ flex: 1, backgroundColor: '#191e23' }}
            contentContainerStyle={{
              gap: 10,
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom: 18,
            }}>
            {!!(status || error || lost) && (
              <Text accessibilityLiveRegion="polite" style={{ color: 'white' }}>
                {status || error || (lost ? 'Tracking lost for part of this clip.' : '')}
              </Text>
            )}
            {!status && !result && source && (
              <>
                <Button
                  label={
                    scene ? 'Smooth the whole scene · Change' : 'Keep a subject steady · Change'
                  }
                  press={() => setScene(!scene)}
                />
                {!scene && (
                  <Text style={{ color: 'white' }}>
                    {needsPoint
                      ? 'The reference frame was trimmed out. Pick a new point.'
                      : 'Tap the detail you want to keep steady.'}
                  </Text>
                )}
                {needsPoint && <Button label="Use center" press={() => setPoint(center)} />}
                {!scene && (
                  <Button
                    label={nudge ? 'Hide fine adjustment' : 'Fine-tune point'}
                    press={() => setNudge(!nudge)}
                  />
                )}
                {!scene && nudge && (
                  <>
                    <ControlRow>
                      <Button label="Left" press={() => move(-0.025, 0)} />
                      <Button label="Right" press={() => move(0.025, 0)} />
                    </ControlRow>
                    <ControlRow>
                      <Button label="Up" press={() => move(0, -0.025)} />
                      <Button label="Down" press={() => move(0, 0.025)} />
                    </ControlRow>
                  </>
                )}
                <View style={{ gap: 8 }}>
                  <Text
                    accessibilityRole="adjustable"
                    accessibilityLabel="Stabilization strength"
                    accessibilityValue={{ min: 0, max: 100, now: strength * 100 }}
                    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                    onAccessibilityAction={(e) =>
                      setStrength(
                        Math.max(
                          0,
                          Math.min(
                            1,
                            strength + (e.nativeEvent.actionName === 'increment' ? 0.25 : -0.25),
                          ),
                        ),
                      )
                    }
                    style={{ color: 'white' }}>
                    Strength {strength * 100}%
                  </Text>
                  <ControlRow>
                    <Button
                      label="Gentler"
                      press={() => setStrength(Math.max(0, strength - 0.25))}
                      disabled={strength === 0}
                    />
                    <Button
                      label="Stronger"
                      press={() => setStrength(Math.min(1, strength + 0.25))}
                      disabled={strength === 1}
                    />
                  </ControlRow>
                </View>
              </>
            )}
            {result && !status && (
              <>
                {debug && saved && !savedDetails && result === saved.render && (
                  <Text style={{ color: 'white' }}>
                    Tracking recalculated from the original video
                  </Text>
                )}
                {debug && analysis && source && (
                  <View style={{ gap: 8 }}>
                    <Text style={{ color: 'white' }}>
                      {scene ? 'Scene tracking' : 'Point tracking'} · {confidenceText} ·{' '}
                      {(elapsedMs / 1000).toFixed(1)} s
                    </Text>
                    <Pressable
                      accessibilityRole="adjustable"
                      accessibilityLabel="Tracking confidence timeline"
                      accessibilityValue={{
                        text: (elapsedMs / 1000).toFixed(1) + ' seconds, ' + confidenceText,
                      }}
                      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                      onAccessibilityAction={(e) =>
                        seek(elapsedMs + (e.nativeEvent.actionName === 'increment' ? 500 : -500))
                      }
                      onPress={(e) =>
                        seek((windowMs * e.nativeEvent.locationX) / timelineWidth.current)
                      }
                      onLayout={(e) => {
                        timelineWidth.current = e.nativeEvent.layout.width;
                      }}
                      style={{ height: 44, width: '100%', justifyContent: 'center' }}>
                      <View
                        pointerEvents="none"
                        style={{
                          flexDirection: 'row',
                          height: 20,
                          alignItems: 'flex-end',
                          backgroundColor: '#343434',
                        }}>
                        {analysis.bins.map((v, i) => (
                          <View
                            key={i}
                            style={{
                              flex: 1,
                              height: v < 0 ? 20 : 3 + 17 * v,
                              backgroundColor:
                                v === UNMEASURED ? 'transparent' : v < 0 ? '#f08181' : '#79daba',
                            }}
                          />
                        ))}
                        <View
                          style={{
                            position: 'absolute',
                            left: `${Math.min(99.5, (100 * elapsedMs) / windowMs)}%`,
                            height: 23,
                            width: 2,
                            backgroundColor: 'white',
                          }}
                        />
                      </View>
                    </Pressable>
                    <ControlRow>
                      <Button label="Back 0.5 s" press={() => seek(elapsedMs - 500)} />
                      <Button label="Forward 0.5 s" press={() => seek(elapsedMs + 500)} />
                    </ControlRow>
                    <ControlRow>
                      {analysis.crops && (
                        <Button
                          label={showMarkers ? 'Hide points' : 'Show points'}
                          press={() => setShowMarkers(!showMarkers)}
                        />
                      )}
                      <Button
                        label={compareReferences ? 'Hide references' : 'Compare references'}
                        press={() => {
                          if (!compareReferences) setPlaying(false);
                          setCompareReferences(!compareReferences);
                        }}
                      />
                    </ControlRow>
                    {!analysis.crops && (
                      <Text style={{ color: 'white' }}>
                        This video has no saved framing data for point markers.
                      </Text>
                    )}
                    {compareReferences && measuredNow && (
                      <>
                        {scene && (
                          <Button
                            label={`Landmark ${landmark + 1} of ${landmarks.length} · Next`}
                            press={() => setLandmark((landmark + 1) % landmarks.length)}
                          />
                        )}
                        <StabilizationReferences
                          source={source.uri}
                          original={inspectingSaved ? source.savedImage : source.image}
                          aspect={dimensions.width / dimensions.height}
                          point={scene ? landmarks[landmark] : point}
                          key={landmark}
                          playing={playing}
                          template={showTemplate}
                          region={region}
                        />
                        <Button
                          label={showTemplate ? 'Show tracked region' : 'Inspect matcher template'}
                          press={() => setShowTemplate(!showTemplate)}
                        />
                      </>
                    )}
                    {(savedDetails && result === saved?.render) || stampedPreview ? (
                      <Text style={{ color: 'white' }}>
                        {stampedPreview
                          ? 'Tracking details included when you save this beat'
                          : 'Tracking details included in Pulse exports'}
                      </Text>
                    ) : (
                      <Button
                        label={
                          result === saved?.render
                            ? 'Save tracking details to beat'
                            : 'Include tracking details when saving'
                        }
                        press={() => void stamp()}
                      />
                    )}
                  </View>
                )}
                {!debug && (
                  <>
                    <ControlRow>
                      <Button
                        label={playing ? 'Pause preview' : 'Play preview'}
                        press={() => {
                          setPlaying(!playing);
                        }}
                      />
                      <Button
                        label={compare ? 'Close comparison' : 'Compare side by side'}
                        press={() => {
                          setCompare(!compare);
                        }}
                      />
                    </ControlRow>
                    <Button
                      primary
                      label={saved ? 'Restabilize' : 'Adjust settings'}
                      press={reset}
                    />

                    <Button
                      label={more ? 'Fewer options' : 'More options'}
                      press={() => setMore(!more)}
                    />
                    {more && (
                      <>
                        <Button label="Add as a separate beat" press={() => void save('copy')} />
                        {saved && (
                          <Button label="Remove stabilization" press={() => void save('restore')} />
                        )}
                      </>
                    )}
                  </>
                )}
                {debug && (
                  <Button
                    label={playing ? 'Pause preview' : 'Play preview'}
                    press={() => setPlaying(!playing)}
                  />
                )}
              </>
            )}
          </ScrollView>
          <View
            style={{
              flexShrink: 0,
              backgroundColor: '#151515',
              borderTopWidth: StyleSheet.hairlineWidth,
              borderColor: '#52606c',
              paddingHorizontal: 16,
              paddingTop: 8,
              paddingBottom: 10,
            }}>
            <ControlRow>
              <Button label={status ? 'Cancel' : 'Close'} press={onClose} />
              {!status && !result && source && (
                <Button
                  primary
                  disabled={needsPoint}
                  label="Preview stabilization"
                  press={() => void preview()}
                />
              )}
              {result && result !== saved?.render && !status && analysis && (
                <Button primary label="Apply to this beat" press={() => void save('apply')} />
              )}
            </ControlRow>
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
