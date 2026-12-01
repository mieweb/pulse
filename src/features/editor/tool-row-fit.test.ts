import { describe, expect, it } from '@jest/globals';

import { nextPageStart, partialChildren } from './tool-row-fit';

// Done (44) then three 52-wide tools, 8 apart: 0–44, 52–104, 112–164, 172–224.
const spans = [
  { x: 0, width: 44 },
  { x: 52, width: 52 },
  { x: 112, width: 52 },
  { x: 172, width: 52 },
];

describe('partialChildren', () => {
  it('hides the tool the viewport cuts beside More', () => {
    expect(partialChildren(spans, 0, 150, 224, false)).toEqual([false, false, true, true]);
  });

  it('hides a tool cut at the leading edge after scrolling', () => {
    expect(partialChildren(spans, 60, 150, 224, false)).toEqual([true, true, false, true]);
    expect(partialChildren(spans, 74, 150, 224, false)).toEqual([true, true, false, false]);
  });

  it('hides nothing while everything fits', () => {
    expect(partialChildren(spans, 0, 224, 224, false)).toEqual([false, false, false, false]);
  });

  it('mirrors physical spans in a right-to-left row', () => {
    // Laid out from the right: Done at 180–224, then 120–172, 60–112, 0–52.
    const rtl = [
      { x: 180, width: 44 },
      { x: 120, width: 52 },
      { x: 60, width: 52 },
      { x: 0, width: 52 },
    ];
    expect(partialChildren(rtl, 0, 150, 224, true)).toEqual([false, false, true, true]);
  });

  it('leaves a child that has not been laid out yet shown', () => {
    expect(partialChildren([undefined, spans[1]], 0, 50, 224, false)).toEqual([false, true]);
  });
});

describe('nextPageStart', () => {
  it('starts the next page at the first tool not shown whole', () => {
    expect(nextPageStart(spans, 0, 150, 224, false)).toBe(112);
    expect(nextPageStart(spans, 112, 150, 300, false)).toBeNull();
  });

  it('reads right-to-left rows from the start edge', () => {
    const rtl = [
      { x: 180, width: 44 },
      { x: 120, width: 52 },
      { x: 60, width: 52 },
      { x: 0, width: 52 },
    ];
    expect(nextPageStart(rtl, 0, 150, 224, true)).toBe(112);
  });
});
