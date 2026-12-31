import { useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { ProjectThumbnail } from '@/components/project-thumbnail';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import {
  beatWarning,
  evaluateCut,
  hookRangeError,
  isHookDuration,
  TUTOR_FORMATS,
  type TutorFormat,
} from '@/core/tutor';
import { promoteHook } from '@/db/drafts';
import type { Segment } from '@/db/schema';
import { flushDraftWrites } from '@/features/editor/draft-writes';
import { useTheme } from '@/hooks/use-theme';
import { effMs, renderKey, type ClipWindow } from '@/utils/segment-window';
import { userMessage } from '@/utils/user-message';

import { BeatPreview } from './beat-preview';
import { adjustHookRange, initialHookRange } from './hook-range';
import { LessonPlayer, type LessonId } from './lessons';

const seconds = (ms: number) => (ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 });
const nameOf = (s: Segment) => s.title?.trim() || `Beat ${s.label || s.order + 1}`;

type Props = {
  segments: readonly Segment[];
  format: TutorFormat;
  enabled: boolean;
  initialId?: string;
  onRecord?: () => void;
  onEdit?: (id: string) => void;
  onClose: () => void;
  onSaved: () => void;
};

/** Shared by the voluntary editor tool and the standalone pre-export review. */
export function HookReview({
  segments,
  format,
  enabled,
  initialId,
  onRecord,
  onEdit,
  onClose,
  onSaved,
}: Props) {
  const theme = useTheme();
  const [lesson, setLesson] = useState<LessonId>();
  const [choice, setChoice] = useState<string | null | undefined>(
    initialId ?? (onRecord ? undefined : null),
  );
  const selected = segments.find((s) => s.id === choice);
  const cut = evaluateCut(segments);
  const guide = TUTOR_FORMATS[format];
  const [range, setRange] = useState<ClipWindow | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingNow = useRef(false);
  const { height } = useWindowDimensions();

  if (lesson) return <LessonPlayer lesson={lesson} onClose={() => setLesson(undefined)} />;
  const choose = (id?: string | null) => {
    setRange(null);
    setError('');
    setChoice(id);
  };
  const canGoBack = selected ? !initialId : choice !== undefined && !!onRecord;
  const back = () => {
    if (savingNow.current) return;
    if (!canGoBack) onClose();
    else choose(selected ? null : undefined);
  };
  const save = async (beat: Segment, window: ClipWindow) => {
    if (savingNow.current) return;
    savingNow.current = true;
    setSaving(true);
    setError('');
    try {
      await flushDraftWrites();
      await promoteHook(beat.draftId, beat.id, window, renderKey(beat));
      onSaved();
    } catch (e) {
      setError(userMessage(e, 'Couldn’t move that beat. Choose it again.', 'promote hook'));
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  };
  const duration = selected ? effMs(selected) : 0;
  const window = range ?? initialHookRange(duration, selected?.holdEndMs ?? 0);
  const invalid = selected && hookRangeError(selected, window);
  const hookLength = window.endMs - window.startMs;
  const long = selected && enabled && beatWarning(duration, format);
  const first = segments[0]?.id === selected?.id && window.startMs === 0;
  return (
    <>
      <ScrollView
        key={choice ?? String(choice)}
        style={styles.scroll}
        contentContainerStyle={styles.content}>
        <ThemedText type="subheadlineEmphasized" themeColor="textSecondary">
          {guide.title} · {seconds(cut.durationMs)} s
        </ThemedText>
        {selected ? (
          <>
            <ThemedText type="title2" accessibilityRole="header">
              {nameOf(selected)} · {seconds(duration)} s
            </ThemedText>
            <BeatPreview
              key={renderKey(selected)}
              segment={selected}
              {...window}
              height={Math.min(210, height * 0.23)}
            />
            {long && (
              <>
                <Link label="Why shorter?" onPress={() => setLesson('brevity')}>
                  <ThemedText type="headline">
                    {long === 'long' ? 'Is there a shorter letter in there?' : 'Keep it tight.'}
                  </ThemedText>
                  <ThemedText type="callout">
                    Could a still prove it? Split it into two ideas or say it in half the time.
                  </ThemedText>
                </Link>
                {onEdit && <Link label="Edit this beat" onPress={() => onEdit(selected.id)} />}
              </>
            )}
            <ThemedText type="callout">
              Aim for 3–5 seconds. Keep up to 10. The rest stays in order and plays once.
            </ThemedText>
            <RangeControl
              label="Start"
              value={window.startMs}
              field="start"
              duration={duration}
              range={window}
              onChange={setRange}
            />
            <RangeControl
              label="Length"
              value={hookLength}
              field="length"
              duration={duration}
              range={window}
              onChange={setRange}
            />
            {enabled && (
              <Link label="Show me how to find a hook" onPress={() => setLesson('find')} />
            )}
          </>
        ) : choice !== undefined ? (
          <>
            <ThemedText type="title2" accessibilityRole="header">
              Which moment earns attention?
            </ThemedText>
            <ThemedText type="callout">
              {enabled
                ? guide.prompt
                : 'Choose a beat to preview it or pick a few seconds from it.'}
            </ThemedText>
            {enabled && <Link label="Show me what a hook is" onPress={() => setLesson('hook')} />}
            {segments
              .filter((s) => effMs(s) > 0)
              .map((s) => (
                <Pressable
                  key={s.id}
                  accessibilityRole="button"
                  accessibilityHint="Preview and choose a hook"
                  onPress={() => choose(s.id)}
                  style={({ pressed }) => [
                    styles.choice,
                    {
                      backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement,
                    },
                  ]}>
                  <ProjectThumbnail
                    filename={s.originalFilename}
                    thumbnail={s.thumbnail}
                    editState={s.editState}
                  />
                  <ThemedText type="headline" style={styles.name}>
                    {s.isHook ? '★ ' : ''}
                    {nameOf(s)}
                  </ThemedText>
                  <ThemedText type="callout">{seconds(effMs(s))} s ›</ThemedText>
                </Pressable>
              ))}
          </>
        ) : (
          <>
            <ThemedText type="largeTitle" accessibilityRole="header">
              Where’s your hook?
            </ThemedText>
            <ThemedText type="body">
              You’ve got {seconds(cut.durationMs)} seconds of story here. What will make someone
              want to keep watching?
            </ThemedText>
            <Link label="Show me what a hook is" onPress={() => setLesson('hook')}>
              <ThemedText type="headline">{guide.prompt}</ThemedText>
              <ThemedText type="callout">“{guide.example}”</ThemedText>
            </Link>
          </>
        )}
      </ScrollView>
      {!!(error || invalid) && (
        <ThemedText accessibilityRole="alert">{error || invalid}</ThemedText>
      )}
      {selected ? (
        <PrimaryButton
          label={first ? 'Use this opening' : 'Move hook to the front'}
          disabled={saving || !!invalid}
          busy={saving}
          onPress={() => void save(selected, window)}
        />
      ) : (
        choice === undefined && (
          <>
            <PrimaryButton label="Choose an existing beat" onPress={() => choose(null)} />
            {onRecord && (
              <PrimaryButton
                label="Record a new hook"
                variant="card"
                icon="video.fill"
                onPress={onRecord}
              />
            )}
          </>
        )
      )}
      <PrimaryButton
        variant="card"
        label={canGoBack ? 'Back' : 'Cancel'}
        disabled={saving}
        onPress={back}
      />
    </>
  );
}

function Link({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={children ? 'Play a short lesson' : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.link,
        !!children && styles.advice,
        !!children && {
          backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement,
        },
      ]}>
      {children}
      <ThemedText type="subheadlineEmphasized" style={styles.underlined}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

function RangeControl({
  label,
  value,
  field,
  duration,
  range,
  onChange,
}: {
  label: string;
  value: number;
  field: 'start' | 'length';
  duration: number;
  range: ClipWindow;
  onChange: (v: ClipWindow) => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <ThemedText type="subheadlineEmphasized" style={styles.name}>
        {label} · {seconds(value)} s
      </ThemedText>
      {(field === 'start' && !isHookDuration(duration)
        ? [-5000, -500, 500, 5000]
        : [-500, 500]
      ).map((step) => {
        const next = adjustHookRange(range, duration, field, step);
        const disabled = next.startMs === range.startMs && next.endMs === range.endMs;
        const text = (step > 0 ? '+' : '−') + seconds(Math.abs(step));
        return (
          <Pressable
            key={step}
            accessibilityRole="button"
            accessibilityLabel={`${label} ${text} seconds`}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={() => onChange(next)}
            style={[
              styles.step,
              { backgroundColor: theme.backgroundElement, opacity: disabled ? 0.4 : 1 },
            ]}>
            <ThemedText type="subheadlineEmphasized">{text}</ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flexShrink: 1, flexGrow: 0 },
  content: { gap: Spacing.two, paddingBottom: Spacing.two },
  advice: { padding: Spacing.three, borderRadius: Radius.button, gap: Spacing.one },
  name: { flexGrow: 1, flexShrink: 1 },
  link: { minHeight: 44, justifyContent: 'center' },
  underlined: { textDecorationLine: 'underline' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    justifyContent: 'space-between',
    flexWrap: 'wrap',
  },
  choice: {
    minHeight: 52,
    borderRadius: Radius.row,
    flexDirection: 'row',
    gap: Spacing.two,
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  step: {
    minWidth: 46,
    minHeight: 44,
    borderRadius: Radius.row,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.one,
  },
});
