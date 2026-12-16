import { describe, expect, it, jest } from '@jest/globals';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { Platform } from 'react-native';

import { hasAndroidGlyph, Icon } from './icon';

jest.mock('expo-symbols', () => ({ SymbolView: 'SymbolView' }));
// Every Lucide export as a stand-in component: the map's keys are what's under test.
jest.mock('lucide-react-native', () => new Proxy({}, { get: (_, key) => String(key) }));
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('@/hooks/use-text-scale', () => ({ useTextScale: () => 1 }));

it.each(['ios', 'android', 'web'] as const)('renders Snap as a horseshoe magnet on %s', (os) => {
  const platform = jest.replaceProperty(Platform, 'OS', os);
  try {
    expect(Icon({ name: 'magnet', size: 16, weight: 'semibold', tintColor: '#fff' })).toMatchObject(
      {
        type: 'Magnet',
        props: { size: 16, strokeWidth: 2.5, color: '#fff' },
      },
    );
  } finally {
    platform.restore();
  }
});

it.each(['ios', 'android', 'web'] as const)(
  'uses opposite corner brackets for full screen on %s',
  (os) => {
    const platform = jest.replaceProperty(Platform, 'OS', os);
    try {
      expect(Icon({ name: 'maximize' }).type).toBe('Maximize');
      expect(Icon({ name: 'minimize' }).type).toBe('Minimize');
    } finally {
      platform.restore();
    }
  },
);

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** String literals, less those compared against (`mode === 'dark'`) or indexing a type (`['name']`). */
const literals = (code: string) =>
  [...code.matchAll(/(===|!==|\[)?\s*(?:'([^'\n]+)'|"([^"\n]+)")/g)]
    .filter((m) => !m[1])
    .map((m) => m[2] ?? m[3]);

/** The end of the JSX expression or `{…}` value starting at `start`, by brace depth. */
function braceValue(code: string, start: number): string {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return code.slice(start, i + 1);
  }
  return code.slice(start);
}

/** A JSX prop's value: `{…}` or a double-quoted string. */
function propValue(code: string, start: number): string {
  return code[start] === '{'
    ? braceValue(code, start)
    : (code.slice(start).match(/^"[^"]*"/)?.[0] ?? '');
}

/** The props of each `<Icon …>` tag, up to the `>` that closes it outside any `{…}`. */
function iconTags(code: string): string[] {
  const tags: string[] = [];
  for (const match of code.matchAll(/<Icon\b/g)) {
    let depth = 0;
    let i = match.index! + match[0].length;
    for (; i < code.length; i++) {
      if (code[i] === '{') depth++;
      else if (code[i] === '}') depth--;
      else if (code[i] === '>' && depth === 0) break;
    }
    tags.push(code.slice(match.index, i));
  }
  return tags;
}

/**
 * The SF Symbol names written as literals in `code`: `<Icon name=…>`, `icon=` / `icon:` /
 * `symbol:` props and fields (including both sides of a ternary), and `Record<…, IconName>` maps.
 */
function symbolNames(code: string): string[] {
  const names: string[] = [];
  for (const tag of iconTags(code)) {
    const at = tag.search(/\bname=/);
    if (at >= 0) names.push(...literals(propValue(tag, at + 'name='.length)));
  }
  for (const match of code.matchAll(/\bicon=/g)) {
    names.push(...literals(propValue(code, match.index! + match[0].length)));
  }
  // A field's value runs to the end of its line or the next comma.
  for (const match of code.matchAll(/\b(?:icon|symbol)\??:\s*([^,\n]+)/g)) {
    names.push(...literals(match[1]));
  }
  // A constant typed as a symbol name.
  for (const match of code.matchAll(/(?:IconName|SymbolViewProps\['name'\])\s*=\s*([^;\n]+)/g)) {
    names.push(...literals(match[1]));
  }
  for (const match of code.matchAll(/IconName>\s*=\s*\{/g)) {
    names.push(...literals(braceValue(code, match.index! + match[0].length - 1)));
  }
  return names;
}

describe('Android icon glyphs', () => {
  it('finds names in every form the app writes them', () => {
    expect(
      symbolNames(`
        <Icon name="xmark" size={22} />
        <Icon
          name={I18nManager.isRTL ? 'chevron.right' : 'chevron.left'}
          tintColor={on ? theme.background : theme.text}
        />
        <CommandButton icon="slider.horizontal.3" label="Tools" />
        <StateMessage icon={busy ? 'hourglass' : "text.alignleft"} />
        const tool = { key: 'record', label: 'Record', icon: 'video.badge.plus' as const };
        const tip = { title: 'Record', symbol: 'video.fill', kind: 'callout' };
        const ICONS: Record<Kind, IconName> = { done: 'checkmark.circle.fill', info: 'info.circle' };
        const STABILIZATION_ICON: SymbolViewProps['name'] = 'gyroscope';
        <Icon name={mode === 'system' ? 'circle.lefthalf.filled' : 'moon.fill'} />
        type Action = { icon: SymbolViewProps['name'] };
      `).sort(),
    ).toEqual(
      [
        'xmark',
        'chevron.right',
        'chevron.left',
        'slider.horizontal.3',
        'hourglass',
        'text.alignleft',
        'video.badge.plus',
        'video.fill',
        'checkmark.circle.fill',
        'info.circle',
        'gyroscope',
        'circle.lefthalf.filled',
        'moon.fill',
      ].sort(),
    );
  });

  it('maps every SF Symbol the app uses to a Lucide glyph, not the fallback circle', () => {
    const missing = sourceFiles(SRC).flatMap((file) =>
      symbolNames(readFileSync(file, 'utf8'))
        .filter((name) => !hasAndroidGlyph(name))
        .map((name) => `${relative(SRC, file)}: ${name}`),
    );
    expect(missing).toEqual([]);
  });
});
