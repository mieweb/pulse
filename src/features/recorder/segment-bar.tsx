import { Image } from 'expo-image';
import { Icon } from '@/components/icon';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedRef,
  useAnimatedStyle,
  useReducedMotion,
  useScrollOffset,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Sortable, {
  type DragMoveParams,
  type DragStartParams,
  type SortableGridDragEndParams,
} from 'react-native-sortables';
import { scheduleOnRN } from 'react-native-worklets';

import { GlassPill } from '@/components/glass-pill';
import { EaseOut } from '@/constants/motion';
import { clipA11yLabel } from '@/constants/screen-reader';
import { Accent, Spacing } from '@/constants/theme';
import type { ClipAnchor } from '@/core/clip-anchor';
import type { Segment } from '@/db/schema';
import { TipClip } from '@/features/tips/tip-callout';
import { useThumbnail } from '@/hooks/use-thumbnail';
import { formatDuration } from '@/utils/format';
import { haptics } from '@/utils/haptics';
import { effMs } from '@/utils/segment-window';
import { CursorTapArea, InsertCursor, STRIP } from './insert-cursor';
import {
  anchorAtBoundary,
  boundaryOf,
  boundaryX,
  cursorA11yForAnchor,
  cursorPosition,
  cursorAfterReorder,
  insertChipForAnchor,
  scrollToShow,
} from './insert-point';
import {
  BADGE_SIZE,
  BAR_LANE,
  CURSOR_INSET,
  POP_LANE,
  RECORD_BAR_GAP,
  RECORD_BUTTON_SIZE,
  THUMB_HEIGHT,
  THUMB_WIDTH,
  TRACK_GAP,
} from './track-metrics';

// Sits centered on the record button's spot (which is hidden during a drag), a little
// smaller than it. Size is independent of RECORD_BUTTON_SIZE; the wrapper offset below keeps
// it centered on the record button regardless.
const TRASH_SIZE = 56;
// Nudge the trash a little below the record button's exact center.
const TRASH_DROP_OFFSET = 18;
// Never skipped for Reduce Motion: what they drive is opacity and colour (the scale that rides
// along is dropped under Reduce Motion, see trashStyle).
const TRASH_FADE = { duration: 150, easing: EaseOut, reduceMotion: ReduceMotion.Never };
const TRASH_HOVER = { duration: 120, easing: EaseOut, reduceMotion: ReduceMotion.Never };
// How much the trash grows while a clip hovers it.
const TRASH_HOVER_SCALE = 0.12;
// Once a clip is over the trash, it stays over until it leaves the grown circle (6% a side of 56 pt
// is the hover scale's 62.7 pt): testing the resting rect both ways made the edge flicker in and
// out, a haptic each time.
const TRASH_EXIT_MARGIN = TRASH_HOVER_SCALE / 2;
// Captured by the drag-move worklet, which can only call a JS function through scheduleOnRN.
const hoverHaptic = haptics.tap;
// The thumbs' labels (length, clip number) stay at their size whatever the text size: the 48 pt
// thumb doesn't grow, so a larger label only covers the frame (at the largest size "00:01" ran
// edge to edge), the way Photos keeps its thumbnails' durations fixed.
const THUMB_TEXT_SCALE = 1;

type TrashRect = { x: number; y: number; w: number; h: number };

// Room kept either side of new clips when the strip scrolls them into view.
const REVEAL_MARGIN = Spacing.three;
// The chip over the strip: its height, and how far it overlaps the bar's top edge (it sits in the
// gap between the record button and the bar, clear of the clip labels).
const CHIP_HEIGHT = 20;
const CHIP_OVERLAP = 6;
// The chip's text grows a little with the text size, no more: there is no more room (VoiceOver
// reads the same, and the time, from the cursor).
const CHIP_TEXT_SCALE = 1.2;

