import { describe, expect, it } from '@jest/globals';

import {
  anchorForPlayhead,
  anchorFromRouteParam,
  anchorToRouteParam,
  END,
  timeAtAnchor,
} from '@/core/clip-anchor';
import {
  anchorAtBoundary,
  boundaryOf,
  boundaryX,
  cursorA11yValue,
  cursorA11yForAnchor,
  cursorPosition,
  cursorAfterRemoval,
  cursorAfterReorder,
  cursorBeforeDelete,
  editAnchor,
  edgeScrollSpeed,
  EDGE_ZONE,
  insertChipText,
  insertChipForAnchor,
  insertPlace,
  MAX_SCROLL_SPEED,
  nearestBoundary,
  onClip,
  orderShown,
  scrollToShow,
  stepBoundary,
  timeAtBoundary,
  type StripGeometry,
} from './insert-point';

const ids = ['a', 'b', 'c'];
// 48 pt tiles 8 pt apart after a 13 pt inset: boundaries at 9, 65, 121, 177.
const g: StripGeometry = { pad: 13, tileWidth: 48, gap: 8, tileTop: 22, tileHeight: 64 };
const exact = {
  before: 'b',
  next: 'c',
  split: { sourceMs: 1000, sourceKey: 'b-key', rightId: 'b-right', offsetMs: 1000 },
};

describe('boundaries and anchors', () => {
  it('reads an anchor as a boundary, a missing clip as the end', () => {
    expect(boundaryOf({ before: 'a' }, ids)).toBe(0);
    expect(boundaryOf({ before: 'c' }, ids)).toBe(2);
    expect(boundaryOf({ before: 'b', next: 'c' }, ids)).toBe(1);
    expect(boundaryOf(END, ids)).toBe(3);
    expect(boundaryOf({ before: 'gone' }, ids)).toBe(3);
  });

  it('reads an anchor whose clip went as its next clip’s boundary, as a take lands', () => {
    // `before` deleted before the recorder first saw the clips: `cursorAfterRemoval` keeps the
    // anchor, and the cursor shows the place `insertSegments` puts the take, before `next`.
    expect(boundaryOf({ before: 'gone', next: 'b' }, ids)).toBe(1);
    expect(boundaryOf({ before: 'gone', next: 'c' }, ['a', 'c'])).toBe(1);
    expect(boundaryOf({ before: 'gone', next: 'also-gone' }, ids)).toBe(3);
    // Its own clip, while there, wins over `next`.
    expect(boundaryOf({ before: 'c', next: 'a' }, ids)).toBe(2);
    // Its chip and VoiceOver say so too, not "at the end".
    const kept = cursorAfterRemoval({ before: 'gone', next: 'b' }, [], ids);
    const clips = [
      { label: '1', durationMs: 1000 },
      { label: '2', durationMs: 2000 },
      { label: '3', durationMs: 500 },
    ];
    expect(cursorA11yValue(boundaryOf(kept, ids), clips)).toBe(
      'between Beat 1 and Beat 2, at 0:01',
    );
    expect(insertChipText(boundaryOf(kept, ids), clips)).toBe(
      'Adding at 0:01 · between Beat 1 and Beat 2',
    );
  });

  it('writes a boundary before its clip (with the clip after it), the end after the last', () => {
    expect([0, 1, 2, 3].map((k) => anchorAtBoundary(k, ids))).toEqual([
      { before: 'a', next: 'b' },
      { before: 'b', next: 'c' },
      { before: 'c' },
      END,
    ]);
    expect(anchorAtBoundary(0, [])).toEqual(END);
  });

  it('steps one boundary at a time (VoiceOver adjust), held to the strip', () => {
    expect(stepBoundary(1, 1, 3)).toBe(2);
    expect(stepBoundary(1, -1, 3)).toBe(0);
    expect(stepBoundary(0, -1, 3)).toBe(0);
    expect(stepBoundary(3, 1, 3)).toBe(3);
    expect(stepBoundary(1.5, -1, 3)).toBe(1);
    expect(stepBoundary(1.5, 1, 3)).toBe(2);
  });

  it('keeps an editor inside point while rows load and until its first split lands', () => {
    expect(cursorAfterRemoval(exact, [], [])).toBe(exact);
    expect(cursorAfterRemoval(exact, [], ids)).toBe(exact);
    expect(cursorAfterRemoval(exact, ids, ids)).toBe(exact);
    expect(cursorAfterReorder(exact, ids, ['c', 'b', 'a'])).toBe(exact);
    expect(cursorAfterRemoval(exact, ids, ['a', 'b', 'x', 'b-right', 'c'])).toEqual({
      before: 'b-right',
      next: 'c',
    });
    // Deleting the original is stale; the take must fail rather than land at another boundary.
    expect(cursorBeforeDelete(exact, ids, 'b')).toBe(exact);
  });

  it('shows the pending point inside its thumbnail and announces its exact time', () => {
    const clips = [
      { label: '1', durationMs: 1000 },
      { label: '2', title: 'River crossing', durationMs: 2000 },
      { label: '3', durationMs: 500 },
    ];
    expect(cursorPosition(exact, ids, clips)).toBe(1.5);
    expect(insertChipForAnchor(exact, ids, clips)).toBe('Adding at 0:02 · inside River crossing');
    expect(cursorA11yForAnchor(exact, ids, clips)).toBe('inside River crossing, at 0:02');
    expect(cursorA11yForAnchor(exact, ['a', 'c'], [clips[0], clips[2]])).toBe(
      'Insertion target unavailable. Move the insert point.',
    );
  });
});

