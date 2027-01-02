import { useEffect, useMemo, useRef, useState } from 'react';
import { Dimensions, Platform, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { Icon } from '@/components/icon';
import { Accent, SystemColors } from '@/constants/theme';
import { useTheme, useThemeMode } from '@/hooks/use-theme';
import { EaseOut } from '@/constants/motion';
import { haptics } from '@/utils/haptics';
import { sourceAtTime } from '@/utils/segment-window';
import type { VoiceoverTake } from '@/db/schema';
import { voiceoverParts, type VoiceoverPart } from '@/core/media/voiceover-placement';

import {
  ClipTile,
  TILE_GAP,
  TILE_HEIGHT,
  TILE_RADIUS,
  WAVE_TOP,
  type TilePalette,
} from './clip-tile';
import { lastFrameAt } from './clip-split';
import type { EditorPresence } from './presence';
import { RulerPresence } from './presence-markers';
import {
  anyFrame,
  frameStep,
  frameTimes,
  framesOf,
  nearHeldFrameMs,
  tileWidth,
  useFrames,
  type FrameWant,
} from './filmstrip';
import { TimelineCanvas, useCovers, type CanvasCaption, type CanvasClip } from './timeline-canvas';
import {
  CAP_GRIP,
  clamp,
  clipIndexAt,
  DP_PER_MS,
  WARNING_TARGET,
  MAX_DP_PER_MS,
  minDpPerMs,
  snapPlayhead,
  snapToFrame,
  trimPreviewTarget,
  trimSourceBounds,
  type TimelineLayout,
  type ZoomRequest,
} from './timeline-geometry';
import type { TutorCue } from './beat-badge';
import type { EditorClip } from './use-editor-draft';
import { hitSpeaker, speakerInset, type ClipAudio } from './track-audio';
import { TimelineSpeaker } from './timeline-speaker';
import { usePlayheadScroll } from './use-playhead-scroll';
import { Mode, type PlayheadValues } from './use-preview-transport';
import type { Peaks } from './use-waveforms';
import { takeDuration } from '@/core/media/voiceover-timing';
import { voiceoverHit, voiceoverWidth } from './voiceover-lane';
import { voiceoverTakeName } from './voiceover-take-name';
import { calloutLaneTime, REVIEW_MARKER_WIDTH, type TimelineCallout } from './callout-timing';

/** The time ruler, above the clips. */
export const RULER_HEIGHT = 16;
export const CALLOUT_LANE_HEIGHT = 28;
/** Space below the captions lane. */
const STRIP_PAD = 8;
/** The captions lane, under the clips. */
const LANE_GAP = 4;
const LANE_HEIGHT = 22;
const LANE_TOP = TILE_HEIGHT + LANE_GAP;
const VOICEOVER_TOP = LANE_TOP + LANE_HEIGHT + 4;
const VOICEOVER_HEIGHT = 24;
/** Relative to the top of the video tiles, like the narration blocks below. */
const VOICEOVER_LANE_CENTER = VOICEOVER_TOP + VOICEOVER_HEIGHT / 2;
/** The take's name grows with the text size only this far: the 24 pt bar doesn't grow, so a larger
 * name was cut at its foot (#375). Its full name is its accessibility label (as the recorder's thumb
 * labels stay their size). */
const VOICEOVER_LABEL_SCALE = 1.3;
export const STRIP_HEIGHT = RULER_HEIGHT + LANE_TOP + LANE_HEIGHT + STRIP_PAD;
export function timelineStripHeight(calloutLaneHeight: number, showVoiceovers = false) {
  return STRIP_HEIGHT + calloutLaneHeight + (showVoiceovers ? 30 : 0);
}
/** How far a pinch moves the scale before the strip re-renders for it (asks for the frames and
 * the scroll width of the new scale): a factor of √2, so the frame step (a power of two) is never
 * more than one level behind; the canvas follows the live scale in between. */
const ZOOM_LEVELS_PER_DOUBLING = 2;
/** How long after a pinch the scroll view's moves still count as the pinch's (its fingers lifting
 * one after the other, their momentum). */
const PINCH_SETTLE_MS = 400;
/** Android can report momentum end while a second fling is still moving. A corrective
 * scrollTo aborts that fling, so wait for three UI ticks at the same native offset. */
const COAST_SETTLE_FRAMES = 3;

/** Which step of ZOOM_LEVELS_PER_DOUBLING a scale is on. */
function zoomLevel(dpPerMs: number): number {
  'worklet';
  return Math.floor(Math.log2(dpPerMs) * ZOOM_LEVELS_PER_DOUBLING);
}
const GRIP_WIDTH = 16;
/** Extra touch area around each trim grip. */
const GRIP_SLOP = 10;
const FRAME_BAR = 3;

/** The scale a pinch left the timeline at (dp per ms), kept while switching views; and the last
 * zoom request applied (a strip mounted again doesn't replay it over a pinch). */
let keptZoom = DP_PER_MS;
let appliedZoomSeq = 0;
/** Back to the usual scale (an editor opening). */
export function resetTimelineZoom() {
  keptZoom = DP_PER_MS;
  appliedZoomSeq = 0;
}

/** Each clip's [start, length] in timeline ms, flattened (the tiles' layout). */
function slotsOf(layout: TimelineLayout): number[] {
  const g: number[] = [];
  const n = layout.starts.length;
  for (let i = 0; i < n; i++) {
    const end = i + 1 < n ? layout.starts[i + 1] : layout.totalMs;
    g.push(layout.starts[i], end - layout.starts[i]);
  }
  return g;
}

/** The selected clip, as its trim handles need it. All times in ms. */
export type TrimInfo = {
  /** The clip's source window and source length. */
  startMs: number;
  endMs: number;
  sourceMs: number;
  /** Durable split boundaries; a handle cannot reveal frames from the sibling half. */
  sourceStartMs?: number;
  sourceEndMs?: number;
  speed: number;
  /** Where the clip starts on the timeline. */
  slotStartMs: number;
  /** One source frame. */
  frameMs: number;
};

/** 1 = the left (in) handle, 2 = the right (out) handle. */
export type TrimSide = 1 | 2;

/** The selected word's box and how far its grips may go (timeline ms): the start within
 * lo0 … hi0, the end within lo1 … hi1 (each grip moves only this word). */
export type CaptionDrag = {
  box: { t0: number; t1: number };
  lo0: number;
  hi0: number;
  lo1: number;
  hi1: number;
};

type Props = {
  presence?: EditorPresence;
  clips: EditorClip[];
  audioFor: (clip: EditorClip) => ClipAudio;
  audioDisabled: boolean;
  onClipMute: (clip: EditorClip) => void;
  onTakeMute: (id: string) => void;
  tutorCues?: ReadonlyMap<string, TutorCue>;
  onWarning: () => void;
  beatTitles: ReadonlyMap<string, string | null>;
  frameMs: readonly number[];
  canvasFrameMs: number;
  covers: ReadonlyMap<string, string | null>;
  peaks: ReadonlyMap<string, Peaks | null>;
  layout: TimelineLayout;
  snapTargets: readonly number[];
  selected: number;
  trim: TrimInfo | null;
  values: PlayheadValues;
  /** The draft's captions, drawn on a lane under the clips. */
  captions: readonly CanvasCaption[];
  showCallouts: boolean;
  callouts: readonly TimelineCallout[];
  selectedCalloutId: string | null;
  onCalloutTap: (id: string, ms: number) => void;
  voiceovers?: readonly VoiceoverTake[];
  showVoiceovers?: boolean;
  selectedVoiceoverId?: string;
  /** Open narration controls at a tapped take's timeline position. */
  onVoiceoverTap?: (ms: number, takeId: string) => void;
  voiceoversDisabled?: boolean;
  /** The selected caption (index in `captions`), or -1; its selected word, or -1. */
  captionSelected: number;
  captionWord: number;
  /** What the selection's grips may do (null: nothing selected). */
  captionDrag: CaptionDrag | null;
  /** A tap on the captions lane at timeline `ms`, at the scale it was made at (dp per ms). */
  onCaptionTap: (ms: number, dpPerMs: number) => void;
  /** A selected word's grip was picked up. */
  onCaptionDragStart: () => void;
  /** It was let go: `side` 1 the word's start, 2 its end, at timeline `ms`. */
  onCaptionDragEnd: (side: number, ms: number) => void;
  /** Zoom to an editing scale (`captionZoom`, `clipZoom`): to `target`, unless the strip is
   * already within min … max. A new `seq` asks again. */
  zoomTo?: (ZoomRequest & { seq: number }) | null;
  /** The scrub started (pause, approximate seeks). */
  onDragStart: () => void;
  /** A scrub (and its fling) ended at `ms`. */
  onScrubEnd: (ms: number) => void;
  /** A tap at timeline `ms` (outside the timeline: below 0 or past the end). */
  onTap?: (ms: number) => void;
  onTrimStart: (side: TrimSide) => void;
  /** A handle was let go at source `ms` (snapped). Returns the clip's new place on the strip. */
  onTrimEnd: (side: TrimSide, ms: number) => { leftMs: number; lengthMs: number };
};

/**
 * The timeline: clips laid out at a scale under a fixed centre playhead, a time ruler above them
 * and the draft's captions on a lane below. A native scroll view scrubs and flings it (time lives
 * in `values.timeMs` on the UI thread), a pinch zooms it about the playhead, and a tap selects the
 * clip or the caption word under the finger. The Skia canvas draws the ruler, filmstrip, waveforms
 * and caption lane from the live time and scale every frame; views over it hold the clips'
 * outlines, the selected clip's frame with trim grips, and the selected word's grips.
 */
export function TimelineStrip(props: Props) {
  const { clips, covers, peaks, layout, selected, trim, values, captions, captionSelected } = props;
  const { captionWord, captionDrag, snapTargets } = props;
  const laneHeight = props.showCallouts ? CALLOUT_LANE_HEIGHT : 0;
  const tilesTop = RULER_HEIGHT + laneHeight;
  const stripHeight = timelineStripHeight(laneHeight, props.showVoiceovers);
  const calloutLane = useSharedValue(laneHeight);
  useEffect(() => {
    calloutLane.set(laneHeight);
  }, [laneHeight, calloutLane]);
  const { timeMs, totalMs, mode, trimTarget } = values;

  // The strip spans the screen: start centred before the first layout (no frame off-centre).
  const half = useSharedValue(Dimensions.get('window').width / 2);
  // The strip scrolls with the platform's own scroll view (UIScrollView on iOS), so a drag and a
  // fling feel native: an invisible one under the drawing, whose offset is the playhead's time ×
  // the scale. `user`: a finger (or its fling) is moving it, so time follows it; otherwise it
  // follows time (playback, a seek). `pinching`: a pinch owns the scale, and the scroll view's
  // offset is ignored until it's set again at the end. `stopped`: this touch stopped a fling.
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const user = useSharedValue(false);
  const pinching = useSharedValue(false);
  const stopped = useSharedValue(false);
  // Where the scroll view is (its last reported offset), and a move made from code in progress
  // (its scroll and momentum events, sent at once, aren't a finger's).
  const offsetNow = useSharedValue(0);
  const moving = useSharedValue(false);
  const android = Platform.OS === 'android';
  const settleFrames = useSharedValue(0);
  // The selected word's grips: what they may do, which one is held (1 start, 2 end) and where it
  // is (ms), all on the UI thread.
  const capInfo = useSharedValue<CaptionDrag | null>(null);
  // `capHeld`: the grip a finger is on (it owns the drag); `capSide`: the one the drawing shows
  // moved, which stays after the release until the saved captions arrive.
  const capHeld = useSharedValue(0);
  const capSide = useSharedValue(0);
  const capValue = useSharedValue(0);
  const capSnapped = useSharedValue(false);
  const pinchEndedAt = useSharedValue(0);
  // An auto-zoom (`zoomTo`) easing: like a pinch, the scroll view's offset is ignored meanwhile.
  const zooming = useSharedValue(false);
  const side = useSharedValue(0);
  const delta = useSharedValue(0);
  const trimSrc = useSharedValue(0);
  const atLimit = useSharedValue(false);
  const frameLeft = useSharedValue(0);
  const frameWidth = useSharedValue(0);
  // The scale: live on the UI thread (`zoomNow`, what a pinch moves and the canvas draws at), and
  // React's (`zoom`, updated every √2 of a pinch and at its end): the frames asked for, the page
  // they're asked for around and the scroll view's width.
  const [zoom, setZoom] = useState(() => keptZoom);
  const zoomNow = useSharedValue(keptZoom);
  const pinchFrom = useSharedValue(keptZoom);
  const lastLevel = useSharedValue(0);
  // Every clip's [start, length] (ms) on the UI thread, and which one a trim is resizing: tiles
  // draw from these, so a trim moves them live and its release lands in one frame.
  const slots = useSharedValue<number[]>(slotsOf(layout));
  const sel = useSharedValue(selected);
  const [motion] = useState(() => ({ slots, sel, side, delta, zoom: zoomNow }));
  const [trimming, setTrimming] = useState(-1);
  const scheme = useThemeMode();
  const theme = useTheme();
  // One object while the theme stays (the tiles are memoized on it).
  const palette = useMemo<TilePalette>(
    () => ({
      tile: SystemColors.gray5[scheme],
      film: SystemColors.gray4[scheme],
      wave: SystemColors.gray6[scheme],
      line: theme.warning,
      dim: theme.textSecondary,
    }),
    [scheme, theme],
  );
  const trimInfo = useSharedValue<TrimInfo | null>(null);
  // The window's width until the strip is laid out (it spans it), as `half` above: the playhead
  // and the drawing are in place from the first frame, not at the left edge or blank until layout.
  const [width, setWidth] = useState(() => Dimensions.get('window').width);

  // The gestures are built once; their JS callbacks reach the current props through this.
  const voiceoverBars = useMemo(
    () =>
      (props.voiceovers ?? []).flatMap((take) =>
        voiceoverParts(take).map((part, index) => ({ ...part, take, index })),
      ),
    [props.voiceovers],
  );
  const latest = useRef({ ...props, voiceoverBars });
  useEffect(() => {
    latest.current = { ...props, voiceoverBars };
  });
  /** The drawn drag ends, unless a finger has picked a grip up again meanwhile. */
  const clearCapSide = () =>
    scheduleOnUI(() => {
      'worklet';
      if (capHeld.get() === 0) capSide.set(0);
    });
  const [handlers] = useState(() => ({
    dragStart: () => latest.current.onDragStart(),
    scrubEnd: (ms: number) => latest.current.onScrubEnd(ms),
    tap: (ms: number) => latest.current.onTap?.(ms),
    warning: () => latest.current.onWarning(),
    captionTap: (ms: number, z: number) => latest.current.onCaptionTap(ms, z),
    calloutTap: (ms: number, zoom: number) => {
      const props = latest.current;
      const hits = props.callouts.flatMap((a) => {
        const at = calloutLaneTime(a, ms, zoom);
        return at === undefined ? [] : [{ id: a.id, at }];
      });
      if (hits.length) {
        const i = hits.findIndex((a) => a.id === props.selectedCalloutId);
        const hit = hits[(i + 1) % hits.length];
        props.onCalloutTap(hit.id, hit.at);
      }
    },
    clipMute: (id: string) => {
      const current = latest.current;
      const clip = current.clips.find((c) => c.id === id);
      if (clip && !current.audioDisabled) current.onClipMute(clip);
    },
    // Route stationary taps here so swiping or pinching over a warning or
    // speaker still scrubs or zooms. Use the scale at the instant of the tap.
    tileTap: (ms: number, y: number, z: number, playhead: number) => {
      const current = latest.current;
      const { starts, totalMs } = current.layout;
      const i = clipIndexAt(starts, ms);
      const clip = current.clips[i];
      const start = starts[i];
      const width = ((starts[i + 1] ?? totalMs) - start) * z - TILE_GAP;
      const x = (ms - start) * z;
      if (clip && y < WAVE_TOP && current.tutorCues?.get(clip.id)?.warning) {
        // Keep the lower picture selectable when zoomed out to a narrow tile.
        const height = width < WARNING_TARGET * 2 ? 24 : WARNING_TARGET;
        if (x >= 0 && x < Math.min(width, WARNING_TARGET) && y < height) {
          current.onWarning();
          return;
        }
      }
      if (
        clip &&
        y >= WAVE_TOP &&
        current.audioFor(clip) !== 'missing' &&
        hitSpeaker(x, (playhead - start) * z, width, false)
      ) {
        if (!current.audioDisabled) current.onClipMute(clip);
      } else current.onTap?.(ms);
    },
    voiceoverTap: (ms: number, z: number, playhead: number) => {
      const current = latest.current;
      if (!current.showVoiceovers || current.voiceoversDisabled) return;
      const hit = voiceoverHit(current.voiceoverBars, ms, z);
      if (!hit) return;
      const bar = current.voiceoverBars[hit.index];
      const width = voiceoverWidth(takeDuration(bar), z);
      if (hitSpeaker((ms - bar.startMs) * z, (playhead - bar.startMs) * z, width, true)) {
        if (!current.audioDisabled) current.onTakeMute(bar.take.id);
      } else current.onVoiceoverTap?.(hit.timeMs, bar.take.id);
    },
    capStart: () => {
      haptics.pickUp();
      latest.current.onCaptionDragStart();
    },
    capEnd: (side: number, ms: number) => {
      latest.current.onCaptionDragEnd(side, ms);
      // The drag stays drawn until the saved captions arrive (`capKey` changes), or this long if
      // nothing changed.
      setTimeout(clearCapSide, 700);
    },
    capSnap: () => haptics.tap(),
    trimStart: (s: TrimSide) => {
      setTrimming(latest.current.selected);
      latest.current.onTrimStart(s);
    },
    trimEnd: (s: TrimSide, ms: number) => {
      const i = latest.current.selected;
      const next = latest.current.onTrimEnd(s, ms);
      const left = next.leftMs;
      const w = next.lengthMs;
      // The clips' new places (the trimmed one resized, the ones after it moved by the change),
      // applied with the end of the drag in one UI frame, so nothing snaps back first.
      const g = slotsOf(latest.current.layout);
      const shift = w - (g[i * 2 + 1] ?? w);
      g[i * 2] = left;
      g[i * 2 + 1] = w;
      for (let k = i + 1; k < g.length / 2; k++) g[k * 2] += shift;
      setTrimming(-1);
      scheduleOnUI(() => {
        'worklet';
        slots.set(g);
        frameLeft.set(left);
        frameWidth.set(w);
        delta.set(0);
        side.set(0);
      });
    },
    limit: () => haptics.drop(),
    redraw: (z: number) => setZoom(z),
    zoomed: (z: number) => {
      setZoom(z);
      keptZoom = z;
    },
  }));

  // The selected clip's frame follows the layout, except mid-trim (the drag owns it then). In ms.
  const selLeft = selected >= 0 ? (layout.starts[selected] ?? 0) : 0;
  const selWidth =
    selected >= 0
      ? (selected + 1 < layout.starts.length ? layout.starts[selected + 1] : layout.totalMs) -
        (layout.starts[selected] ?? 0)
      : 0;
  useEffect(() => {
    trimInfo.set(trim);
    const g = slotsOf(layout);
    scheduleOnUI(() => {
      'worklet';
      if (side.get() !== 0) return;
      slots.set(g);
      sel.set(selected);
      frameLeft.set(selLeft);
      frameWidth.set(selWidth);
    });
  }, [
    trim,
    layout,
    selected,
    selLeft,
    selWidth,
    trimInfo,
    side,
    slots,
    sel,
    frameLeft,
    frameWidth,
  ]);

  const {
    dragStart,
    scrubEnd,
    tap: tapAt,
    tileTap,
    captionTap,
    calloutTap,
    voiceoverTap,
    trimStart,
    trimEnd,
    limit,
    redraw,
    zoomed,
    capStart,
    capEnd,
    capSnap,
  } = handlers;

  // The selection's limits on the UI thread; a new selection (or the saved result of a drag)
  // ends the drawn drag.
  const capKey = captionDrag
    ? `${captionSelected}:${captionWord}:${captionDrag.box.t0}:${captionDrag.box.t1}`
    : '';
  useEffect(() => {
    capInfo.set(captionDrag);
    clearCapSide();
    // `capKey` is what decides; `captionDrag` is read for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capKey, capInfo]);
  // The selection's touch areas: the box (or word) with a grip each side, following a drag.
  const capFrame = useAnimatedStyle(() => {
    const info = capInfo.get();
    if (!info) return { left: 0, width: 0 };
    const z = zoomNow.get();
    const s = capSide.get();
    const v = capValue.get();
    let a = info.box.t0;
    let b = info.box.t1;
    if (s === 1) a = v;
    else if (s === 2) b = v;
    return { left: a * z - CAP_GRIP, width: Math.max(1, (b - a) * z) + CAP_GRIP * 2 };
  });

  // Switched away mid-scroll (or mid-fling), or with a trim or caption grip held: end it as a
  // release would (the grip's release never arrives once its view is gone), so the preview leaves
  // scrubbing and the editor leaves trimming (the trim or the word's edge as far as it got).
  useEffect(
    () => () => {
      // Switched away mid-pinch: the scale it reached is kept (its end, which keeps it, won't come).
      if (pinching.get()) keptZoom = zoomNow.get();
      scheduleOnUI(() => {
        'worklet';
        if (user.get()) {
          user.set(false);
          mode.set(Mode.idle);
          scheduleOnRN(scrubEnd, timeMs.get());
          return;
        }
        if (mode.get() !== Mode.trim) return;
        mode.set(Mode.idle);
        const held = capHeld.get();
        if (held) {
          capHeld.set(0);
          scheduleOnRN(capEnd, held, capValue.get());
        } else if (side.get()) {
          scheduleOnRN(trimEnd, side.get() as TrimSide, trimSrc.get());
        }
      });
    },
    [
      user,
      mode,
      timeMs,
      scrubEnd,
      capHeld,
      capValue,
      capEnd,
      side,
      trimSrc,
      trimEnd,
      pinching,
      zoomNow,
    ],
  );

  const finish = () => {
    'worklet';
    if (!user.get()) return;
    settleFrames.set(0);
    user.set(false);
    mode.set(Mode.idle);
    scheduleOnRN(scrubEnd, timeMs.get());
  };
  const waitForRest = () => {
    'worklet';
    if (user.get()) settleFrames.set(COAST_SETTLE_FRAMES);
  };

  // The scroll view sits under the playhead whenever nothing else moves it (a finger or its fling
  // drives the time then; a pinch or an auto-zoom drives the scale). One loop on the UI thread keeps
  // it there, scrolling only when the place it reports differs: after a seek, a tap, playback, a
  // trim, a zoom, a layout or content change, and when a scrollTo was dropped (one sent before the
  // view is on screen is: switching views fast left it at 0, and its offset IS the time, so the
  // next swipe would have scrubbed from the start). `moving` marks its own moves for the handlers.
  useFrameCallback(() => {
    // A frame capture can end a fling before the native momentum-end event.
    if (user.get() && mode.get() === Mode.idle) user.set(false);
    if (user.get()) {
      const remaining = settleFrames.get();
      if (remaining === 1) finish();
      else if (remaining > 1) settleFrames.set(remaining - 1);
      return;
    }
    if (pinching.get() || zooming.get()) return;
    const x = timeMs.get() * zoomNow.get();
    if (Math.abs(x - offsetNow.get()) < 0.5) return;
    moving.set(true);
    scrollTo(scrollRef, x, 0, false);
    moving.set(false);
  });
  /** A pinch (or an auto-zoom) is on, or just ended: the scroll view's moves are the pinch's
   * fingers (or what's left of their momentum), not a scroll. */
  const pinchy = () => {
    'worklet';
    return pinching.get() || zooming.get() || Date.now() - pinchEndedAt.get() < PINCH_SETTLE_MS;
  };
  const begin = () => {
    'worklet';
    settleFrames.set(0); // A re-grab continues the same scrub and cancels any pending end.
    if (user.get() || mode.get() === Mode.trim || pinchy()) return;
    user.set(true);
    mode.set(Mode.scrub);
    scheduleOnRN(dragStart);
  };
  const move = (x: number) => {
    'worklet';
    if (settleFrames.get() > 0 && offsetNow.get() !== x) waitForRest();
    offsetNow.set(x);
    if (!user.get() || mode.get() !== Mode.scrub || moving.get() || pinchy()) return;
    const scale = zoomNow.get();
    const total = totalMs.get();
    const raw = clamp(x / scale, 0, total);
    timeMs.set(Math.min(total, snapPlayhead(raw, scale, snapTargets)));
  };
  const onScroll = usePlayheadScroll(begin, move, finish, android ? waitForRest : finish);

  const [gestures] = useState(() => {
    // The scroll view, as a gesture the others can run alongside.
    const native = Gesture.Native();

    const tap = Gesture.Tap()
      .maxDistance(10)
      .onBegin(() => {
        // A touch on a moving strip stops it (the scroll view does), and does only that.
        stopped.set(user.get());
        if (settleFrames.get() > 0) waitForRest();
      })
      .onEnd((e, success) => {
        if (!success) return;
        if (stopped.get()) {
          // Android can cancel its pending momentum-end event when a tap stops the fling.
          if (android) waitForRest();
          return;
        }
        if (mode.get() !== Mode.idle) return;
        const ms = timeMs.get() + (e.x - half.get()) / zoomNow.get();
        const y = e.y - RULER_HEIGHT - calloutLane.get();
        if (y < 0 && y >= -calloutLane.get()) {
          scheduleOnRN(calloutTap, ms, zoomNow.get());
          return;
        }
        // Narration stays on the scroll view's gesture surface: a drag still scrubs and a
        // pinch still zooms. Stationary taps distinguish the speaker from the take name.
        if (y >= VOICEOVER_TOP && y < VOICEOVER_TOP + VOICEOVER_HEIGHT) {
          scheduleOnRN(voiceoverTap, ms, zoomNow.get(), timeMs.get());
          return;
        }
        // The captions lane (with a little slack into the gap above it).
        if (y >= LANE_TOP - LANE_GAP && y <= LANE_TOP + LANE_HEIGHT + 4) {
          scheduleOnRN(captionTap, ms, zoomNow.get());
          return;
        }
        // The ruler, and below the lane, are off-clip space (-1 lets a selection go).
        if (y < 0 || y > TILE_HEIGHT) {
          scheduleOnRN(tapAt, -1);
          return;
        }
        scheduleOnRN(tileTap, ms, y, zoomNow.get(), timeMs.get());
      });

    const grip = (s: TrimSide) =>
      Gesture.Pan()
        .hitSlop({ left: GRIP_SLOP, right: GRIP_SLOP, top: 6, bottom: 6 })
        // A clip that can't be trimmed (a legacy baked one, or its frame rate not known yet):
        // the touch goes to the scroll view and the tap instead.
        .onTouchesDown((_e, manager) => {
          if (!trimInfo.get()) manager.fail();
        })
        .onStart(() => {
          const info = trimInfo.get();
          if (!info) return;
          finish(); // A grip can be picked up over a still-coasting strip.
          side.set(s);
          delta.set(0);
          atLimit.set(false);
          trimSrc.set(s === 1 ? info.startMs : info.endMs);
          trimTarget.set(trimPreviewTarget(info, s, s === 1 ? info.startMs : info.endMs));
          mode.set(Mode.trim);
          scheduleOnRN(trimStart, s);
        })
        .onUpdate((e) => {
          const info = trimInfo.get();
          if (!info || side.get() !== s) return;
          const base = s === 1 ? info.startMs : info.endMs;
          // The shortest-clip limits sit on frames, so a handle stopped there leaves a frame edge.
          const { lo, hi } = trimSourceBounds(info, s);
          const raw = clamp(base + (e.translationX / zoomNow.get()) * info.speed, lo, hi);
          const src = clamp(snapToFrame(raw, info.frameMs), lo, hi);
          const limited = src <= lo || src >= hi;
          if (limited && !atLimit.get()) scheduleOnRN(limit);
          atLimit.set(limited);
          trimSrc.set(src);
          delta.set((src - base) / info.speed);
          // The preview plays this half's base window while trimming it.
          trimTarget.set(trimPreviewTarget(info, s, src));
        })
        .onFinalize(() => {
          if (side.get() !== s || mode.get() !== Mode.trim) return;
          mode.set(Mode.idle);
          scheduleOnRN(trimEnd, s, trimSrc.get());
        });

    // Two fingers zoom around the playhead (it stays put, the timeline stretches or shrinks
    // about it): from the whole draft fitting the strip to MAX_DP_PER_MS.
    const pinch = Gesture.Pinch()
      .onStart(() => {
        // A scroll the fingers had started ends where it is: from here they zoom.
        finish();
        pinching.set(true);
        pinchFrom.set(zoomNow.get());
        lastLevel.set(zoomLevel(zoomNow.get()));
      })
      .onUpdate((e) => {
        const lo = minDpPerMs(totalMs.get(), half.get() * 2);
        const z = clamp(pinchFrom.get() * e.scale, lo, MAX_DP_PER_MS);
        zoomNow.set(z);
        const level = zoomLevel(z);
        if (level !== lastLevel.get()) {
          lastLevel.set(level);
          scheduleOnRN(redraw, z);
        }
      })
      // Only an active pinch needs settling. On Android a one-finger fling also
      // finalizes the failed pinch recognizer as the finger lifts.
      .onEnd(() => {
        scheduleOnRN(zoomed, zoomNow.get());
        pinchEndedAt.set(Date.now());
        pinching.set(false);
      });

    // The selected caption's grips: an edge within its limits, snapping to the playhead.
    const capGrip = (side: 1 | 2) =>
      Gesture.Pan()
        .hitSlop({ left: 12, right: 12, top: 8, bottom: 8 })
        .onStart(() => {
          const info = capInfo.get();
          if (!info) return;
          finish();
          capHeld.set(side);
          capSide.set(side);
          capSnapped.set(false);
          capValue.set(side === 1 ? info.box.t0 : info.box.t1);
          trimTarget.set(capValue.get());
          mode.set(Mode.trim);
          scheduleOnRN(capStart);
        })
        .onUpdate((e) => {
          const info = capInfo.get();
          if (!info || capHeld.get() !== side) return;
          const z = zoomNow.get();
          const base = side === 1 ? info.box.t0 : info.box.t1;
          const lo = side === 1 ? info.lo0 : info.lo1;
          const hi = side === 1 ? info.hi0 : info.hi1;
          let v = clamp(base + e.translationX / z, lo, hi);
          const t = timeMs.get();
          const snap = Math.abs(v - t) * z < 8 && t >= lo && t <= hi;
          if (snap) v = t;
          if (snap && !capSnapped.get()) scheduleOnRN(capSnap);
          capSnapped.set(snap);
          capValue.set(v);
          trimTarget.set(v);
        })
        .onFinalize(() => {
          if (capHeld.get() !== side || mode.get() !== Mode.trim) return;
          capHeld.set(0);
          mode.set(Mode.idle);
          scheduleOnRN(capEnd, side, capValue.get());
        });
    const capLeft = capGrip(1);
    const capRight = capGrip(2);

    const left = grip(1);
    const right = grip(2);
    for (const g of [left, right, capLeft, capRight]) {
      g.blocksExternalGesture(native, tap, pinch);
    }
    pinch.simultaneousWithExternalGesture(native);
    tap.simultaneousWithExternalGesture(native);
    return { strip: Gesture.Race(pinch, tap), native, left, right, capLeft, capRight };
  });

  // Frames are asked for within about a screen of the playhead: the page (its start, ms) changes
  // once per strip width of travel.
  const [pageStart, setPageStart] = useState(0);
  const pageMs = Math.max(1, width) / zoom;
  useAnimatedReaction(
    () => Math.floor(timeMs.get() / pageMs) * pageMs,
    (p, prev) => {
      if (p !== prev) scheduleOnRN(setPageStart, p);
    },
    [pageMs],
  );
  const nearFrom = pageStart - pageMs;
  const nearTo = pageStart + 2 * pageMs;

  // A caption or a clip to edit: zoom to its scale, about the playhead (as a pinch does), unless
  // the current one already suits. The scroll view's offset is ignored meanwhile, and set again
  // at the end (the same as after a pinch).
  const zoomSeq = props.zoomTo?.seq ?? 0;
  useEffect(() => {
    const req = latest.current.zoomTo;
    if (!req || req.seq <= appliedZoomSeq) return;
    appliedZoomSeq = req.seq;
    const z0 = zoomNow.get();
    if (z0 >= req.min && z0 <= req.max) return;
    const z = req.target;
    if (req.instant) {
      // The scroll view is placed again when its content takes the new width.
      zoomNow.set(z);
      zoomed(z);
      return;
    }
    // Ended either way: done, or taken over by a pinch (which owns the scale from there). The
    // scale it goes to is kept now: a strip shown again before it lands starts there.
    keptZoom = z;
    zooming.set(true);
    zoomNow.set(
      withTiming(z, { duration: 250, easing: EaseOut }, (finished) => {
        zooming.set(false);
        if (!finished) return;
        pinchEndedAt.set(Date.now());
        scheduleOnRN(zoomed, z);
      }),
    );
    // `zoomSeq` is what asks; the request is read from `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomSeq]);

  const content = useAnimatedStyle(() => ({
    transform: [{ translateX: half.get() - timeMs.get() * zoomNow.get() }],
  }));
  // Each grip's chevron says which way its edge can go: inward while the edge is at the source's
  // own start or end (nothing hidden beyond it), outward once it's trimmed (footage to bring
  // back). Follows the drag live.
  const leftTrimmed = useDerivedValue(() => {
    const info = trimInfo.get();
    if (!info) return false;
    const start = side.get() === 1 ? trimSrc.get() : info.startMs;
    return start > (info.sourceStartMs ?? 0) + info.frameMs / 2;
  });
  const rightTrimmed = useDerivedValue(() => {
    const info = trimInfo.get();
    if (!info) return false;
    const end = side.get() === 2 ? trimSrc.get() : info.endMs;
    return end < (info.sourceEndMs ?? info.sourceMs) - info.frameMs / 2;
  });
  const leftOut = useAnimatedStyle(() => ({ opacity: leftTrimmed.get() ? 1 : 0 }));
  const leftIn = useAnimatedStyle(() => ({ opacity: leftTrimmed.get() ? 0 : 1 }));
  const rightOut = useAnimatedStyle(() => ({ opacity: rightTrimmed.get() ? 1 : 0 }));
  const rightIn = useAnimatedStyle(() => ({ opacity: rightTrimmed.get() ? 0 : 1 }));

  const frame = useAnimatedStyle(() => {
    const z = zoomNow.get();
    const s = side.get();
    const d = delta.get();
    // The grips sit outside the clip, so the clip shows edge to edge inside the frame.
    const clipMs = frameWidth.get() + (s === 1 ? -d : s === 2 ? d : 0);
    return {
      left: (frameLeft.get() + (s === 1 ? d : 0)) * z - GRIP_WIDTH,
      width: Math.max(1, clipMs * z - TILE_GAP) + GRIP_WIDTH * 2,
    };
  });

  // What the canvas draws (timeline-canvas.tsx), and the frames each clip asks for: those near
  // the screen at React's scale, within its trim (all of its source while a grip drags, so
  // footage brought back already has frames).
  const coverImages = useCovers(clips.map((c) => ({ id: c.id, uri: covers.get(c.id) ?? null })));
  // Every clip asks (for its coarse frames, the whole draft's from the start); the ones near the
  // screen also for their detail, nearest the middle of the screen first, and the clips are asked
  // for in order of how near they are, so what's on screen fills in first.
  const centerMs = pageStart + pageMs / 2;
  // Each clip's tile width: its picture's shape as edited.
  const tileWs = clips.map((c, i) => tileWidth(anyFrame(c.uri), coverImages[i] ?? null, c.edit));
  const heldFrames = useMemo(
    () =>
      clips.map((clip, i) => {
        if (!clip.merge.holdEndMs || i === trimming) return undefined;
        const sourceFrame = props.frameMs[i] > 0 ? props.frameMs[i] : 1000 / 30;
        // A speed edit may skip source frames. Repeat the picture from the last canvas tick.
        const lastTick = lastFrameAt(clip.edit, 0, sourceFrame, props.canvasFrameMs);
        const sourceMs = sourceAtTime(clip.edit, 0, lastTick, sourceFrame);
        return { sourceMs, durationMs: clip.merge.holdEndMs };
      }),
    [clips, props.frameMs, props.canvasFrameMs, trimming],
  );
  const wants: (FrameWant & { distance: number })[] = [];
  clips.forEach((c, i) => {
    const start = layout.starts[i] ?? 0;
    const end = i + 1 < layout.starts.length ? layout.starts[i + 1] : layout.totalMs;
    const distance = centerMs < start ? start - centerMs : centerMs > end ? centerMs - end : 0;
    const step = frameStep(zoom, c.edit.speed, tileWs[i]);
    let near: number[] = [];
    if (end >= nearFrom && start <= nearTo) {
      const { speed } = c.edit;
      const lo = i === trimming ? (c.edit.baseWindow?.startMs ?? 0) : c.edit.startMs;
      const hi = i === trimming ? (c.edit.baseWindow?.endMs ?? c.sourceMs) : c.edit.endMs;
      const from = Math.max(lo, c.edit.startMs + (nearFrom - start) * speed);
      const to = Math.min(hi, c.edit.startMs + (nearTo - start) * speed);
      // The source time at the middle of the screen, for ordering this clip's detail.
      const centerSrc = c.edit.startMs + (centerMs - start) * speed;
      if (to > from) near = frameTimes(step, from, to, c.sourceMs);
      near.sort((a, b) => Math.abs(a - centerSrc) - Math.abs(b - centerSrc));
    }
    wants.push({
      id: c.id,
      uri: c.uri,
      near,
      nearStep: step,
      heldMs: nearHeldFrameMs(heldFrames[i], end, nearFrom, nearTo),
      sourceMs: c.sourceMs,
      distance,
    });
  });
  wants.sort((a, b) => a.distance - b.distance);
  const framesVersion = useFrames(wants);
  const canvasClips = useMemo<CanvasClip[]>(
    () => {
      // Clips split from one file share its frames.
      const byUri = new Map<string, ReturnType<typeof framesOf>>();
      return clips.map((c, i) => {
        let f = byUri.get(c.uri);
        if (!f) {
          f = framesOf(c.uri);
          byUri.set(c.uri, f);
        }
        return {
          inMs: c.edit.startMs,
          speed: c.edit.speed,
          heldFrame: heldFrames[i],
          sourceMs: c.sourceMs,
          peaks: peaks.get(c.uri) ?? null,
          cover: coverImages[i] ?? null,
          // The editor's quarter turns are counter-clockwise; the canvas turns clockwise.
          turns: (4 - c.edit.rotation) % 4,
          flipped: c.edit.flipped,
          crop: c.edit.crop,
          tileW: tileWs[i],
          frameTimes: f.times,
          frameImages: f.images,
        };
      });
    },
    // `framesVersion` is what says the frames changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clips, peaks, coverImages, heldFrames, framesVersion],
  );

  return (
    <GestureDetector gesture={gestures.strip}>
      <View
        style={[
          styles.strip,
          {
            height: stripHeight,
            paddingTop: tilesTop,
          },
        ]}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          setWidth(w);
          half.set(w / 2);
        }}>
        {props.showCallouts && (
          <View
            pointerEvents="none"
            style={[
              styles.laneLine,
              { top: RULER_HEIGHT + laneHeight / 2, backgroundColor: theme.border },
            ]}
          />
        )}
        {props.showVoiceovers && (
          <View
            pointerEvents="none"
            style={[
              styles.laneLine,
              { top: tilesTop + VOICEOVER_LANE_CENTER, backgroundColor: theme.border },
            ]}
          />
        )}
        {width > 0 && (
          <TimelineCanvas
            width={width}
            rulerTop={0}
            rulerHeight={RULER_HEIGHT}
            tilesTop={tilesTop}
            laneTop={tilesTop + LANE_TOP}
            laneHeight={LANE_HEIGHT}
            clips={canvasClips}
            captions={captions}
            captionSelected={captionSelected}
            captionWord={captionWord}
            capSide={capSide}
            capValue={capValue}
            timeMs={timeMs}
            motion={motion}
            palette={{ ...palette, text: theme.text, ruler: theme.textSecondary }}
          />
        )}
        {/* Invisible: only its offset is read (the playhead's time × the scale). Its content is
            the timeline's width plus the strip's, so time 0 and the end both reach the middle. */}
        <GestureDetector gesture={gestures.native}>
          <Animated.ScrollView
            ref={scrollRef}
            testID="editor.timeline"
            horizontal
            style={StyleSheet.absoluteFill}
            showsHorizontalScrollIndicator={false}
            onScroll={onScroll}
            scrollEventThrottle={16}>
            <View
              style={{
                width: layout.totalMs * zoom + width,
                height: stripHeight,
              }}
            />
          </Animated.ScrollView>
        </GestureDetector>
        <Animated.View
          style={[styles.content, { width: layout.totalMs * zoom }, content]}
          // Over the scroll view: only the trim grips take touches; the rest falls through to it.
          pointerEvents="box-none">
          {props.callouts.map((arrow) => (
            <CalloutBlock
              key={arrow.id}
              arrow={arrow}
              zoom={zoomNow}
              selected={props.selectedCalloutId === arrow.id}
              onSelect={props.onCalloutTap}
            />
          ))}
          {clips.map((c, i) => (
            <ClipTile
              key={c.id}
              index={i}
              id={c.id}
              onMute={handlers.clipMute}
              audioDisabled={props.audioDisabled}
              label={c.label || String(i + 1)}
              cue={props.tutorCues?.get(c.id)}
              onWarning={handlers.warning}
              title={props.beatTitles.get(c.id) ?? null}
              durationMs={c.lengthMs}
              selected={selected === i}
              startMs={layout.starts[i]}
              onTap={props.onTap ? handlers.tap : undefined}
              edit={c.edit}
              audio={props.audioFor(c)}
              timeMs={timeMs}
              motion={motion}
              palette={palette}
            />
          ))}
          {props.showVoiceovers &&
            voiceoverBars.map((bar) => (
              <VoiceoverBlock
                key={`${bar.take.id}:${bar.index}`}
                bar={bar}
                onMute={props.onTakeMute}
                audioDisabled={props.audioDisabled}
                timeMs={timeMs}
                zoom={zoomNow}
                selected={bar.take.id === props.selectedVoiceoverId}
                disabled={props.voiceoversDisabled}
                onOpen={props.onVoiceoverTap}
              />
            ))}
          {/* The selected word's grips (the canvas draws them). The word between takes no
              touches: a drag there scrubs, a tap lets the word go (the strip's tap). */}
          {captionDrag && (
            <Animated.View style={[styles.capFrame, capFrame]} pointerEvents="box-none">
              <GestureDetector gesture={gestures.capLeft}>
                <View style={styles.capGrip} />
              </GestureDetector>
              <View style={styles.capBody} pointerEvents="none" />
              <GestureDetector gesture={gestures.capRight}>
                <View style={styles.capGrip} />
              </GestureDetector>
            </Animated.View>
          )}
          {selected >= 0 && (
            <Animated.View style={[styles.frame, frame]} pointerEvents="box-none">
              <GestureDetector gesture={gestures.left}>
                <View style={[styles.grip, styles.gripLeft]}>
                  <Animated.View style={[styles.chevron, leftOut]}>
                    <Icon name="chevron.compact.left" size={14} weight="bold" tintColor="#fff" />
                  </Animated.View>
                  <Animated.View style={[styles.chevron, leftIn]}>
                    <Icon name="chevron.compact.right" size={14} weight="bold" tintColor="#fff" />
                  </Animated.View>
                </View>
              </GestureDetector>
              <View style={styles.frameMiddle} pointerEvents="none" />
              <GestureDetector gesture={gestures.right}>
                <View style={[styles.grip, styles.gripRight]}>
                  <Animated.View style={[styles.chevron, rightOut]}>
                    <Icon name="chevron.compact.right" size={14} weight="bold" tintColor="#fff" />
                  </Animated.View>
                  <Animated.View style={[styles.chevron, rightIn]}>
                    <Icon name="chevron.compact.left" size={14} weight="bold" tintColor="#fff" />
                  </Animated.View>
                </View>
              </GestureDetector>
            </Animated.View>
          )}
        </Animated.View>
        <View
          pointerEvents="none"
          style={[styles.playhead, { left: width / 2 - 2, backgroundColor: theme.text }]}
        />
        {props.presence && trimming < 0 && (
          <RulerPresence
            presence={props.presence}
            timeline={{ clips, layout, frameMs: props.frameMs }}
            zoom={zoomNow}
            timeMs={timeMs}
            width={width}
          />
        )}
      </View>
    </GestureDetector>
  );
}

function CalloutBlock({
  arrow,
  zoom,
  selected,
  onSelect,
}: {
  arrow: TimelineCallout;
  zoom: SharedValue<number>;
  selected: boolean;
  onSelect: (id: string, ms: number) => void;
}) {
  const { startMs, endMs } = arrow;
  const reviewOnly = startMs === endMs && arrow.terminalLossMs !== undefined;
  const position = useAnimatedStyle(() => ({
    left: startMs * zoom.get(),
    width: reviewOnly ? REVIEW_MARKER_WIDTH : Math.max(2, (endMs - startMs) * zoom.get()),
  }));
  const select = () => onSelect(arrow.id, startMs);
  return (
    <Animated.View
      pointerEvents="none"
      accessible
      accessibilityRole="button"
      accessibilityLabel={
        reviewOnly
          ? 'Review spotlight with no locked frames'
          : arrow.samples
            ? `Edit spotlight${arrow.review?.length ? `, ${arrow.review.length} interval${arrow.review.length === 1 ? '' : 's'} to review` : ''}`
            : 'Edit fixed spotlight'
      }
      accessibilityState={{ selected }}
      onAccessibilityTap={select}
      accessibilityActions={Platform.OS === 'android' ? [{ name: 'activate' }] : undefined}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'activate') select();
      }}
      style={[
        styles.callout,
        reviewOnly && styles.reviewMarker,
        selected && styles.selectedVoiceover,
        position,
      ]}>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={styles.calloutLabel}>
        {reviewOnly
          ? '!'
          : arrow.samples
            ? arrow.review?.length
              ? '⚠ Spotlight'
              : '◎ Spotlight'
            : '◎ Fixed spotlight'}
      </Text>
      {arrow.review
        ?.filter((r) => r.startMs < endMs)
        .map((r) => (
          <View
            key={r.startMs}
            style={[
              styles.calloutReview,
              {
                left: `${(100 * (r.startMs - startMs)) / (endMs - startMs)}%`,
                width: `${(100 * (Math.min(r.endMs, endMs) - r.startMs)) / (endMs - startMs)}%`,
              },
            ]}
          />
        ))}
      {!reviewOnly && arrow.terminalLossMs === endMs && <View style={styles.calloutEndReview} />}
    </Animated.View>
  );
}