type Props = {
  segments: Segment[];
  ids: readonly string[];
  shownIds: readonly string[];
  onDropOrderChange: (order: { base: Segment[]; ids: string[] } | null) => void;
  revealCursorRequest?: number;
  keepEmptySpace: boolean;
  onReorder: (ids: string[]) => Promise<boolean>;
  onDelete: (id: string) => void;
  onSelect: (id: string) => void;
  /** Fired true when a drag begins, false when it ends — lets the recorder hide its record
   *  button so the floating trash above the bar has clear space. */
  onDragActiveChange?: (active: boolean) => void;
  /** Laid over the first clip (it scrolls with it), taking no touches: the clips tip's anchor. */
  firstClipOverlay?: ReactNode;
  /** The insert cursor (#308): where new clips go. Moved here by a tap off the clips, a drag of its
   *  handle, or VoiceOver's adjust; each move is `onInsertAnchorChange`. */
  insertAnchor: ClipAnchor;
  onInsertAnchorChange: (anchor: ClipAnchor, expected?: ClipAnchor) => void;
  /** False while a take records: the cursor stays where the take will go. */
  cursorEnabled: boolean;
  /** The draft must be ready to store the reorder and its Undo step. */
  sortEnabled: boolean;
};

export function SegmentBar(props: Props) {
  // Gate BEFORE the hooks mount: useScrollOffset warns on every empty-draft render
  // while its ref has no ScrollView attached, so the hooks live in Bar below.
  if (props.segments.length === 0) {
    // Keep both shutters under the same thumb on the first and subsequent taps. The empty
    // track only needs a visible surface when history has clips it can bring back.
    if (!props.keepEmptySpace) return <View pointerEvents="none" style={styles.emptyBar} />;
    return (
      <GlassPill
        style={[styles.bar, styles.emptyBar]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    );
  }
  return <Bar {...props} />;
}

function Bar({
  segments,
  ids,
  shownIds,
  onDropOrderChange,
  revealCursorRequest,
  onReorder,
  onDelete,
  onSelect,
  onDragActiveChange,
  firstClipOverlay,
  insertAnchor,
  onInsertAnchorChange,
  cursorEnabled,
  sortEnabled,
}: Props) {
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrollOffset = useScrollOffset(scrollRef);
  // The viewport's width, for clamping the scroll restored after a delete.
  const viewportW = useSharedValue(0);
  // The content's width, for the cursor's edge scrolling.
  const contentW = useSharedValue(0);

  // Length-change reactions, mutually exclusive by direction (reorder never changes length):
  // — DECREASE (delete): preserve the user's place. Capture the current offset (the effect
  //   runs before the shrunken content re-lays out and snaps the scroll) and restore it in
  //   onContentSizeChange, clamped to the new content width.
  // — INCREASE (new recording or library import): scroll the new clips into view (#167), wherever
  //   the cursor put them, with the cursor after them. Deferred to onContentSizeChange so the
  //   added thumbs have laid out first.
  const prevIds = useRef(ids);
  const restoreOffset = useRef<number | null>(null);
  const reveal = useRef<string[] | null>(null);
  // Opened with the cursor inside the draft (from the editor's "Record a clip here"): it's shown
  // once the thumbs have laid out, however far along it is.
  const revealCursor = useRef(boundaryOf(insertAnchor, ids) < ids.length);

  useEffect(() => {
    if (ids.length < prevIds.current.length) restoreOffset.current = scrollOffset.get();
    else if (ids.length > prevIds.current.length) {
      const old = new Set(prevIds.current);
      reveal.current = ids.filter((id) => !old.has(id));
    }
    prevIds.current = ids;
  }, [ids, scrollOffset]);

  // The insert cursor (insert-cursor.tsx): dragged by its own pan, moved by a tap off the clips
  // (CursorTapArea) or VoiceOver's adjust. Moving it plays nothing. It goes by the order on screen:
  // after a drop, the grid shows the new order a beat before the draft's clips catch up.
  const [gridVersion, setGridVersion] = useState(0);
  const byId = new Map(segments.map((s) => [s.id, s]));
  const clipInfo = shownIds.flatMap((id) => {
    const s = byId.get(id);
    return s ? [{ label: s.label, durationMs: effMs(s) }] : [];
  });
  const cursorAt = cursorPosition(insertAnchor, shownIds, clipInfo);
  const chip = insertChipForAnchor(insertAnchor, shownIds, clipInfo);
  const showCursorOnce = (content: number) => {
    const viewport = viewportW.get();
    if (!revealCursor.current || viewport <= 0 || content <= 0) return;
    revealCursor.current = false;
    const x = boundaryX(cursorAt, STRIP);
    const target = scrollToShow(
      scrollOffset.get(),
      viewport,
      content,
      x - REVEAL_MARGIN,
      x + REVEAL_MARGIN,
    );
    if (target != null) scrollRef.current?.scrollTo({ x: target, animated: false });
  };
  // A wheel adjustment can jump to a boundary far outside the visible part of the strip.
  const lastRevealRequest = useRef(revealCursorRequest);
  useEffect(() => {
    if (lastRevealRequest.current === revealCursorRequest) return;
    lastRevealRequest.current = revealCursorRequest;
    if (revealCursorRequest == null) return;
    revealCursor.current = true;
    showCursorOnce(contentW.get());
  });
  // A reorder hides the cursor and the chip (the clips move under them); a cursor drag holds the
  // strip's own scrolling still (the cursor scrolls it at the edges).
  const [reordering, setReordering] = useState(false);
  const [cursorDragging, setCursorDragging] = useState(false);
  const cursorLive = cursorEnabled && !reordering;

  // Drag-to-trash. The trash floats above the bar, shown only while dragging; dropping a clip
  // on it deletes that clip — otherwise the drag just reorders. Hit-testing runs on the UI
  // thread from the drag's touch position (onDragMove, a worklet) against the trash's measured
  // window rect, and only a crossing in or out does anything: animate the highlight, tap.
  const trashRef = useRef<View>(null);
  const trashRect = useSharedValue<TrashRect | null>(null);
  const draggedKey = useRef<string | null>(null);
  const overTrash = useSharedValue(false);
  const vis = useSharedValue(0); // 0→1 trash fade-in during a drag
  const over = useSharedValue(0); // highlight when a dragged clip hovers the trash

  // Measures the static target around the trash, not the trash itself: the trash is scaled
  // (0.85 while it fades in), and measureInWindow reports the scaled rect — a target ~15% small.
  const measureTrash = useCallback(
    () =>
      trashRef.current?.measureInWindow((x, y, w, h) => {
        trashRect.set({ x, y, w, h });
      }),
    [trashRect],
  );

  // Reduce Motion keeps the fade and the colour change and drops the scale.
  const reduceMotion = useReducedMotion();
  const trashStyle = useAnimatedStyle(() => ({
    opacity: vis.get(),
    transform: reduceMotion
      ? []
      : [{ scale: 0.85 + 0.15 * vis.get() + TRASH_HOVER_SCALE * over.get() }],
    backgroundColor: interpolateColor(over.get(), [0, 1], ['rgba(0,0,0,0.6)', Accent]),
    borderColor: interpolateColor(over.get(), [0, 1], ['rgba(255,255,255,0.4)', '#fff']),
  }));

  // The drag callbacks are stable, so the grid doesn't re-wrap them on every render; the
  // parent's callbacks are read through this ref, kept current after each render.
  const latest = useRef({
    onDelete,
    onReorder,
    onDragActiveChange,
    onInsertAnchorChange,
    insertAnchor,
    segments,
    shownIds,
    cursorLive,
  });
  useEffect(() => {
    latest.current = {
      onDelete,
      onReorder,
      onDragActiveChange,
      onInsertAnchorChange,
      insertAnchor,
      segments,
      shownIds,
      cursorLive,
    };
  });

  // From the cursor's drag and a tap off the clips (a tick each), and VoiceOver's adjust. Never
  // while the cursor is held (a take recording: it's where the take goes), even for a move a drag
  // begun before the take had already sent.
  const moveCursor = useCallback((k: number, tick: boolean) => {
    if (!latest.current.cursorLive) return;
    if (tick) haptics.tap();
    latest.current.onInsertAnchorChange(anchorAtBoundary(k, latest.current.shownIds));
  }, []);

  const onDragStart = useCallback(
    ({ key }: DragStartParams) => {
      haptics.pickUp();
      setReordering(true);
      draggedKey.current = key;
      overTrash.set(false);
      over.set(0);
      vis.set(withTiming(1, TRASH_FADE));
      measureTrash();
      latest.current.onDragActiveChange?.(true);
    },
    [measureTrash, overTrash, over, vis],
  );

  const onDragMove = useCallback(
    ({ touchData }: DragMoveParams) => {
      'worklet';
      const r = trashRect.get();
      const was = overTrash.get();
      // Leaving is tested against the grown rect (see TRASH_EXIT_MARGIN), entering the resting one.
      const mx = was && r ? r.w * TRASH_EXIT_MARGIN : 0;
      const my = was && r ? r.h * TRASH_EXIT_MARGIN : 0;
      const inside =
        !!r &&
        touchData.absoluteX >= r.x - mx &&
        touchData.absoluteX <= r.x + r.w + mx &&
        touchData.absoluteY >= r.y - my &&
        touchData.absoluteY <= r.y + r.h + my;
      if (inside === was) return;
      overTrash.set(inside);
      over.set(withTiming(inside ? 1 : 0, TRASH_HOVER));
      if (inside) scheduleOnRN(hoverHaptic);
    },
    [trashRect, overTrash, over],
  );

  // Sortables still reports the drag's end after the bar unmounts mid-drag (the remount on a
  // change of clips): that late report must not delete a clip or write this bar's old order.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const onDragEnd = useCallback(
    ({ data }: SortableGridDragEndParams<Segment>) => {
      if (!mounted.current) {
        latest.current.onDragActiveChange?.(false);
        return;
      }
      setReordering(false);
      vis.set(withTiming(0, TRASH_FADE));
      // Dropped on the trash → delete that clip; otherwise persist the new order.
      const key = draggedKey.current;
      const deleting = overTrash.get() && !!key;
      // A delete leaves the trash red as it fades: easing it back to grey at the moment the
      // delete lands read as "cancelled". (The next drag starts it grey again.)
      if (!deleting) over.set(withTiming(0, TRASH_HOVER));
      const { segments: base, shownIds: before, insertAnchor: cursor } = latest.current;
      if (deleting && key) {
        haptics.drop();
        onDropOrderChange({ base, ids: before.filter((id) => id !== key) });
        latest.current.onDelete(key);
      } else {
        const order = data.map((s) => s.id);
        const nextCursor = cursorAfterReorder(cursor, before, order);
        onDropOrderChange({ base, ids: order });
        // A take started before the write completes uses the boundary the person sees.
        latest.current.onInsertAnchorChange(nextCursor, cursor);
        void latest.current.onReorder(order).then((saved) => {
          if (saved || !mounted.current) return;
          // Restore the committed grid and cursor, leaving a newer cursor choice alone.
          latest.current.onInsertAnchorChange(cursor, nextCursor);
          onDropOrderChange(null);
          setGridVersion((version) => version + 1);
        });
      }
      overTrash.set(false);
      draggedKey.current = null;
      latest.current.onDragActiveChange?.(false);
    },
    [vis, over, overTrash, onDropOrderChange],
  );

  return (
    // Teleports the dragged thumbnail to a portal outlet rendered OUTSIDE the horizontal
    // ScrollView, which otherwise clips anything dragged out of its vertical bounds (the clip
    // went invisible the moment it left the bar on the way to the trash). The outlet is layout-
    // neutral and the active item positions itself in window coords, so the clip stays visible
    // as it's dragged up to the trash. Enabled by default.
    <Sortable.PortalProvider>
      <View style={styles.bar}>
        {/* Glass surface as a passive background LAYER, not a container — the Sortable grid and
            ScrollView keep their exact hierarchy (and gesture/portal behavior) above it.
            pointerEvents="none" so it can never intercept a touch. */}
        <GlassPill style={styles.barSurface} pointerEvents="none" />
        {/* Trash drop target — above the bar, fades in during a drag. pointerEvents="none" so it
            never intercepts touches; it's purely a drop zone hit-tested from the drag position. */}
        <View style={styles.trashWrap} pointerEvents="none">
          {/* The measured drop target: never transformed, so its rect is the trash at rest.
                Not collapsable, or Android could flatten it away and leave nothing to measure. */}
          <View
            ref={trashRef}
            collapsable={false}
            onLayout={measureTrash}
            style={styles.trashTarget}>
            <Animated.View style={[styles.trash, trashStyle]}>
              <Icon name="trash.fill" size={22} tintColor="#fff" />
            </Animated.View>
          </View>
        </View>

        {/* Where new clips go, over the strip; none at the end (adding appends). Read by VoiceOver
            from the cursor instead. */}
        {chip && !reordering && (
          <View
            style={styles.chipWrap}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants">
            <View style={styles.chip} testID="recorder.insertChip">
              <Text
                style={styles.chipText}
                numberOfLines={1}
                maxFontSizeMultiplier={CHIP_TEXT_SCALE}>
                {chip}
              </Text>
            </View>
          </View>
        )}

        {/* Also bounds the clips tip: its callout shows only while the first clip is in here. */}
        <CursorTapArea
          at={cursorAt}
          count={shownIds.length}
          enabled={cursorLive && !cursorDragging}
          onMove={moveCursor}
          scrollOffset={scrollOffset}>
          <TipClip
            style={styles.viewport}
            onLayout={(e) => {
              viewportW.set(e.nativeEvent.layout.width);
              showCursorOnce(contentW.get());
            }}>
            <Animated.ScrollView
              ref={scrollRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              scrollEnabled={!cursorDragging}
              contentContainerStyle={styles.content}
              onContentSizeChange={(w) => {
                contentW.set(w);
                // Restore the pre-delete offset now the remaining thumbs have laid out.
                if (restoreOffset.current != null) {
                  const target = Math.min(restoreOffset.current, Math.max(0, w - viewportW.get()));
                  restoreOffset.current = null;
                  scrollRef.current?.scrollTo({ x: target, animated: false });
                }
                showCursorOnce(w);
                // Bring new clips into view, with the cursor after them, now they've laid out.
                const added = reveal.current;
                if (added) {
                  reveal.current = null;
                  const at = added.map((id) => ids.indexOf(id)).filter((i) => i >= 0);
                  if (at.length > 0) {
                    const target = scrollToShow(
                      scrollOffset.get(),
                      viewportW.get(),
                      w,
                      boundaryX(Math.min(...at), STRIP) - REVEAL_MARGIN,
                      boundaryX(Math.max(...at) + 1, STRIP) + REVEAL_MARGIN,
                    );
                    if (target != null) scrollRef.current?.scrollTo({ x: target, animated: true });
                  }
                }
              }}>
              <Sortable.Grid
                key={gridVersion}
                sortEnabled={sortEnabled}
                rows={1}
                rowHeight={THUMB_HEIGHT}
                columnGap={TRACK_GAP}
                data={segments}
                keyExtractor={(s) => s.id}
                scrollableRef={scrollRef}
                autoScrollDirection="horizontal"
                // Insert, as the editor's Clips view: the dragged clip slides into the gap and the
                // clips it passes shift over by one (dropping 1 on 5 gives 2 3 4 5 1).
                strategy="insert"
                onDragStart={onDragStart}
                onDragMove={onDragMove}
                onDragEnd={onDragEnd}
                renderItem={({ item, index }) => (
                  <SegmentThumb
                    segment={item}
                    index={index}
                    onSelect={() => onSelect(item.id)}
                    overlay={item.id === segments[0]?.id ? firstClipOverlay : undefined}
                  />
                )}
              />
            </Animated.ScrollView>

            {!reordering && (
              <InsertCursor
                at={cursorAt}
                count={shownIds.length}
                enabled={cursorLive}
                onMove={moveCursor}
                onDraggingChange={setCursorDragging}
                a11yValue={cursorA11yForAnchor(insertAnchor, shownIds, clipInfo)}
                scrollRef={scrollRef}
                scrollOffset={scrollOffset}
                viewportW={viewportW}
                contentW={contentW}
              />
            )}
          </TipClip>
        </CursorTapArea>
      </View>
    </Sortable.PortalProvider>
  );
}

function SegmentThumb({
  segment,
  index,
  onSelect,
  overlay,
}: {
  segment: Segment;
  /** Its place in the strip, its name when it has no label. */
  index: number;
  onSelect: () => void;
  overlay?: ReactNode;
}) {
  // Persisted jpeg cover; falls back to the EFFECTIVE clip (edited ?? original), its edit applied.
  const thumbnail = useThumbnail(
    segment.thumbnail,
    segment.editedFilename ?? segment.originalFilename,
    segment.editedFilename ? null : segment.editState,
  );

  // Effective (post-trim) clip length, the same number the editor and export use. A failed
  // native read stores 0ms (the clip is skipped on playback) — show nothing rather than 00:00.
  const durationMs = effMs(segment);

  return (
    <View style={styles.thumb}>
      {/* tap = open in the editor · hold anywhere on the thumb = drag to reorder (drop on the
          trash to delete) — the grid's default long-press activation, so the ENTIRE thumb is
          tappable. Sortable.Touchable cooperates with the grid so a tap can't fire after a
          drag. */}
      <Sortable.Touchable
        onTap={onSelect}
        accessible
        accessibilityRole="button"
        accessibilityLabel={clipA11yLabel(segment.label || String(index + 1), durationMs)}
        accessibilityHint="Opens the clip in the editor. Hold to reorder."
        style={styles.thumbTouch}>
        {thumbnail ? (
          <Image source={thumbnail} style={styles.thumbImage} contentFit="cover" />
        ) : (
          <Icon name="video.fill" size={18} tintColor="rgba(255,255,255,0.8)" />
        )}
      </Sortable.Touchable>

      {/* Clip length, bottom-center. pointerEvents none so it never steals taps from the thumb. */}
      {durationMs > 0 && (
        <View style={styles.durationWrap} pointerEvents="none">
          <View style={styles.duration}>
            {/* Shrinks to fit rather than overflow the 48 pt thumb: an hour-long clip's
                "1:02:03". */}
            <Text
              style={styles.durationText}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              maxFontSizeMultiplier={THUMB_TEXT_SCALE}>
              {/* Under a second still reads as one: "00:00" looks like an empty or broken clip
                  (the draft card does the same). */}
              {formatDuration(Math.max(durationMs, 1000), { pad: true })}
            </Text>
          </View>
        </View>
      )}

      {/* Clip label — a pill straddling the thumb's top edge (half out, half in), centered.
          Pure decoration now (the whole thumb drags): pointerEvents none so it can never
          swallow a tap. The label is initialized to the clip's creation number when it's
          recorded and never renumbered on reorder (deletes leave gaps), so "move 7 between
          3 and 12" stays meaningful however the draft is shuffled. */}
      <View style={styles.badgeWrap} pointerEvents="none">
        <View style={styles.badge}>
          <Text style={styles.badgeText} numberOfLines={1} maxFontSizeMultiplier={THUMB_TEXT_SCALE}>
            {segment.label || '≡'}
          </Text>
        </View>
      </View>

      {overlay}
    </View>
  );
}

/** Matches the draft card's thumbnail (draft-card.tsx). */
const THUMB_RADIUS = 10;

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    gap: Spacing.two,
    marginHorizontal: Spacing.three,
    paddingHorizontal: Spacing.two,
    borderRadius: Spacing.three,
    borderCurve: 'continuous',
  },
  // Keep the shutter and Undo in place after the last clip is undone.
  emptyBar: { height: THUMB_HEIGHT + 2 * (BAR_LANE + POP_LANE) },
  // The bar's glass background (dark-scrim fallback via GlassPill) — fills the bar behind
  // its content and carries the rounding.
  barSurface: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: Spacing.three,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  trashWrap: {
    position: 'absolute',
    // Vertically: align the trash's CENTER with the record button's center. The record
    // button sits RECORD_BAR_GAP above the bar and is RECORD_BUTTON_SIZE tall, so its center
    // is (RECORD_BAR_GAP + RECORD_BUTTON_SIZE/2) up; offset this wrapper by a further
    // TRASH_SIZE/2 so the (smaller) circle's center lands there too. Horizontally: span the
    // bar (left/right 0) and center the circle with alignItems — robust against the bar's
    // padding (a plain left:'50%' lands ~one padding off because % is measured from the edge).
    top: -(RECORD_BAR_GAP + RECORD_BUTTON_SIZE / 2 + TRASH_SIZE / 2) + TRASH_DROP_OFFSET,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  trashTarget: { width: TRASH_SIZE, height: TRASH_SIZE },
  trash: {
    width: TRASH_SIZE,
    height: TRASH_SIZE,
    borderRadius: TRASH_SIZE / 2,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Room above and below the thumbs, symmetric so they sit on the bar's centerline; the insert
  // cursor's tags ride it.
  viewport: { flex: 1, overflow: 'hidden', paddingVertical: BAR_LANE },
  content: {
    alignItems: 'center',
    // Room at each end for the insert cursor's tags (before the first clip, after the last).
    paddingHorizontal: CURSOR_INSET,
    // Symmetric top/bottom room inside the scroll frame so the badge pill's protruding half
    // isn't clipped by the ScrollView. Symmetric → thumbs stay vertically centered, keeping
    // the export-button alignment.
    paddingVertical: POP_LANE,
  },
  // Over the bar's top edge, in the gap under the record button and clear of the clip labels.
  chipWrap: {
    position: 'absolute',
    top: -(CHIP_HEIGHT - CHIP_OVERLAP),
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  // The clip labels' look (badge below), as a wider pill.
  chip: {
    minHeight: CHIP_HEIGHT,
    maxWidth: '100%',
    paddingHorizontal: Spacing.two,
    borderRadius: CHIP_HEIGHT / 2,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
    justifyContent: 'center',
  },
  chipText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  thumb: {
    width: THUMB_WIDTH,
    height: THUMB_HEIGHT,
    backgroundColor: 'rgba(255,255,255,0.12)',
    // The same corners as the home screen's draft thumbnails (a thumbnail, not the video).
    borderRadius: THUMB_RADIUS,
    borderCurve: 'continuous',
  },
  thumbTouch: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbImage: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: THUMB_RADIUS,
    borderCurve: 'continuous',
  },
  // Full-width wrapper so the badge centers horizontally regardless of its text width.
  durationWrap: {
    position: 'absolute',
    bottom: 3,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  duration: {
    maxWidth: '100%',
    paddingHorizontal: 3,
    paddingVertical: 1,
    borderRadius: 3,
    borderCurve: 'continuous',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  durationText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  // Positions the label pill half above the thumb's top edge; decoration only (see JSX).
  badgeWrap: {
    position: 'absolute',
    top: -BADGE_SIZE / 2,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  badge: {
    height: BADGE_SIZE,
    minWidth: BADGE_SIZE,
    paddingHorizontal: 5,
    borderRadius: BADGE_SIZE / 2,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    // Soft shadow keeps the pill legible over bright thumbnails (as the old grabber had).
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
  },
  badgeText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