describe('Edit, to the editor', () => {
  it('goes back to an editor at the clip tapped, else at the cursor', () => {
    expect(editAnchor({ clipId: 'b' })).toEqual({ before: 'b' });
    expect(editAnchor({ anchor: { before: 'b', next: 'c' } })).toEqual({ before: 'b', next: 'c' });
    expect(editAnchor({ anchor: END })).toEqual(END);
    expect(editAnchor({ anchor: exact })).toBe(exact);
  });

  it('puts the editor’s playhead where its "+" adds what the cursor would', () => {
    // a 0–1000, b 1000–3000, c 3000–4000 in the editor; through the route param, as a new
    // editor reads it.
    const starts = [0, 1000, 3000];
    for (const k of [0, 1, 2, 3]) {
      const cursor = anchorFromRouteParam(anchorToRouteParam(anchorAtBoundary(k, ids)));
      // The editor clamps the end to its last frame, as a seek there lands.
      const ms = Math.min(timeAtAnchor(cursor, ids, starts, 4000), 3999);
      expect(boundaryOf(anchorForPlayhead(ids, starts, 4000, ms), ids)).toBe(k);
    }
  });
});

describe('geometry', () => {
  it('puts each boundary in the middle of its gap', () => {
    expect([0, 1, 2, 3].map((k) => boundaryX(k, g))).toEqual([9, 65, 121, 177]);
  });

  it('snaps an x to the nearest boundary, never past either end', () => {
    expect(nearestBoundary(0, 3, g)).toBe(0);
    expect(nearestBoundary(36, 3, g)).toBe(0); // first half of clip a
    expect(nearestBoundary(38, 3, g)).toBe(1); // its second half
    expect(nearestBoundary(65, 3, g)).toBe(1);
    expect(nearestBoundary(150, 3, g)).toBe(3);
    expect(nearestBoundary(1000, 3, g)).toBe(3);
    expect(nearestBoundary(-50, 3, g)).toBe(0);
  });

  it('tells a touch on a clip from one in a gap or a lane', () => {
    expect(onClip(30, 50, 3, g)).toBe(true); // clip a
    expect(onClip(65, 50, 3, g)).toBe(false); // the gap between a and b
    expect(onClip(30, 10, 3, g)).toBe(false); // the lane above a
    expect(onClip(30, 90, 3, g)).toBe(false); // the lane below a
    expect(onClip(5, 50, 3, g)).toBe(false); // the inset before a
    expect(onClip(190, 50, 3, g)).toBe(false); // past the last clip
  });

  it('scrolls new clips into view by as little as it can', () => {
    // A 200-wide view of 600 of content, at 0.
    expect(scrollToShow(0, 200, 600, 50, 150)).toBeNull();
    expect(scrollToShow(0, 200, 600, 300, 380)).toBe(180);
    expect(scrollToShow(300, 200, 600, 100, 150)).toBe(100);
    // Held to the content.
    expect(scrollToShow(0, 200, 600, 500, 700)).toBe(400);
    expect(scrollToShow(100, 200, 600, -20, 40)).toBe(0);
  });

  it('shows the end of a range wider than the view, where the cursor is', () => {
    // Ten clips copied in at the start, scrolled to 400 of a 300-wide view: the range (-3 … 581)
    // ends in view, and its end stays in view rather than its start (the cursor at 569).
    const target = scrollToShow(400, 300, 1200, -3, 581);
    expect(target).toBe(281);
    expect(569).toBeGreaterThanOrEqual(target!);
    expect(569).toBeLessThanOrEqual(target! + 300);
    // From before it, or past it, the same.
    expect(scrollToShow(0, 300, 1200, -3, 581)).toBe(281);
    expect(scrollToShow(900, 300, 1200, -3, 581)).toBe(281);
    // Already there: no scroll. Held to the content.
    expect(scrollToShow(281, 300, 1200, -3, 581)).toBeNull();
    expect(scrollToShow(0, 300, 1200, 400, 1300)).toBe(900);
  });

  it('scrolls the strip only while the dragged cursor is near an edge, faster deeper in', () => {
    const vw = 300;
    const pad = 14;
    expect(edgeScrollSpeed(150, vw, pad)).toBe(0);
    expect(edgeScrollSpeed(pad + EDGE_ZONE + 1, vw, pad)).toBe(0);
    expect(edgeScrollSpeed(pad, vw, pad)).toBe(-MAX_SCROLL_SPEED);
    expect(edgeScrollSpeed(-40, vw, pad)).toBe(-MAX_SCROLL_SPEED);
    expect(edgeScrollSpeed(vw, vw, pad)).toBe(MAX_SCROLL_SPEED);
    expect(edgeScrollSpeed(vw - pad - EDGE_ZONE / 2, vw, pad)).toBeCloseTo(MAX_SCROLL_SPEED / 2);
  });
});

