import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  I18nManager,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ProjectThumbnail } from '@/components/project-thumbnail';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxTextScale, Opacity, Radius, Spacing, SystemColors } from '@/constants/theme';
import { useScreenFocused } from '@/core/navigation/focus';
import { MAX_HOOK_MS, TUTOR_FORMAT_IDS, TUTOR_FORMATS, type TutorFormat } from '@/core/tutor';
import { draftDisplayName, draftListQuery } from '@/db/drafts';
import {
  createSummary,
  latestSummaryQuery,
  latestStandUpQuery,
  standUpHooks,
  selectSummaryBeats,
  summaryBeatsQuery,
  type SummarySelection,
} from '@/db/summaries';
import { usePlaceLabels } from '@/features/upload/pairing/use-destinations';
import { useNow } from '@/hooks/use-now';
import { useTheme, useThemeMode } from '@/hooks/use-theme';
import { DRAFT_NAME_MAX_LENGTH, dropSplitSurrogate } from '@/utils/draft-name';
import { formatCount, formatDuration } from '@/utils/format';
import { formatDateTime } from '@/utils/relative-date';
import { userMessage } from '@/utils/user-message';

import { HookChoices } from './hook-choices';
import { SummaryDateRange } from './summary-date-range';
import { formatSummaryDate, summaryDateRange, todayDate } from './summary-dates';

type Props = {
  onClose: () => void;
  onBlankProject: (format: TutorFormat) => void;
  onDesktopRemote?: () => void;
  onCollaborate?: () => void;
  onBrowseDevices?: () => void;
  onCreated: (draftId: string) => void;
  onOpenSummary: (draftId: string) => void;
};

const MODES = [
  { mode: 'range', label: 'Date range' },
  { mode: 'projects', label: 'Choose projects' },
  { mode: 'since-last', label: 'Since last summary' },
] as const;

