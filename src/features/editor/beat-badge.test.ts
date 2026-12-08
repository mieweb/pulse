import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { BeatBadge } from './beat-badge';

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  StyleSheet: { create: (styles: unknown) => styles },
}));

function visibleText(node: ReactNode): string[] {
  if (typeof node === 'string') return [node];
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return Children.toArray(node.props.children).flatMap(visibleText);
}

it.each([
  { timeline: false, title: 'Morning light', expected: ['Morning light'] },
  { timeline: true, title: 'Morning light', expected: ['7', 'Morning light'] },
  { timeline: false, title: null, expected: ['7'] },
  { timeline: true, title: null, expected: ['7'] },
])('labels tiles with timeline=$timeline and title=$title', ({ timeline, title, expected }) => {
  expect(visibleText(BeatBadge({ label: '7', title, timeline }))).toEqual(expected);
});