describe('copy', () => {
  const clips = [
    { label: '1', durationMs: 3200 },
    { label: '7', durationMs: 1000 },
    { label: null, durationMs: 500 },
  ];

  it('names places by the clips’ labels, or their place when unlabelled', () => {
    expect(insertPlace(0, clips)).toBe('before Beat 1');
    expect(insertPlace(1, clips)).toBe('between Beat 1 and Beat 7');
    expect(insertPlace(2, clips)).toBe('between Beat 7 and Beat 3');
    expect(insertPlace(3, clips)).toBe('at the end');
  });

  it('counts the recorded time before the cursor', () => {
    expect(timeAtBoundary(0, clips)).toBe(0);
    expect(timeAtBoundary(2, clips)).toBe(4200);
    expect(timeAtBoundary(9, clips)).toBe(4700);
  });

  it('writes the chip, and none at the end', () => {
    expect(insertChipText(1, clips)).toBe('Adding at 0:03 · between Beat 1 and Beat 7');
    expect(insertChipText(0, clips)).toBe('Adding at 0:00 · before Beat 1');
    expect(insertChipText(3, clips)).toBeNull();
  });

  it('gives VoiceOver the place and the time', () => {
    expect(cursorA11yValue(1, clips)).toBe('between Beat 1 and Beat 7, at 0:03');
    expect(cursorA11yValue(3, clips)).toBe('at the end');
  });
});