/** Standalone project kickoff. Summary copies are ordinary editable projects in the recorder. */
export function NewProjectScreen({
  onClose,
  onBlankProject,
  onDesktopRemote,
  onCollaborate,
  onBrowseDevices,
  onCreated,
  onOpenSummary,
}: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const focused = useScreenFocused();
  const [collection, setCollection] = useState<'summary' | 'stand-up'>('summary');
  const [summaryOpen, setSummaryOpen] = useState(false);
  const standUp = collection === 'stand-up';
  const kind = standUp ? 'Stand-up' : 'Summary';
  const noun = standUp ? 'stand-up' : 'summary';
  const now = useNow(60_000);
  const {
    data: allBeats,
    error: beatsError,
    updatedAt: beatsUpdatedAt,
  } = useLiveQuery(summaryBeatsQuery);
  const summariesQuery = useLiveQuery(latestSummaryQuery);
  const standUpsQuery = useLiveQuery(latestStandUpQuery);
  const {
    data: summaries,
    error: summaryError,
    updatedAt: summaryUpdatedAt,
  } = standUp ? standUpsQuery : summariesQuery;
  const latest = summaries[0] ?? null;
  const beats = standUp ? standUpHooks(allBeats) : allBeats;
  // Use Home's cover query so a filtered range still shows the project's familiar cover.
  const { data: draftRows } = useLiveQuery(draftListQuery);
  const covers = new Map(draftRows.map((draft) => [draft.id, draft]));
  const placeLabel = usePlaceLabels();
  // In a date window include all hooks by default, then let the author refine and order them.
  const [hookOrder, setHookOrder] = useState<string[] | null>(null);
  const [chosenMode, setChosenMode] = useState<SummarySelection['mode'] | null>(null);
  const mode = chosenMode ?? (latest ? 'since-last' : 'range');
  const [startDate, setStartDate] = useState(() => todayDate(Date.now()));
  const [endDate, setEndDate] = useState(() => todayDate(Date.now()));
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const loaded = !!beatsUpdatedAt && !!summaryUpdatedAt;
  const queryFailed = !!beatsError || !!summaryError;
  const range = summaryDateRange(startDate, endDate);
  const selection: SummarySelection | null =
    mode === 'projects'
      ? { mode, projectIds: standUp ? beats.map((beat) => beat.projectId) : [...selectedIds] }
      : mode === 'since-last'
        ? latest
          ? { mode }
          : null
        : range
          ? { mode, ...range }
          : null;
  const candidates = selection
    ? selectSummaryBeats(beats, selection, {
        // The snapshot includes additions in the query's own millisecond. Creation freezes
        // its separate half-open collection window when the person taps Create.
        cutoffAt: Math.max(now, (beatsUpdatedAt?.getTime() ?? now) + 1),
        lastSummaryCutoffAt: latest?.summaryCutoffAt ?? null,
      })
    : [];
  const available = new Map(candidates.map((beat) => [beat.segmentId, beat]));
  const matches =
    standUp && (hookOrder || mode === 'projects')
      ? (hookOrder ?? []).flatMap((id) => available.get(id) ?? [])
      : candidates;
  const projects = new Map<string, { id: string; name: string; count: number }>();
  for (const beat of mode === 'projects' ? beats : candidates) {
    const existing = projects.get(beat.projectId);
    if (existing) existing.count++;
    else
      projects.set(beat.projectId, {
        id: beat.projectId,
        name: draftDisplayName(beat.projectName, placeLabel(beat.contextServer, beat.contextRef)),
        count: 1,
      });
  }
  const allSelected = projects.size > 0 && [...projects.keys()].every((id) => selectedIds.has(id));
  const matchingProjectCount = new Set(matches.map((beat) => beat.projectId)).size;
  const defaultName = `${kind} · ${formatSummaryDate(todayDate(now))}`;
  const canCreate = loaded && !queryFailed && matches.length > 0 && !!selection;

  // Preserve the summary draft when returning to the chooser. Never leave mid-copy.
  useEffect(() => {
    if (!focused || !summaryOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) setSummaryOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [focused, summaryOpen, busy]);

  const toggleProject = (id: string) => {
    setError(null);
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const create = async () => {
    if (!selection || !canCreate || creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await createSummary({
        name: dropSplitSurrogate(name.trim()) || defaultName,
        selection,
        standUpHookIds: standUp ? matches.map((beat) => beat.segmentId) : undefined,
      });
      onCreated(result.draftId);
    } catch (cause) {
      setError(userMessage(cause, `Your ${noun} wasn’t created. Try again.`, 'summary'));
    } finally {
      creating.current = false;
      setBusy(false);
    }
  };

  return (
    <View
      style={styles.fill}
      accessibilityViewIsModal
      onAccessibilityEscape={() => {
        if (busy) return;
        if (summaryOpen) setSummaryOpen(false);
        else onClose();
      }}>
      {!summaryOpen ? (
        <ProjectChooser
          onClose={onClose}
          onBlankProject={onBlankProject}
          onDesktopRemote={onDesktopRemote}
          onCollaborate={onCollaborate}
          onBrowseDevices={onBrowseDevices}
          onSummary={(next) => {
            if (next !== collection) {
              setCollection(next);
              setChosenMode(null);
              setHookOrder(null);
              setName('');
            }
            setSummaryOpen(true);
            setError(null);
          }}
        />
      ) : (
        <ThemedView type="groupedBackground" style={styles.fill}>
          <KeyboardAvoidingView style={styles.fill} behavior="padding">
            <View style={[styles.header, { paddingTop: insets.top + Spacing.two }]}>
              <ThemedText type="headline" accessibilityRole="header">
                {kind}
              </ThemedText>
              <Pressable
                onPress={onClose}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="Close new project"
                accessibilityState={{ disabled: busy }}
                style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
                <Icon name="xmark" size={22} tintColor={theme.text} />
              </Pressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
              <View style={styles.section}>
                <ThemedText type="headline" accessibilityRole="header">
                  {kind} name
                </ThemedText>
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={defaultName}
                  placeholderTextColor={theme.textSecondary}
                  accessibilityLabel={`${kind} name`}
                  maxLength={DRAFT_NAME_MAX_LENGTH}
                  maxFontSizeMultiplier={MaxTextScale}
                  editable={!busy}
                  returnKeyType="done"
                  style={[styles.input, { color: theme.text, backgroundColor: theme.card }]}
                />
              </View>

              <View style={[styles.reminder, { backgroundColor: theme.card }]}>
                <Icon name="rectangle.stack" size={20} tintColor={theme.accent} scalesWithText />
                <View style={styles.reminderText}>
                  <ThemedText type="subheadlineEmphasized">
                    {latest ? `Your last ${noun}` : `Your first ${noun}`}
                  </ThemedText>
                  <ThemedText type="footnote" themeColor="textSecondary">
                    {latest
                      ? `${latest.name || `Untitled ${noun}`}\nCollected through ${formatDateTime(latest.summaryCutoffAt!)}`
                      : `Choose a date range or projects. Next time, pick up from this ${noun}.`}
                  </ThemedText>
                  {latest && (
                    <Pressable
                      onPress={() => onOpenSummary(latest.id)}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`View last ${noun}`}
                      accessibilityState={{ disabled: busy }}
                      style={({ pressed }) => [styles.inlineAction, pressed && styles.pressed]}>
                      <ThemedText type="subheadlineEmphasized" themeColor="accent">
                        View last {noun}
                      </ThemedText>
                      <Icon name="arrow.right" size={14} tintColor={theme.accent} />
                    </Pressable>
                  )}
                </View>
              </View>

              <View style={styles.section}>
                <ThemedText type="headline" accessibilityRole="header">
                  {standUp ? 'Collect hooks' : 'Collect beats'}
                </ThemedText>
                <View style={styles.modes}>
                  {MODES.map((option) => {
                    const label =
                      option.mode === 'since-last' ? `Since last ${noun}` : option.label;
                    const disabled = busy || (option.mode === 'since-last' && !latest);
                    return (
                      <Pressable
                        key={option.mode}
                        onPress={() => {
                          setChosenMode(option.mode);
                          if (option.mode !== mode) setHookOrder(null);
                          setError(null);
                        }}
                        disabled={disabled}
                        accessibilityRole="radio"
                        accessibilityLabel={label}
                        accessibilityState={{ selected: mode === option.mode, disabled }}
                        style={({ pressed }) => [
                          styles.mode,
                          {
                            backgroundColor:
                              mode === option.mode
                                ? theme.accent
                                : pressed
                                  ? theme.backgroundSelected
                                  : theme.card,
                            opacity: disabled ? Opacity.disabled : 1,
                          },
                        ]}>
                        <ThemedText
                          type="subheadlineEmphasized"
                          style={{ color: mode === option.mode ? theme.onAccent : theme.text }}>
                          {label}
                        </ThemedText>
                      </Pressable>
                    );
                  })}
                </View>
                {mode === 'range' && (
                  <SummaryDateRange
                    startDate={startDate}
                    endDate={endDate}
                    disabled={busy}
                    onChange={(start, end) => {
                      setStartDate(start);
                      setEndDate(end);
                      setHookOrder(null);
                      setError(null);
                    }}
                  />
                )}
                <ThemedText type="footnote" themeColor="textSecondary">
                  {standUp
                    ? TUTOR_FORMATS['stand-up'].prompt
                    : mode === 'projects'
                      ? 'Include all beats from the projects you check below.'
                      : mode === 'since-last'
                        ? 'New beats added to any project since your last summary.'
                        : 'Include beats added during these dates, even in older projects.'}
                </ThemedText>
                {mode === 'range' && !range && (
                  <ThemedText type="footnote" themeColor="accent" accessibilityRole="alert">
                    Choose an end date on or after the start date.
                  </ThemedText>
                )}
              </View>

              <View style={styles.section}>
                <View style={styles.sectionHeading}>
                  <ThemedText type="headline" accessibilityRole="header">
                    {standUp
                      ? 'Choose hooks'
                      : mode === 'projects'
                        ? 'Choose projects'
                        : 'Included projects'}
                  </ThemedText>
                  {!standUp && mode === 'projects' && projects.size > 0 && (
                    <Pressable
                      disabled={busy}
                      onPress={() =>
                        setSelectedIds(allSelected ? new Set() : new Set(projects.keys()))
                      }
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busy }}
                      style={({ pressed }) => [styles.inlineAction, pressed && styles.pressed]}>
                      <ThemedText type="subheadlineEmphasized" themeColor="accent">
                        {allSelected ? 'Deselect all' : 'Select all'}
                      </ThemedText>
                    </Pressable>
                  )}
                </View>
                {queryFailed ? (
                  <ThemedText themeColor="accent" accessibilityRole="alert">
                    Couldn’t load your projects. Close this screen and try again.
                  </ThemedText>
                ) : !loaded ? (
                  <ThemedText themeColor="textSecondary">Loading projects…</ThemedText>
                ) : projects.size === 0 ? (
                  <ThemedText themeColor="textSecondary">
                    {standUp
                      ? `No hooks here yet. Try other dates or mark a hook in the editor. A single beat up to ${MAX_HOOK_MS / 1000} seconds counts too.`
                      : beats.length === 0
                        ? 'No source beats yet. Start a blank project and record a few beats first.'
                        : mode === 'since-last'
                          ? 'You’re all caught up. Add more beats or choose a different collection option.'
                          : 'No beats in this date range. Try other dates or choose projects.'}
                  </ThemedText>
                ) : standUp ? (
                  <HookChoices
                    hooks={mode === 'projects' ? beats : candidates}
                    names={projects}
                    covers={covers}
                    selected={matches.map((beat) => beat.segmentId)}
                    busy={busy}
                    onChange={(ids) => {
                      setError(null);
                      setHookOrder(ids);
                    }}
                  />
                ) : (
                  <View style={[styles.projectList, { backgroundColor: theme.card }]}>
                    {[...projects.values()].map((project, index) => {
                      const cover = covers.get(project.id);
                      const row = (
                        <>
                          <ProjectThumbnail
                            filename={cover?.firstSegmentFilename}
                            thumbnail={cover?.firstSegmentThumbnail}
                            editState={cover?.firstSegmentEditState}
                          />
                          <View style={styles.projectText}>
                            <ThemedText type="subheadlineEmphasized">{project.name}</ThemedText>
                            <ThemedText type="footnote" themeColor="textSecondary">
                              {formatCount(project.count, 'beat', 'beats')}
                            </ThemedText>
                          </View>
                          {mode === 'projects' && (
                            <Icon
                              name={
                                selectedIds.has(project.id) ? 'checkmark.circle.fill' : 'circle'
                              }
                              size={23}
                              tintColor={
                                selectedIds.has(project.id) ? theme.accent : theme.textSecondary
                              }
                            />
                          )}
                        </>
                      );
                      const rowStyle = [
                        styles.projectRow,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: theme.border,
                        },
                      ];
                      return mode === 'projects' ? (
                        <Pressable
                          key={project.id}
                          disabled={busy}
                          onPress={() => toggleProject(project.id)}
                          accessibilityRole="checkbox"
                          accessibilityLabel={`${project.name}, ${formatCount(project.count, 'beat', 'beats')}`}
                          accessibilityState={{
                            checked: selectedIds.has(project.id),
                            disabled: busy,
                          }}
                          style={({ pressed }) => [
                            rowStyle,
                            pressed && { backgroundColor: theme.backgroundSelected },
                          ]}>
                          {row}
                        </Pressable>
                      ) : (
                        <View key={project.id} style={rowStyle}>
                          {row}
                        </View>
                      );
                    })}
                  </View>
                )}
                <ThemedText type="footnote" themeColor="textSecondary">
                  {standUp
                    ? 'Each hook plays on its own and links back to the original Pulse on this device.'
                    : 'Beats are copied into an editable summary. Your source projects stay as they are.'}
                </ThemedText>
              </View>
            </ScrollView>

            <View
              style={[
                styles.footer,
                {
                  paddingBottom: Math.max(insets.bottom, Spacing.three),
                  borderTopColor: theme.border,
                },
              ]}>
              <ThemedText type="subheadlineEmphasized" accessibilityLiveRegion="polite">
                {standUp
                  ? formatCount(matches.length, 'hook', 'hooks')
                  : `${formatCount(matches.length, 'beat', 'beats')} from ${formatCount(matchingProjectCount, 'project', 'projects')}`}
                {matches.length > 0
                  ? ` · ${formatDuration(matches.reduce((sum, beat) => sum + beat.durationMs, 0))}`
                  : ''}
              </ThemedText>
              {error && (
                <ThemedText type="footnote" themeColor="accent" accessibilityRole="alert">
                  {error}
                </ThemedText>
              )}
              {standUp && loaded && !queryFailed && projects.size === 0 && !busy ? (
                <PrimaryButton
                  label="Record a stand-up instead"
                  icon="camera.fill"
                  onPress={() => onBlankProject('stand-up')}
                />
              ) : (
                <PrimaryButton
                  label={busy ? 'Collecting beats…' : `Create ${noun}`}
                  icon="rectangle.stack"
                  onPress={() => void create()}
                  busy={busy}
                  disabled={busy || !canCreate}
                  testID="new-project.create"
                />
              )}
              <PrimaryButton
                label="Back"
                variant="card"
                disabled={busy}
                onPress={() => setSummaryOpen(false)}
              />
            </View>
          </KeyboardAvoidingView>
        </ThemedView>
      )}
    </View>
  );
}