/** Uses the filmstrip's scale and translation, including live pinch zoom and playback. */
function VoiceoverBlock({
  bar,
  onMute,
  audioDisabled,
  timeMs,
  zoom,
  selected,
  disabled,
  onOpen,
}: {
  bar: VoiceoverPart & { take: VoiceoverTake; index: number };
  onMute: (id: string) => void;
  audioDisabled: boolean;
  timeMs: SharedValue<number>;
  zoom: SharedValue<number>;
  selected: boolean;
  disabled?: boolean;
  onOpen?: (ms: number, takeId: string) => void;
}) {
  const start = bar.startMs;
  const duration = takeDuration(bar);
  const width = useDerivedValue(() => voiceoverWidth(duration, zoom.get()));
  const frame = useAnimatedStyle(() => ({
    left: start * zoom.get(),
    width: width.get(),
  }));
  const cue = useAnimatedStyle(() => {
    const scale = zoom.get();
    return {
      paddingLeft: speakerInset((timeMs.get() - start) * scale, width.get(), true),
    };
  });
  const name = voiceoverTakeName(bar.take);
  const rate = (bar.playbackRate ?? 1).toFixed(2);
  const label = rate === '1.00' ? name : `${name} · ${rate}×`;
  const suffix = bar.index ? `.part.${bar.index}` : '';
  const muted = bar.take.muted;
  const open = onOpen && !disabled ? () => onOpen(bar.startMs, bar.take.id) : undefined;
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.voiceover, muted && styles.mutedVoiceover, frame, cue]}>
      <TimelineSpeaker
        width={width}
        muted={muted}
        label={`narration, ${name}`}
        testID={`voiceover.mute.${bar.take.id}${suffix}`}
        disabled={audioDisabled}
        onToggle={() => onMute(bar.take.id)}
      />
      <View
        style={styles.takeContent}
        accessible
        accessibilityRole={onOpen ? 'button' : 'text'}
        accessibilityLabel={onOpen ? `Edit narration, ${label}` : label}
        accessibilityValue={muted ? { text: 'Take muted' } : undefined}
        accessibilityHint={
          onOpen ? 'Opens the narration controls at the start of this audio.' : undefined
        }
        accessibilityState={{ disabled: !!disabled, selected }}
        onAccessibilityTap={open}
        accessibilityActions={
          open && Platform.OS === 'android' ? [{ name: 'activate' }] : undefined
        }
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'activate') open?.();
        }}
        testID={`voiceover.take.${bar.take.id}${suffix}`}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={VOICEOVER_LABEL_SCALE}
          style={styles.voiceoverLabel}>
          {label}
        </Text>
      </View>
      {selected && <View style={styles.selectedVoiceover} />}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  strip: { height: STRIP_HEIGHT, paddingTop: RULER_HEIGHT, overflow: 'hidden' },
  laneLine: { position: 'absolute', start: 0, end: 0, height: StyleSheet.hairlineWidth },
  // Tall enough to hold the captions lane's touch areas (touches outside a view never reach it).
  content: { height: LANE_TOP + LANE_HEIGHT + 34 },
  callout: {
    position: 'absolute',
    top: -CALLOUT_LANE_HEIGHT + 2,
    height: CALLOUT_LANE_HEIGHT - 4,
    borderRadius: 4,
    backgroundColor: '#ffd440',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  calloutReview: { position: 'absolute', bottom: 0, height: 4, backgroundColor: '#932d12' },
  calloutEndReview: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: 4,
    backgroundColor: '#932d12',
  },
  reviewMarker: {
    alignItems: 'center',
    backgroundColor: '#ffd440',
    borderWidth: 2,
    borderColor: '#932d12',
  },
  calloutLabel: { fontSize: 12, fontWeight: '600', color: '#28200e', paddingHorizontal: 4 },
  voiceover: {
    position: 'absolute',
    top: VOICEOVER_TOP,
    height: VOICEOVER_HEIGHT,
    borderRadius: 5,
    backgroundColor: Accent,
    overflow: 'hidden',
    flexDirection: 'row',
  },
  mutedVoiceover: { backgroundColor: '#686870' },
  takeContent: { flex: 1, justifyContent: 'center' },
  selectedVoiceover: {
    ...StyleSheet.absoluteFill,
    borderWidth: 2,
    borderRadius: 5,
    borderColor: '#fff',
  },
  voiceoverLabel: {
    flexShrink: 1,
    fontSize: 11,
    color: '#fff',
    paddingEnd: 6,
    fontWeight: '600',
  },
  capFrame: {
    position: 'absolute',
    top: LANE_TOP - 2,
    height: LANE_HEIGHT + 4,
    flexDirection: 'row',
  },
  capGrip: { width: CAP_GRIP, height: '100%' },
  capBody: { flex: 1, height: '100%' },
  frame: {
    position: 'absolute',
    top: -FRAME_BAR,
    height: TILE_HEIGHT + FRAME_BAR * 2,
    flexDirection: 'row',
  },
  frameMiddle: {
    flex: 1,
    borderTopWidth: FRAME_BAR,
    borderBottomWidth: FRAME_BAR,
    borderColor: Accent,
  },
  grip: {
    width: GRIP_WIDTH,
    height: '100%',
    backgroundColor: Accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gripLeft: { borderTopLeftRadius: TILE_RADIUS, borderBottomLeftRadius: TILE_RADIUS },
  chevron: { position: 'absolute' },
  gripRight: { borderTopRightRadius: TILE_RADIUS, borderBottomRightRadius: TILE_RADIUS },
  playhead: {
    position: 'absolute',
    top: 2,
    bottom: 2,
    width: 4,
    borderRadius: 2,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 0 },
    elevation: 2,
  },
});
