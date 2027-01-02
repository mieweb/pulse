import { Children, isValidElement, type ReactNode, useRef, useState } from 'react';
import {
  ActivityIndicator,
  I18nManager,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewProps,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { Accent, MaxTextScale } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { EDGE_SLACK, nextPageStart, partialChildren, type Span } from './tool-row-fit';
import { speedLabel } from './timeline-geometry';
import type { ClipAudio } from './track-audio';

export const TOOLBAR_HEIGHT = 60;
const FLIP_ICON = 'arrow.left.and.right.righttriangle.left.righttriangle.right';

type Tool = {
  key: string;
  label: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  icon?: IconName;
  /** A text glyph instead of an icon (the speed). */
  text?: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
  selected?: boolean;
  /** Working on it: a spinner in place of the glyph (still tappable). */
  busy?: boolean;
  /** A tip's anchor, laid over the glyph. */
  tip?: ReactNode;
};

function ToolButton({ tool }: { tool: Tool }) {
  const theme = useTheme();
  const color = tool.destructive || tool.selected ? Accent : theme.text;
  return (
    <Pressable
      onPress={tool.onPress}
      disabled={tool.disabled}
      accessibilityRole="button"
      accessibilityLabel={tool.accessibilityLabel ?? tool.label}
      accessibilityHint={tool.accessibilityHint}
      accessibilityState={{ disabled: !!tool.disabled, busy: !!tool.busy, selected: tool.selected }}
      style={({ pressed }) => [
        styles.tool,
        tool.disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      <View style={styles.glyph}>
        {tool.busy ? (
          <ActivityIndicator size="small" color={color} />
        ) : tool.text ? (
          <Text style={[styles.glyphText, { color }]} maxFontSizeMultiplier={1.3}>
            {tool.text}
          </Text>
        ) : (
          tool.icon && <Icon name={tool.icon} size={20} weight="medium" tintColor={color} />
        )}
        {tool.tip}
      </View>
      <Text
        style={[styles.label, { color }]}
        numberOfLines={1}
        maxFontSizeMultiplier={MaxTextScale}>
        {tool.label}
      </Text>
    </Pressable>
  );
}

/**
 * Scroll with a gesture or a button; Done remains reachable without a required swipe. Only whole
 * tools show: one the viewport cuts is hidden until it scrolls fully into view, and More pages to
 * the first tool not shown whole.
 */
function ScrollableTools({
  children,
  contentContainerStyle = styles.scrollTools,
}: {
  children: ReactNode;
  contentContainerStyle?: ScrollViewProps['contentContainerStyle'];
}) {
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const spans = useRef<(Span | undefined)[]>([]);
  const size = useRef({ viewport: 0, content: 0 });
  const [contentWidth, setContentWidth] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [atEnd, setAtEnd] = useState(false);
  const [hidden, setHidden] = useState<readonly boolean[]>([]);
  const rtl = I18nManager.isRTL;
  const androidRTL = Platform.OS === 'android' && rtl;
  const items = Children.toArray(children);
  const updateHidden = () => {
    const next = partialChildren(
      spans.current.slice(0, items.length),
      offset.current,
      size.current.viewport,
      size.current.content,
      rtl,
    );
    setHidden((previous) =>
      previous.length === next.length && previous.every((h, i) => h === next[i]) ? previous : next,
    );
  };
  return (
    <>
      <ScrollView
        ref={scroll}
        horizontal
        style={styles.scroll}
        contentContainerStyle={contentContainerStyle}
        onLayout={(event) => {
          size.current.viewport = event.nativeEvent.layout.width;
          setViewportWidth(size.current.viewport);
          updateHidden();
        }}
        onContentSizeChange={(width) => {
          size.current.content = width;
          setContentWidth(width);
          updateHidden();
        }}
        onScroll={({ nativeEvent }) => {
          const end = Math.max(
            0,
            nativeEvent.contentSize.width - nativeEvent.layoutMeasurement.width,
          );
          // Android uses physical offsets; iOS Fabric already reports logical RTL offsets.
          offset.current = androidRTL
            ? end - nativeEvent.contentOffset.x
            : nativeEvent.contentOffset.x;
          // Same slack as the hiding rule, so First only shows once the last tool is whole.
          setAtEnd(offset.current >= end - EDGE_SLACK);
          updateHidden();
        }}
        scrollEventThrottle={16}>
        {items.map((child, i) => (
          <View
            key={isValidElement(child) && child.key != null ? child.key : i}
            style={[styles.item, hidden[i] && styles.offPage]}
            pointerEvents={hidden[i] ? 'none' : 'box-none'}
            onLayout={({ nativeEvent }) => {
              spans.current[i] = { x: nativeEvent.layout.x, width: nativeEvent.layout.width };
              updateHidden();
            }}>
            {child}
          </View>
        ))}
      </ScrollView>
      {contentWidth > viewportWidth + 1 && (
        <ToolButton
          tool={{
            key: 'scroll',
            label: atEnd ? 'First' : 'More',
            accessibilityLabel: atEnd ? 'Show first tools' : 'Show more tools',
            icon: 'ellipsis',
            onPress: () => {
              const end = Math.max(0, contentWidth - viewportWidth);
              // The first tool not shown whole starts the next page (half a page on if unmeasured).
              const start = nextPageStart(
                spans.current.slice(0, items.length),
                offset.current,
                viewportWidth,
                contentWidth,
                rtl,
              );
              const next = Math.min(end, start ?? offset.current + Math.max(44, viewportWidth / 2));
              const target = atEnd ? 0 : next;
              scroll.current?.scrollTo({ x: androidRTL ? end - target : target, animated: true });
            },
          }}
        />
      )}
    </>
  );
}

function splitTool(canSplit: boolean, onSplit: () => void): Tool {
  return {
    key: 'split',
    label: 'Split',
    accessibilityLabel: 'Split at playhead',
    icon: 'scissors',
    onPress: onSplit,
    disabled: !canSplit,
  };
}

/** The clip under the playhead's tools (edit mode). */
type Props = {
  hook?: Pick<Tool, 'onPress' | 'disabled'>;
  onSource?: () => void;
  beatTitle: string | null;
  onTitle?: () => void;
  audio: ClipAudio;
  muteDisabled: boolean;
  speed: number;
  editable: boolean;
  edited: boolean;
  canSplit: boolean;
  busy: boolean;
  onSplit: () => void;
  onFlip: () => void;
  onRotate: () => void;
  stabilized?: boolean;
  onStabilize?: () => void;
  onCrop: () => void;
  onMute: () => void;
  onSpeed: () => void;
  onCopy: () => void;
  onDuplicate?: () => void;
  onReset: () => void;
  onDelete: () => void;
  /** Leave edit mode. */
  onDone: () => void;
};

function clipAudioTool(p: Props): Tool {
  if (p.audio === 'missing') {
    return { key: 'mute', label: 'No audio', icon: 'minus', disabled: true, onPress: p.onMute };
  }
  const muted = p.audio === 'muted';
  return {
    key: 'mute',
    label: muted ? 'Unmute' : 'Mute',
    accessibilityLabel: muted ? 'Unmute clip' : 'Mute clip',
    icon: muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill',
    selected: muted,
    onPress: p.onMute,
    disabled: p.muteDisabled,
  };
}

/** Frequent edits come first; ✓ and the tools scroll together across the full row. */
export function ClipToolbar(p: Props) {
  const theme = useTheme();
  const tools: Tool[] = [
    {
      key: 'title',
      label: 'Beat title',
      icon: 'pencil',
      onPress: () => p.onTitle?.(),
      disabled: !p.onTitle,
    },
    clipAudioTool(p),
    {
      key: 'delete',
      label: 'Delete',
      accessibilityLabel: 'Delete clip',
      icon: 'trash',
      onPress: p.onDelete,
      destructive: true,
    },
    splitTool(p.canSplit, p.onSplit),
    {
      key: 'speed',
      label: 'Speed',
      accessibilityLabel: `Speed, ${speedLabel(p.speed)}`,
      text: speedLabel(p.speed),
      onPress: p.onSpeed,
      disabled: !p.editable,
    },
    {
      key: 'duplicate',
      label: 'Duplicate',
      accessibilityLabel: 'Duplicate beat',
      icon: 'doc.on.doc',
      onPress: () => p.onDuplicate?.(),
      disabled: !p.onDuplicate,
    },
    {
      key: 'copy',
      label: 'Copy',
      accessibilityLabel: 'Copy beat',
      icon: 'doc.on.doc',
      onPress: p.onCopy,
    },
    {
      key: 'reset',
      label: 'Reset',
      icon: 'arrow.counterclockwise',
      onPress: p.onReset,
      disabled: !p.edited,
    },
    ...(p.onStabilize
      ? [
          {
            key: 'stabilize',
            label: p.stabilized ? 'Edit stabilization' : 'Stabilize',
            text: p.stabilized ? '🔒' : '◎',
            onPress: p.onStabilize,
            disabled: !p.editable,
          },
        ]
      : []),
    { key: 'crop', label: 'Crop', icon: 'crop', onPress: p.onCrop, disabled: !p.editable },
    { key: 'flip', label: 'Flip', icon: FLIP_ICON, onPress: p.onFlip, disabled: !p.editable },
    {
      key: 'rotate',
      label: 'Rotate',
      icon: 'rotate.left',
      onPress: p.onRotate,
      disabled: !p.editable,
    },
  ];
  if (p.hook) tools.splice(1, 0, hookTool(p.hook));
  if (p.onSource)
    tools.unshift({
      key: 'source',
      label: 'Original',
      accessibilityLabel: 'Watch original Pulse',
      icon: 'play.fill',
      onPress: p.onSource,
    });
  return (
    <View>
      {!!p.beatTitle && (
        <Text
          testID="editor.beat-title.selected"
          numberOfLines={2}
          maxFontSizeMultiplier={MaxTextScale}
          style={[styles.beatTitle, { color: theme.text }]}>
          {p.beatTitle}
        </Text>
      )}
      <View style={styles.row}>
        <ScrollableTools>
          <DoneButton label="Done editing" onPress={p.onDone} />
          {tools.map((t) => (
            <ToolButton key={t.key} tool={{ ...t, disabled: p.busy || t.disabled }} />
          ))}
        </ScrollableTools>
      </View>
    </View>
  );
}

/** ✓: back to the main tools. */
function DoneButton({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={[styles.done, { backgroundColor: theme.backgroundElement }]}>
      <Icon name="checkmark" size={18} weight="semibold" tintColor={theme.text} />
    </Pressable>
  );
}

/** The speed micro-mode: every speed one tap away, applied at once; ✓ goes back to the tools. */
export function SpeedRow({
  speeds,
  speed,
  onPick,
  onDone,
}: {
  speeds: readonly number[];
  speed: number;
  onPick: (speed: number) => void;
  onDone: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <ScrollableTools contentContainerStyle={styles.chips}>
        <DoneButton label="Done" onPress={onDone} />
        {speeds.map((s) => {
          const on = Math.abs(s - speed) < 0.0001;
          return (
            <Pressable
              key={s}
              onPress={() => onPick(s)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={[styles.chip, { backgroundColor: on ? theme.text : theme.backgroundElement }]}>
              <Text
                style={[styles.chipText, { color: on ? theme.background : theme.text }]}
                maxFontSizeMultiplier={MaxTextScale}>
                {speedLabel(s)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollableTools>
    </View>
  );
}

function hookTool(action: Pick<Tool, 'onPress' | 'disabled'>): Tool {
  return {
    key: 'hook',
    label: 'Hook',
    accessibilityHint: 'Moves the current beat to the front and marks it as the hook.',
    text: '★',
    ...action,
  };
}

/** Outside the modes: split directly, or open Edit/Captions (✓ there comes back). */
export function MainToolbar({
  hook,
  canEdit,
  onEdit,
  canSplit,
  onSplit,
  captionsBusy,
  onCaptions,
  onTranscript,
  onDescription,
  titleCard,
  sharing,
  tip,
}: {
  hook?: Pick<Tool, 'onPress' | 'disabled'>;
  /** Some clip can be edited (the draft has clips). */
  canEdit: boolean;
  /** Edit mode, on the clip under the playhead. */
  onEdit: () => void;
  /** Split the clip under the playhead without entering Edit. */
  canSplit: boolean;
  onSplit: () => void;
  /** The model downloading, or clips being transcribed. */
  captionsBusy: boolean;
  onCaptions: () => void;
  onTranscript: () => void;
  onDescription?: () => void;
  titleCard?: {
    onPress: () => void;
    onOptions: () => void;
    disabled: boolean;
    selected: boolean;
    cut: boolean;
  };
  sharing?: { label: string; hint: string; onPress: () => void; disabled: boolean };
  tip?: ReactNode;
}) {
  const tools: Tool[] = [
    { key: 'edit', label: 'Edit', icon: 'pencil', onPress: onEdit, disabled: !canEdit },
    {
      key: 'description',
      label: 'Description',
      icon: 'doc.text',
      onPress: () => onDescription?.(),
      disabled: !onDescription,
    },
    {
      key: 'transcript',
      label: 'Transcript',
      icon: 'text.alignleft',
      onPress: onTranscript,
      disabled: !canEdit,
    },
    splitTool(canSplit, onSplit),
    {
      key: 'captions',
      label: 'Captions',
      icon: 'captions.bubble',
      onPress: onCaptions,
      busy: captionsBusy,
      tip,
    },
  ];
  if (titleCard)
    tools.splice(
      1,
      0,
      {
        key: 'title-card',
        label: 'Title card',
        icon: 'photo.on.rectangle',
        accessibilityLabel: titleCard.cut ? 'Title card, frame removed' : 'Title card',
        accessibilityHint: 'Saves the current frame as the video and link preview.',
        onPress: titleCard.onPress,
        disabled: titleCard.disabled,
        selected: titleCard.selected,
      },
      {
        key: 'card-options',
        label: 'Card options',
        icon: 'slider.horizontal.3',
        accessibilityLabel: 'Title card options',
        accessibilityHint:
          'Preview the saved card, choose a photo, clear the card or watch the lesson.',
        onPress: titleCard.onOptions,
        disabled: titleCard.disabled,
      },
    );
  if (hook) tools.splice(1, 0, hookTool(hook));
  if (sharing)
    tools.push({
      key: 'sharing',
      label: sharing.label,
      icon: 'person.2',
      accessibilityHint: sharing.hint,
      onPress: sharing.onPress,
      disabled: sharing.disabled,
    });
  return (
    <View style={styles.row}>
      <ScrollableTools contentContainerStyle={styles.mainTools}>
        {tools.map((t) => (
          <ToolButton key={t.key} tool={t} />
        ))}
      </ScrollableTools>
    </View>
  );
}

/**
 * The captions tools: Edit and Delete act on the tapped word; Split and Merge on the sentence
 * under the playhead (Split cuts it at the word boundary nearest the playhead; Merge joins it with
 * the next one, or the two either side of a gap); then the model and Reset.
 */
export function CaptionToolbar(p: {
  /** A word is selected (tapped): what Edit and Delete act on. */
  hasWord: boolean;
  busy: boolean;
  canSplit: boolean;
  canMerge: boolean;
  /** Some clip's captions were edited. */
  edited: boolean;
  onDone: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onSplit: () => void;
  onMerge: () => void;
  onModel: () => void;
  onReset: () => void;
}) {
  const tools: Tool[] = [
    { key: 'edit', label: 'Edit', icon: 'pencil', onPress: p.onEdit, disabled: !p.hasWord },
    { key: 'split', label: 'Split', icon: 'scissors', onPress: p.onSplit, disabled: !p.canSplit },
    {
      key: 'merge',
      label: 'Merge',
      icon: 'arrow.triangle.merge',
      onPress: p.onMerge,
      disabled: !p.canMerge,
    },
    { key: 'model', label: 'Model', icon: 'wand.and.stars', onPress: p.onModel },
    {
      key: 'reset',
      label: 'Reset',
      icon: 'arrow.counterclockwise',
      onPress: p.onReset,
      disabled: !p.edited,
    },
    {
      key: 'delete',
      label: 'Hide word',
      accessibilityLabel: 'Hide selected caption word',
      accessibilityHint: 'Changes captions only. Keeps the recorded audio and video.',
      icon: 'trash',
      onPress: p.onDelete,
      disabled: !p.hasWord,
      destructive: true,
    },
  ];
  return (
    <View style={styles.row}>
      <ScrollableTools>
        <DoneButton label="Done with captions" onPress={p.onDone} disabled={p.busy} />
        {tools.map((t) => (
          <ToolButton key={t.key} tool={{ ...t, disabled: p.busy || t.disabled }} />
        ))}
      </ScrollableTools>
    </View>
  );
}

/** A caption's words, typed (✓ keeps them, ✕ leaves them as they were). */
export function CaptionTextBar({
  initial,
  onDone,
  onCancel,
  onChange,
}: {
  initial: string;
  onDone: (text: string) => void;
  onCancel: () => void;
  /** The text as it's typed (so a tap elsewhere can keep it). */
  onChange?: (text: string) => void;
}) {
  const theme = useTheme();
  const [text, setText] = useState(initial);
  return (
    <View style={styles.row}>
      <Pressable
        onPress={onCancel}
        accessibilityRole="button"
        accessibilityLabel="Cancel"
        style={[styles.done, { backgroundColor: theme.backgroundElement }]}>
        <Icon name="xmark" size={16} weight="semibold" tintColor={theme.text} />
      </Pressable>
      <TextInput
        value={text}
        onChangeText={(t) => {
          setText(t);
          onChange?.(t);
        }}
        autoFocus
        multiline={false}
        returnKeyType="done"
        onSubmitEditing={() => onDone(text)}
        placeholder="Caption"
        placeholderTextColor={theme.textSecondary}
        accessibilityLabel="Caption text"
        style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
      />
      <Pressable
        onPress={() => onDone(text)}
        accessibilityRole="button"
        accessibilityLabel="Done"
        style={[styles.done, styles.doneEnd, { backgroundColor: theme.text }]}>
        <Icon name="checkmark" size={18} weight="semibold" tintColor={theme.background} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  beatTitle: { paddingHorizontal: 12, textAlign: 'center', fontSize: 15, fontWeight: '600' },
  row: {
    minHeight: TOOLBAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    paddingHorizontal: 4,
  },
  mainTools: { flexGrow: 1, alignItems: 'center', justifyContent: 'space-evenly', gap: 4 },
  scroll: { flex: 1, minWidth: 0 },
  scrollTools: { flexGrow: 1, gap: 8, justifyContent: 'space-evenly', alignItems: 'center' },
  // A ScrollableTools child's wrapper; the tools inside don't shrink either.
  item: { flexShrink: 0 },
  // Cut by the viewport's edge: hidden until it scrolls fully into view.
  offPage: { opacity: 0 },
  input: { flex: 1, height: 40, borderRadius: 20, paddingHorizontal: 16, fontSize: 16 },
  doneEnd: { marginRight: 0, marginLeft: 8 },
  // Gaps let a swipe begin without activating a tool.
  tool: {
    minWidth: 52,
    minHeight: 44,
    flexShrink: 0,
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  disabled: { opacity: 0.35 },
  pressed: { opacity: 0.6 },
  glyph: { minHeight: 24, justifyContent: 'center', alignItems: 'center' },
  glyphText: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  label: { fontSize: 11, fontWeight: '500' },
  done: {
    width: 44,
    height: 44,
    borderRadius: 22,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chips: { gap: 8, alignItems: 'center', paddingRight: 8 },
  chip: {
    minHeight: 44,
    minWidth: 52,
    paddingHorizontal: 12,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