describe('following the draft', () => {
  it('keeps its place when its clip is deleted (a retake, or a delete in the editor)', () => {
    expect(cursorAfterRemoval({ before: 'b' }, ids, ['a', 'c'])).toEqual({ before: 'c' });
    expect(cursorAfterRemoval({ before: 'c' }, ids, ['a', 'b'])).toEqual(END);
    expect(cursorAfterRemoval({ before: 'a' }, ids, ['c'])).toEqual({ before: 'c' });
  });

  it('a delete of another clip keeps its clip, its next clip brought up to date', () => {
    const cursor = { before: 'a', next: 'b' };
    expect(cursorAfterRemoval(cursor, ids, ['a', 'b'])).toEqual(cursor);
    expect(cursorAfterRemoval(cursor, ids, ['a', 'c'])).toEqual({ before: 'a', next: 'c' });
    expect(cursorAfterRemoval(cursor, ids, ['a'])).toEqual({ before: 'a' });
  });

  it('a clip it never saw (the list not loaded yet) leaves it alone', () => {
    const cursor = { before: 'b' };
    expect(cursorAfterRemoval(cursor, [], [])).toBe(cursor);
    expect(cursorAfterRemoval(END, ids, [])).toBe(END);
  });

  it('keeps its boundary across a reorder', () => {
    expect(cursorAfterReorder({ before: 'b' }, ids, ['c', 'a', 'b'])).toEqual({
      before: 'a',
      next: 'b',
    });
    expect(cursorAfterReorder(END, ids, ['c', 'a', 'b'])).toEqual(END);
  });

  it('moves off a clip the trash is about to delete (the retake, the cursor’s own clip)', () => {
    // a b c, cursor before c; b (the take before it) trashed: it stays before c.
    expect(cursorBeforeDelete({ before: 'c' }, ids, 'b')).toEqual({ before: 'c' });
    // Its own clip trashed: before the next.
    expect(cursorBeforeDelete({ before: 'a', next: 'b' }, ids, 'a')).toEqual({
      before: 'b',
      next: 'c',
    });
    expect(cursorBeforeDelete({ before: 'b' }, ids, 'b')).toEqual({ before: 'c' });
    expect(cursorBeforeDelete({ before: 'c' }, ids, 'c')).toEqual(END);
    expect(cursorBeforeDelete(END, ids, 'c')).toBe(END);
  });
});

describe('the order on screen after a drop', () => {
  const stored = ['a', 'b', 'c'];
  const base = { clips: 'v1' };

  it('goes by the dropped order until the draft’s clips change', () => {
    const pending = { base, ids: ['c', 'a', 'b'] };
    expect(orderShown(base, stored, pending)).toEqual(['c', 'a', 'b']);
    // The live query caught up (a new list, in the dropped order or not): the draft's.
    expect(orderShown({ clips: 'v2' }, ['c', 'a', 'b'], pending)).toEqual(['c', 'a', 'b']);
    expect(orderShown({ clips: 'v2' }, ['a', 'c', 'b'], pending)).toEqual(['a', 'c', 'b']);
    expect(orderShown(base, stored, null)).toBe(stored);
  });

  it('a cursor kept across a reorder is drawn at its boundary in the order on screen', () => {
    const dropped = ['c', 'a', 'b'];
    const anchor = cursorAfterReorder({ before: 'b' }, stored, dropped); // was at boundary 1
    const shown = orderShown(base, stored, { base, ids: dropped });
    expect(boundaryOf(anchor, shown)).toBe(1);
    expect(
      insertChipText(
        boundaryOf(anchor, shown),
        shown.map((label) => ({ label, durationMs: 1000 })),
      ),
    ).toBe('Adding at 0:01 · between Beat c and Beat a');
    // Against the stored order, not caught up yet, it would be drawn a boundary off.
    expect(boundaryOf(anchor, stored)).toBe(0);
    // A tap maps against the order on screen too.
    expect(anchorAtBoundary(2, shown)).toEqual({ before: 'b' });
  });
});