function ProjectChooser({
  onClose,
  onBlankProject,
  onDesktopRemote,
  onCollaborate,
  onBrowseDevices,
  onSummary,
}: Pick<
  Props,
  'onClose' | 'onBlankProject' | 'onDesktopRemote' | 'onCollaborate' | 'onBrowseDevices'
> & {
  onSummary: (kind: 'summary' | 'stand-up') => void;
}) {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const mode = useThemeMode();
  const [tutors, setTutors] = useState(false);
  const options = [
    {
      id: 'blank',
      title: 'Blank project',
      detail: 'Record a video or take a photo',
      icon: 'camera.fill',
      color: theme.accent,
      onPress: () => onBlankProject('general'),
    },
    {
      id: 'summary',
      title: 'Summary',
      detail: 'Combine beats from your projects',
      icon: 'rectangle.stack',
      color: SystemColors.indigo[mode],
      onPress: () => onSummary('summary'),
    },
    {
      id: 'desktop',
      title: 'Desktop remote',
      detail: 'Record your Mac’s screen',
      icon: 'desktopcomputer',
      color: SystemColors.blue[mode],
      onPress: onDesktopRemote,
    },
    {
      id: 'collaborate',
      title: 'Collaborate',
      detail: 'Find nearby offers or paste an invitation',
      icon: 'person.2',
      color: SystemColors.teal[mode],
      onPress: onCollaborate,
    },
    {
      id: 'browseDevices',
      title: 'Browse devices',
      detail: 'Edit a Pulse from another device',
      icon: 'folder',
      color: SystemColors.purple[mode],
      onPress: onBrowseDevices,
    },
  ] as const;
  const tutorIcons = {
    general: ['camera.fill', theme.accent],
    'pull-request': ['arrow.triangle.merge', SystemColors.purple[mode]],
    feature: ['sparkles', SystemColors.indigo[mode]],
    'how-to': ['video.fill', SystemColors.blue[mode]],
    'stand-up': ['rectangle.stack', SystemColors.teal[mode]],
  } as const;
  const choices = tutors
    ? TUTOR_FORMAT_IDS.map((format) => ({
        id: format,
        title: TUTOR_FORMATS[format].title,
        detail: TUTOR_FORMATS[format].prompt,
        icon: tutorIcons[format][0],
        color: tutorIcons[format][1],
        onPress: () => (format === 'stand-up' ? onSummary('stand-up') : onBlankProject(format)),
      }))
    : options;
  const compact = choices.filter(({ onPress }) => onPress).length >= 5;
  useEffect(() => {
    if (!tutors) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setTutors(false);
      return true;
    });
    return () => sub.remove();
  }, [tutors]);
  return (
    <View style={[styles.backdrop, { paddingTop: insets.top }]}>
      <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={onClose} />
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: SystemColors.gray6[mode],
            paddingBottom: Math.max(insets.bottom, Spacing.three),
            paddingHorizontal: Math.max(insets.left, insets.right, Spacing.three),
          },
        ]}>
        <ScrollView
          key={tutors ? 'tutors' : 'projects'}
          style={styles.chooserScroll}
          contentContainerStyle={styles.chooserContent}>
          <ThemedText type="subtitle" accessibilityRole="header">
            {tutors ? 'What are you making?' : 'New project'}
          </ThemedText>
          <View style={[styles.choices, { backgroundColor: theme.card }]}>
            {choices.map(
              ({ id, title, detail, icon, color, onPress }, index) =>
                onPress && (
                  <Pressable
                    key={id}
                    onPress={onPress}
                    accessibilityRole="button"
                    accessibilityLabel={title}
                    accessibilityHint={detail}
                    testID={`new-project.${id}`}
                    style={({ pressed }) => [
                      styles.choice,
                      pressed && { backgroundColor: theme.backgroundSelected },
                    ]}>
                    <View style={[styles.choiceIcon, { backgroundColor: color }]}>
                      <Icon name={icon} size={22} weight="medium" tintColor={theme.onAccent} />
                    </View>
                    <View
                      style={[
                        styles.choiceBody,
                        compact && styles.compactChoice,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: theme.border,
                        },
                      ]}>
                      <View style={styles.choiceText}>
                        <ThemedText type="headline">{title}</ThemedText>
                        <ThemedText type="footnote" themeColor="textSecondary">
                          {detail}
                        </ThemedText>
                      </View>
                      <Icon
                        name={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
                        size={15}
                        weight="semibold"
                        tintColor={theme.textSecondary}
                      />
                    </View>
                  </Pressable>
                ),
            )}
          </View>
        </ScrollView>
        {!tutors && (
          <PrimaryButton
            label="Choose a tutor"
            icon="text.bubble"
            variant="card"
            onPress={() => setTutors(true)}
          />
        )}
        <PrimaryButton
          label={tutors ? 'Back' : 'Cancel'}
          variant="card"
          onPress={tutors ? () => setTutors(false) : onClose}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: {
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.two,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  content: { padding: Spacing.three, paddingBottom: Spacing.four, gap: Spacing.four },
  section: { gap: Spacing.two },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.48)',
  },
  sheet: {
    flexShrink: 1,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: Spacing.four,
    gap: Spacing.three,
  },
  chooserScroll: { flexGrow: 0 },
  chooserContent: { gap: Spacing.three },
  choices: { borderRadius: Radius.card, overflow: 'hidden' },
  choice: { flexDirection: 'row', alignItems: 'center', paddingStart: Spacing.three, gap: 12 },
  choiceIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingEnd: Spacing.three,
    paddingVertical: Spacing.three,
  },
  compactChoice: { minHeight: 52, paddingVertical: Spacing.two },
  choiceText: { flex: 1, gap: Spacing.half },
  input: {
    fontSize: 17,
    minHeight: 52,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    borderRadius: Radius.row,
  },
  reminder: {
    flexDirection: 'row',
    padding: Spacing.three,
    gap: Spacing.two,
    borderRadius: Radius.card,
  },
  reminderText: { flex: 1, gap: Spacing.one },
  inlineAction: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  mode: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: Radius.row,
    minHeight: 44,
    justifyContent: 'center',
  },
  sectionHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  projectList: { borderRadius: Radius.card, overflow: 'hidden' },
  projectRow: {
    padding: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  projectText: { flex: 1, gap: Spacing.one },
  footer: { padding: Spacing.three, gap: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  pressed: { opacity: Opacity.pressedGlyph },
});
