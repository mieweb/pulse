import { probe } from '@mieweb/pulse-editor';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  I18nManager,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { serializeCaptionEdit } from '@/db/captions';
import type { BeatTranscriptEdit, ReviewedTranscript, TranscriptCutRequest } from '@/db/drafts';
import type { Segment } from '@/db/schema';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { createQuietPauseAnalyzer } from '@/features/transcription/audio-pause-analysis';
import {
  removeWords,
  replaceWordText,
  type CaptionWord,
} from '@/features/transcription/caption-edits';
import {
  DEFAULT_FILLER_WORDS,
  findFillerCandidates,
  type CleanupCandidate,
} from '@/features/transcription/speech-cleanup';
import { useTheme } from '@/hooks/use-theme';
import { planTranscriptCut } from '@/utils/bulk-transcript-cut';
import { clipRender, type ClipWindow } from '@/utils/segment-window';
import { userMessage } from '@/utils/user-message';
import { CommandButton } from './editor-controls';
import { TranscriptConfirmation } from './transcript-confirmation';
import { TranscriptWordForm } from './transcript-word-form';
import { TranscriptModeSwitch, TranscriptTool } from './transcript-toolbar';
import { transcriptSelectionRanges } from './transcript-selection';
import { useTranscriptDrag } from './use-transcript-drag';
export type TranscriptSource = {
  segment: Segment;
  sourceKey: string;
  uri: string;
  label: string;
  words: readonly CaptionWord[];
  recordedWords?: readonly CaptionWord[];
  hasTranscript: boolean;
  fps: number | null;
  sourceMuted?: boolean;
  transcript?: {
    model: string;
    file: string;
    words: string;
  };
};
type Word = {
  id: string;
  source: TranscriptSource;
  index: number;
  word: CaptionWord;
};
type Candidate = CleanupCandidate & {
  source: TranscriptSource;
  reviewOnly: boolean;
};
const PAUSE_OPTIONS_MS = [400, 700, 1000, 1500, 2000];
const seconds = (ms: number) =>
  ms > 0 && ms < 100
    ? `${Math.round(ms).toLocaleString()} ms`
    : `${(ms / 1000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}s`;
const wordId = (source: TranscriptSource, index: number) => `${source.segment.id}:word:${index}`;
const reviewedTranscript = (source: TranscriptSource): ReviewedTranscript => ({
  clipId: source.segment.id,
  sourceKey: source.sourceKey,
  captionKey: source.segment.captionEdit,
  transcript: source.transcript,
});
/** Each save checks the reviewed source. Caption edits advance the review; a video cut ends it. */
export function TranscriptEditorSheet({
  sources,
  initialClipId,
  onApply,
  onEdit,
  onPreview,
  onStopPreview,
  screenCapture,
  onClose,
}: {
  sources: readonly TranscriptSource[];
  initialClipId: string | null;
  onApply: (requests: TranscriptCutRequest[]) => Promise<void>;
  onEdit: (edits: BeatTranscriptEdit[]) => Promise<void>;
  onPreview: (clipId: string, startMs: number, endMs: number) => void;
  onStopPreview: () => void;
  screenCapture?: ScreenCapturePort;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  const [frozen, setFrozen] = useState(() =>
    sources.map((source) => ({
      ...source,
      recordedWords: source.recordedWords ?? source.words,
    })),
  );
  const currentId = frozen.some((source) => source.segment.id === initialClipId)
    ? initialClipId
    : (frozen[0]?.segment.id ?? null);
  const [scope, setScope] = useState<'beat' | 'pulse'>('beat');
  const [mode, setMode] = useState<'captions' | 'cut' | 'cleanup'>('captions');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [dialog, setDialog] = useState<'edit' | 'delete' | 'cut' | null>(null);
  const [notice, setNotice] = useState('');
  const [rates, setRates] = useState(
    () => new Map(frozen.map((source) => [source.segment.id, source.fps])),
  );
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [selectedWords, setSelectedWords] = useState<ReadonlySet<string>>(new Set());
  const [rangeMode, setRangeMode] = useState(false);
  const [draggedSelection, setDraggedSelection] = useState(false);
  const [rangeAnchor, setRangeAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [fillers, setFillers] = useState(true);
  const [quiet, setQuiet] = useState(true);
  const [pauseMs, setPauseMs] = useState(700);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selectedCandidates, setSelectedCandidates] = useState<ReadonlySet<string>>(new Set());
  const [analysis, setAnalysis] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [analyzed, setAnalyzed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const applyingRef = useRef(false);
  const scoped =
    scope === 'pulse' ? frozen : frozen.filter((source) => source.segment.id === currentId);
  const words: Word[] = scoped.flatMap((source) => {
    const rendered = clipRender(source.segment);
    const shownWords = mode === 'captions' ? source.words : source.recordedWords;
    return shownWords.flatMap((word, index) => {
      const mid = (word.t0 + word.t1) * 5;
      // Splitting a short caption can round both word boundaries to the same centisecond.
      const validTiming = mode === 'captions' ? word.t1 >= word.t0 : word.t1 > word.t0;
      return Number.isFinite(mid) && validTiming && mid >= rendered.inMs && mid < rendered.outMs
        ? [{ id: wordId(source, index), source, index, word }]
        : [];
    });
  });
  const { scrollRef: transcriptScrollRef, ...drag } = useTranscriptDrag({
    words: words.map((entry) => ({ id: entry.id, group: entry.source.segment.id })),
    selected: selectedWords,
    enabled: mode !== 'cleanup' && !dialog && !applying && analysis === null,
    onStart: () => {
      setNotice('');
      setRangeMode(false);
      setRangeAnchor(null);
      setDraggedSelection(true);
      onStopPreview();
      return () => {
        setRangeMode(rangeMode);
        setRangeAnchor(rangeAnchor);
        setDraggedSelection(draggedSelection);
      };
    },
    onChange: (selection, index) => {
      setSelectedWords(selection);
      setCursor(index);
    },
  });
  useEffect(() => {
    if (mode === 'captions') return;
    let live = true;
    void (async () => {
      try {
        for (const source of frozen) {
          if (!live) return;
          if (source.fps && source.fps > 0) continue;
          const fps = (await probe(source.uri)).video?.fps;
          if (!live) return;
          if (!fps || fps <= 0)
            throw new Error(`Couldn’t read the frame rate for ${source.label}.`);
          if (live) setRates((previous) => new Map(previous).set(source.segment.id, fps));
        }
      } catch (failure) {
        if (live)
          setPrepareError(
            userMessage(
              failure,
              'Close and reopen the transcript to try again.',
              'prepare transcript',
            ),
          );
      }
    })();
    return () => {
      live = false;
    };
  }, [frozen, retry, mode]);
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );
  const stopAnalysis = () => {
    abort.current?.abort();
    abort.current = null;
    setAnalysis(null);
  };
  const close = () => {
    if (applyingRef.current) return;
    if (dialog) {
      setDialog(null);
      setError(null);
      return;
    }
    if (toolsOpen) {
      setToolsOpen(false);
      return;
    }
    drag.cancel();
    stopAnalysis();
    onStopPreview();
    onClose();
  };
  const invalidateAnalysis = () => {
    stopAnalysis();
    setCandidates([]);
    setSelectedCandidates(new Set());
    setAnalyzed(false);
    setError(null);
  };
  const clearSelection = () => {
    setRangeMode(false);
    setSelectedWords(new Set());
    setDraggedSelection(false);
    setRangeAnchor(null);
    setNotice('');
  };
  const changeView = (next: typeof mode) => {
    if (next === mode) return;
    invalidateAnalysis();
    onStopPreview();
    clearSelection();
    setMode(next);
    setToolsOpen(false);
    setCursor(0);
  };
  const changeScope = (next: 'beat' | 'pulse') => {
    if (next === scope) return;
    invalidateAnalysis();
    onStopPreview();
    clearSelection();
    setScope(next);
    setCursor(0);
  };
  const toggleWord = (entry: Word) => {
    setNotice('');
    setDraggedSelection(false);
    setCursor(words.findIndex((word) => word.id === entry.id));
    if (rangeMode) {
      const first = words.findIndex((word) => word.id === rangeAnchor);
      if (first < 0) {
        setRangeAnchor(entry.id);
        setSelectedWords(new Set([entry.id]));
        return;
      }
      const last = words.findIndex((word) => word.id === entry.id);
      setSelectedWords(
        new Set(
          words.slice(Math.min(first, last), Math.max(first, last) + 1).map((word) => word.id),
        ),
      );
      setRangeAnchor(null);
    } else
      setSelectedWords((previous) => {
        const next = new Set(previous);
        if (!next.delete(entry.id)) next.add(entry.id);
        return next;
      });
  };
  const toggleCandidate = (id: string) =>
    setSelectedCandidates((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const analyze = async () => {
    invalidateAnalysis();
    onStopPreview();
    const controller = new AbortController();
    abort.current = controller;
    const scan = createQuietPauseAnalyzer(controller.signal);
    const proposed: Candidate[] = [];
    setAnalysis({ done: 0, total: scoped.length });
    try {
      for (let i = 0; i < scoped.length; i++) {
        const source = scoped[i];
        const rendered = clipRender(source.segment);
        if (controller.signal.aborted) return;
        // Muted/no-audio material can be intentional B-roll. Automatic cleanup leaves it alone.
        const media = rendered.muted || source.sourceMuted ? null : await probe(source.uri);
        if (media?.audio) {
          const window = { startMs: rendered.inMs, endMs: rendered.outMs };
          const found = [
            ...(fillers
              ? findFillerCandidates(source.recordedWords, DEFAULT_FILLER_WORDS, window)
              : []),
            ...(quiet
              ? await scan(source.uri, {
                  minPauseMs: pauseMs * rendered.speed,
                  keepMs: 120 * rendered.speed,
                  window,
                })
              : []),
          ];
          for (const candidate of found)
            proposed.push({
              ...candidate,
              source,
              id: `${source.segment.id}:${candidate.id}`,
              reviewOnly: !!candidate.requiresReview,
            });
        }
        if (controller.signal.aborted) return;
        setAnalysis({ done: i + 1, total: scoped.length });
      }
      if (controller.signal.aborted) return;
      setCandidates(proposed);
      setAnalyzed(true);
      setCursor(0);
      setSelectedCandidates(
        new Set(
          proposed.filter((candidate) => !candidate.reviewOnly).map((candidate) => candidate.id),
        ),
      );
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(userMessage(failure, 'Try analyzing again.', 'analyze transcript'));
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setAnalysis(null);
      }
    }
  };
  const selectedRanges =
    mode === 'cut'
      ? transcriptSelectionRanges(
          scoped.map((source) => ({ clipId: source.segment.id, ...clipRender(source.segment) })),
          words.map((entry) => ({
            id: entry.id,
            clipId: entry.source.segment.id,
            index: entry.index,
            startMs: entry.word.t0 * 10,
            endMs: entry.word.t1 * 10,
          })),
          selectedWords,
          rangeMode ? true : draggedSelection ? 'runs' : false,
        )
      : new Map<string, ClipWindow[]>();
  const addRange = (id: string, range: ClipWindow) =>
    selectedRanges.set(id, [...(selectedRanges.get(id) ?? []), range]);
  if (mode === 'cleanup')
    for (const candidate of candidates) {
      if (selectedCandidates.has(candidate.id)) addRange(candidate.source.segment.id, candidate);
    }
  const requests: TranscriptCutRequest[] = [];
  let removedMs = 0;
  let cutCount = 0;
  let missingRate = false;
  for (const source of scoped) {
    const ranges = selectedRanges.get(source.segment.id);
    if (!ranges?.length) continue;
    const fps = rates.get(source.segment.id);
    if (!fps) {
      missingRate = true;
      continue;
    }
    const plan = planTranscriptCut(source.segment, ranges, fps);
    if (!plan) continue;
    requests.push({
      ...reviewedTranscript(source),
      ranges: plan.removed,
      fps,
    });
    removedMs += plan.removedMs;
    cutCount += plan.removed.length;
  }
  const busy = applying || analysis !== null;
  const controlsBusy = busy || drag.dragging;
  const commit = async (action: () => Promise<void>, fallback: string, context: string) => {
    if (busy || drag.isActive() || abort.current || applyingRef.current) return;
    applyingRef.current = true;
    setApplying(true);
    setError(null);
    onStopPreview();
    try {
      await action();
    } catch (failure) {
      setError(userMessage(failure, fallback, context));
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };
  const canCut =
    mode !== 'captions' &&
    requests.length > 0 &&
    !missingRate &&
    !(rangeMode && rangeAnchor !== null && mode === 'cut');
  const count = mode !== 'cleanup' ? words.length : candidates.length;
  const lastIndex = Math.max(0, count - 1);
  if (cursor > lastIndex) setCursor(lastIndex);
  const activeWord = mode !== 'cleanup' ? words[cursor] : null;
  const activeCandidate = mode === 'cleanup' ? candidates[cursor] : null;
  const currentLabel =
    activeWord?.word.text ??
    activeCandidate?.label ??
    (mode !== 'cleanup' ? 'No transcript words' : 'Analyze to find cuts');
  const currentSelected = activeWord
    ? selectedWords.has(activeWord.id)
    : activeCandidate
      ? selectedCandidates.has(activeCandidate.id)
      : false;
  const preview = (source: TranscriptSource, startMs: number, endMs: number) =>
    onPreview(source.segment.id, startMs, endMs);
  const selected = words.filter((entry) => selectedWords.has(entry.id));
  const single = selected.length === 1 ? selected[0] : null;
  const targets = [...new Set(words.map((entry) => entry.source))];
  const subject = targets.length === 1 ? targets[0].label : `these ${targets.length} beats`;
  const openDialog = (next: NonNullable<typeof dialog>) => {
    if (controlsBusy || drag.isActive()) return;
    onStopPreview();
    setError(null);
    setDialog(next);
  };
  const saveCaptions = (edits: BeatTranscriptEdit[], message: string) => {
    if (mode !== 'captions' || !edits.length) return;
    void commit(
      async () => {
        await onEdit(edits);
        const byId = new Map(edits.map((edit) => [edit.clipId, edit.words]));
        setFrozen((previous) =>
          previous.map((source) => {
            const saved = byId.get(source.segment.id);
            if (!saved) return source;
            const captionEdit = serializeCaptionEdit(clipRender(source.segment).file, saved);
            return {
              ...source,
              segment: { ...source.segment, captionEdit },
              words: saved,
              hasTranscript: true,
            };
          }),
        );
        clearSelection();
        setDialog(null);
        setNotice(message);
      },
      'Couldn’t save these captions. Try again.',
      'edit transcript captions',
    );
  };
  const hideSelected = () => {
    const indices = new Map<TranscriptSource, Set<number>>();
    for (const { source, index } of selected) {
      const group = indices.get(source) ?? new Set<number>();
      group.add(index);
      indices.set(source, group);
    }
    saveCaptions(
      [...indices].map(([source, hidden]) => ({
        ...reviewedTranscript(source),
        words: removeWords(source.words, hidden),
      })),
      selected.length === 1
        ? 'Word hidden from captions.'
        : `${selected.length} words hidden from captions.`,
    );
  };
  const selectionIncomplete = rangeMode && rangeAnchor !== null;
  const hint =
    mode === 'captions'
      ? 'Select a word to correct it, or several to hide. Your edits appear in captions, including when burned into video.'
      : mode === 'cut'
        ? 'Select words from the recording to cut their picture and sound. Drag across a passage to include its pauses.'
        : 'Listen to suggested cuts before removing fillers or quiet pauses. Very quiet speech can sound like silence.';
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : undefined}
      allowSwipeDismissal={mode === 'cleanup' && !applying && !toolsOpen && !dialog}
      onRequestClose={close}>
      <GestureHandlerRootView style={styles.flex}>
        <View
          onAccessibilityEscape={close}
          accessibilityElementsHidden={dialog !== null}
          importantForAccessibility={dialog ? 'no-hide-descendants' : 'auto'}
          pointerEvents={dialog ? 'none' : 'auto'}
          style={[
            styles.sheet,
            {
              backgroundColor: theme.groupedBackground,
              paddingTop: Platform.OS === 'android' ? insets.top : 0,
            },
          ]}>
          <ThemedText type="title3" accessibilityRole="header" style={styles.title}>
            Transcript
          </ThemedText>
          <GestureDetector gesture={drag.pan}>
            <View style={styles.flex} collapsable={false} onLayout={drag.viewportLayout}>
              <GestureDetector gesture={drag.native}>
                <Animated.ScrollView
                  ref={transcriptScrollRef}
                  onScroll={drag.onScroll}
                  onContentSizeChange={drag.contentSize}
                  scrollEventThrottle={16}
                  contentInsetAdjustmentBehavior="never"
                  bounces={false}
                  keyboardShouldPersistTaps="handled"
                  testID="transcript.scroll">
                  <View style={styles.content}>
                    <ThemedText type="subheadline" themeColor="textSecondary">
                      {hint}
                    </ThemedText>
                    {mode !== 'cleanup' ? (
                      <>
                        {scoped.map((source) => (
                          <View
                            key={source.segment.id}
                            style={[styles.group, { backgroundColor: theme.card }]}
                            onLayout={(event) => drag.groupLayout(source.segment.id, event)}>
                            <ThemedText type="headline">{source.label}</ThemedText>
                            <View
                              style={styles.words}
                              onLayout={(event) => drag.paragraphLayout(source.segment.id, event)}>
                              {words
                                .filter((entry) => entry.source.segment.id === source.segment.id)
                                .map((entry) => (
                                  <Pressable
                                    key={entry.id}
                                    disabled={busy}
                                    onPress={() => {
                                      if (!drag.consumePress()) toggleWord(entry);
                                    }}
                                    onLayout={(event) => drag.wordLayout(entry.id, event)}
                                    accessibilityRole="checkbox"
                                    accessibilityState={{
                                      checked: selectedWords.has(entry.id),
                                      disabled: busy,
                                    }}
                                    accessibilityLabel={`${source.label}, word ${entry.index + 1}: ${entry.word.text}`}
                                    testID={`transcript.word.${entry.id}`}
                                    style={[
                                      styles.word,
                                      {
                                        backgroundColor: selectedWords.has(entry.id)
                                          ? theme.accent
                                          : theme.backgroundElement,
                                        borderColor:
                                          entry.id === rangeAnchor ? theme.accent : 'transparent',
                                      },
                                    ]}>
                                    <ThemedText
                                      type="subheadline"
                                      style={{
                                        color: selectedWords.has(entry.id)
                                          ? theme.onAccent
                                          : theme.text,
                                      }}>
                                      {entry.word.text}
                                    </ThemedText>
                                  </Pressable>
                                ))}
                            </View>
                            {!words.some(
                              (entry) => entry.source.segment.id === source.segment.id,
                            ) && (
                              <ThemedText type="footnote" themeColor="textSecondary">
                                {source.hasTranscript
                                  ? 'No transcript words in this beat.'
                                  : 'No timed transcript yet. Use Captions in the editor to create one.'}{' '}
                                {mode === 'cut' && 'You can still analyze quiet pauses.'}
                              </ThemedText>
                            )}
                          </View>
                        ))}
                      </>
                    ) : (
                      <>
                        <ThemedText type="footnote" themeColor="textSecondary">
                          Filler words include {DEFAULT_FILLER_WORDS.join(', ')}. Pauses keep 120 ms
                          at either end.
                        </ThemedText>
                        {analysis && (
                          <View style={styles.progress}>
                            <ActivityIndicator />
                            <ThemedText type="subheadline">
                              Analyzing beat {Math.min(analysis.done + 1, analysis.total)} of{' '}
                              {analysis.total}…
                            </ThemedText>
                          </View>
                        )}
                        {candidates.map((candidate) => (
                          <View
                            key={candidate.id}
                            style={[styles.candidate, { backgroundColor: theme.card }]}>
                            <Pressable
                              style={styles.candidateChoice}
                              disabled={busy}
                              onPress={() => toggleCandidate(candidate.id)}
                              accessibilityRole="checkbox"
                              accessibilityState={{
                                checked: selectedCandidates.has(candidate.id),
                                disabled: busy,
                              }}
                              accessibilityLabel={`${candidate.source.label}: ${candidate.label}, ${seconds((candidate.endMs - candidate.startMs) / clipRender(candidate.source.segment).speed)}${candidate.reviewOnly ? ', review quiet beat' : ''}`}>
                              <Icon
                                name={
                                  selectedCandidates.has(candidate.id)
                                    ? 'checkmark.circle.fill'
                                    : 'circle'
                                }
                                size={22}
                                tintColor={
                                  selectedCandidates.has(candidate.id)
                                    ? theme.accent
                                    : theme.textSecondary
                                }
                              />
                              <View style={styles.candidateText}>
                                <ThemedText type="subheadlineEmphasized">
                                  {candidate.label}
                                </ThemedText>
                                <ThemedText type="caption1" themeColor="textSecondary">
                                  {candidate.source.label} ·{' '}
                                  {seconds(
                                    (candidate.endMs - candidate.startMs) /
                                      clipRender(candidate.source.segment).speed,
                                  )}
                                  {candidate.reviewOnly ? ' · Review quiet beat' : ''}
                                </ThemedText>
                              </View>
                            </Pressable>
                            <CommandButton
                              icon="play.fill"
                              label={`Listen to ${candidate.label} in ${candidate.source.label}`}
                              disabled={busy}
                              onPress={() =>
                                preview(candidate.source, candidate.startMs, candidate.endMs)
                              }
                            />
                          </View>
                        ))}
                        {!busy && !candidates.length && (
                          <ThemedText type="footnote" themeColor="textSecondary">
                            {analyzed
                              ? 'No matching fillers or quiet pauses found.'
                              : 'Tap Analyze to find matching words and quiet pauses.'}
                          </ThemedText>
                        )}
                      </>
                    )}
                  </View>
                </Animated.ScrollView>
              </GestureDetector>
            </View>
          </GestureDetector>
          <View
            style={[
              styles.footer,
              { borderColor: theme.border, paddingBottom: Math.max(insets.bottom, 12) },
            ]}>
            {!dialog && error && (
              <ThemedText
                type="footnote"
                style={{ color: theme.warning }}
                accessibilityLiveRegion="polite">
                {error}
              </ThemedText>
            )}
            {mode !== 'captions' && prepareError && (
              <Pressable
                onPress={() => {
                  setPrepareError(null);
                  setRetry((n) => n + 1);
                }}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="Retry reading video frame rates">
                <ThemedText type="footnote" style={{ color: theme.warning }}>
                  {prepareError} Tap to retry.
                </ThemedText>
              </Pressable>
            )}
            {(notice || selected.length > 0 || mode === 'cleanup' || rangeMode) && (
              <ThemedText
                type="footnote"
                style={styles.summary}
                accessibilityLiveRegion="polite"
                testID="transcript.summary">
                {notice ||
                  (selectionIncomplete
                    ? 'Select the last word of the range.'
                    : rangeMode && !selected.length
                      ? 'Select the first word of the range.'
                      : mode === 'captions'
                        ? `${selected.length} ${selected.length === 1 ? 'word' : 'words'} selected`
                        : missingRate
                          ? 'Reading source video…'
                          : `${cutCount} ${cutCount === 1 ? 'cut' : 'cuts'} · ${seconds(removedMs)} shorter`)}
              </ThemedText>
            )}
            {toolsOpen ? (
              <>
                {frozen.length > 1 && (
                  <View style={styles.row}>
                    <TranscriptTool
                      label="This beat"
                      icon="rectangle"
                      selected={scope === 'beat'}
                      disabled={controlsBusy || !currentId}
                      onPress={() => changeScope('beat')}
                    />
                    <TranscriptTool
                      label="Whole Pulse"
                      icon="rectangle.stack"
                      selected={scope === 'pulse'}
                      disabled={controlsBusy}
                      onPress={() => changeScope('pulse')}
                    />
                  </View>
                )}
                {mode !== 'cleanup' && (
                  <View style={styles.row}>
                    <TranscriptTool
                      label="Range"
                      icon="arrow.left.and.right"
                      selected={rangeMode}
                      disabled={controlsBusy || !words.length}
                      onPress={() => {
                        clearSelection();
                        setRangeMode(!rangeMode);
                      }}
                    />
                    <TranscriptTool
                      label="Select all"
                      icon="checkmark.circle.fill"
                      disabled={controlsBusy || !words.length}
                      onPress={() => {
                        clearSelection();
                        setSelectedWords(new Set(words.map((word) => word.id)));
                      }}
                    />
                    <TranscriptTool
                      label="Deselect"
                      icon="xmark.circle.fill"
                      disabled={controlsBusy || !selected.length}
                      onPress={clearSelection}
                    />
                  </View>
                )}
                <View style={styles.row}>
                  <CommandButton
                    icon={I18nManager.isRTL ? 'chevron.right' : 'chevron.left'}
                    label="Previous transcript item"
                    disabled={controlsBusy || cursor <= 0 || count === 0}
                    onPress={() => setCursor((n) => Math.max(0, n - 1))}
                  />
                  <Pressable
                    style={styles.cursor}
                    disabled={controlsBusy || count === 0}
                    accessibilityRole="checkbox"
                    accessibilityState={{
                      checked: currentSelected,
                      disabled: controlsBusy || count === 0,
                    }}
                    accessibilityLabel={`${currentLabel}${rangeAnchor ? ', choose the last word of the range' : ''}`}
                    onPress={() => {
                      if (activeWord) toggleWord(activeWord);
                      else if (activeCandidate) toggleCandidate(activeCandidate.id);
                    }}>
                    <ThemedText type="footnote" numberOfLines={2} style={styles.summary}>
                      {count > 0 ? `${cursor + 1} of ${count}: ` : ''}
                      {currentLabel}
                      {currentSelected ? ' ✓' : ''}
                    </ThemedText>
                  </Pressable>
                  <CommandButton
                    icon="play.fill"
                    label="Listen to current transcript item"
                    disabled={controlsBusy || count === 0}
                    onPress={() => {
                      if (activeWord)
                        preview(
                          activeWord.source,
                          activeWord.word.t0 * 10,
                          activeWord.word.t1 * 10,
                        );
                      else if (activeCandidate)
                        preview(
                          activeCandidate.source,
                          activeCandidate.startMs,
                          activeCandidate.endMs,
                        );
                    }}
                  />
                  <CommandButton
                    icon={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
                    label="Next transcript item"
                    disabled={controlsBusy || cursor >= count - 1 || count === 0}
                    onPress={() => setCursor((n) => Math.min(count - 1, n + 1))}
                  />
                </View>
                <PrimaryButton
                  label="Back to transcript"
                  icon="checkmark"
                  variant="card"
                  disabled={applying}
                  onPress={close}
                />
              </>
            ) : (
              <>
                <TranscriptModeSwitch
                  mode={mode === 'captions' ? 'captions' : 'cut'}
                  onChange={changeView}
                  disabled={controlsBusy}
                />
                {mode === 'captions' ? (
                  <View style={styles.row}>
                    <TranscriptTool
                      label="Edit word"
                      icon="pencil"
                      disabled={controlsBusy || !single || selectionIncomplete}
                      onPress={() => openDialog('edit')}
                    />
                    <TranscriptTool
                      label="Hide words"
                      icon="eye.slash"
                      disabled={controlsBusy || !selected.length || selectionIncomplete}
                      accessibilityHint="Removes the selected words from captions and preserves the recording"
                      onPress={hideSelected}
                    />
                    <TranscriptTool
                      label="Delete transcript"
                      icon="trash"
                      disabled={controlsBusy || !words.length}
                      onPress={() => openDialog('delete')}
                    />
                  </View>
                ) : (
                  <>
                    {mode === 'cleanup' && (
                      <View style={styles.row}>
                        <TranscriptTool
                          label="Fillers"
                          icon="text.bubble"
                          selected={fillers}
                          disabled={busy}
                          onPress={() => {
                            invalidateAnalysis();
                            setFillers(!fillers);
                          }}
                        />
                        <TranscriptTool
                          label="Pauses"
                          icon="waveform"
                          selected={quiet}
                          disabled={busy}
                          onPress={() => {
                            invalidateAnalysis();
                            setQuiet(!quiet);
                          }}
                        />
                        <TranscriptTool
                          label={seconds(pauseMs)}
                          accessibilityLabel={`Minimum pause length: ${seconds(pauseMs)}`}
                          icon="arrow.left.and.right"
                          disabled={busy || !quiet}
                          onPress={() => {
                            invalidateAnalysis();
                            setPauseMs(
                              PAUSE_OPTIONS_MS[
                                (PAUSE_OPTIONS_MS.indexOf(pauseMs) + 1) % PAUSE_OPTIONS_MS.length
                              ],
                            );
                          }}
                        />
                      </View>
                    )}
                    <View style={styles.row}>
                      <TranscriptTool
                        label={mode === 'cleanup' ? 'Pick words' : 'Clean up'}
                        icon={mode === 'cleanup' ? 'text.alignleft' : 'wand.and.stars'}
                        disabled={controlsBusy}
                        onPress={() => changeView(mode === 'cleanup' ? 'cut' : 'cleanup')}
                      />
                      {mode === 'cleanup' && (
                        <TranscriptTool
                          label="Analyze"
                          icon="waveform"
                          disabled={busy || (!fillers && !quiet)}
                          onPress={() => void analyze()}
                        />
                      )}
                      <TranscriptTool
                        label="Review cuts"
                        icon="scissors"
                        disabled={controlsBusy || !canCut}
                        onPress={() => openDialog('cut')}
                      />
                    </View>
                  </>
                )}
                <View style={styles.row}>
                  <PrimaryButton
                    label="Tools"
                    accessibilityLabel="Selection tools"
                    icon="slider.horizontal.3"
                    variant="card"
                    disabled={controlsBusy}
                    onPress={() => {
                      onStopPreview();
                      setToolsOpen(true);
                    }}
                    style={styles.flex}
                  />
                  <PrimaryButton
                    label="Done"
                    icon="checkmark"
                    disabled={applying}
                    onPress={close}
                    style={styles.flex}
                  />
                </View>
              </>
            )}
          </View>
        </View>
        {!dialog && stopBar}
        {dialog && (
          <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
            {dialog === 'edit' && single && (
              <TranscriptWordForm
                screenCapture={screenCapture}
                word={single.word.text}
                busy={applying}
                error={error}
                onCancel={close}
                onSave={(text) =>
                  saveCaptions(
                    [
                      {
                        ...reviewedTranscript(single.source),
                        words: replaceWordText(single.source.words, single.index, text),
                      },
                    ],
                    'Caption updated.',
                  )
                }
              />
            )}
            {dialog === 'delete' && (
              <TranscriptConfirmation
                screenCapture={screenCapture}
                title="Delete transcript?"
                message={`This removes all caption words for ${subject}. Your audio and video stay in the Pulse. Undo restores the words.`}
                confirmLabel="Delete transcript"
                icon="trash"
                busy={applying}
                error={error}
                onCancel={close}
                onConfirm={() =>
                  saveCaptions(
                    targets.map((source) => ({ ...reviewedTranscript(source), words: [] })),
                    'Transcript deleted.',
                  )
                }
              />
            )}
            {dialog === 'cut' && (
              <TranscriptConfirmation
                screenCapture={screenCapture}
                title="Cut video?"
                message={`${cutCount === 1 ? 'This cut removes' : `These ${cutCount} cuts remove`} ${seconds(removedMs)} of picture and sound. Undo restores the footage and captions.`}
                confirmLabel="Cut video"
                icon="scissors"
                busy={applying}
                error={error}
                onCancel={close}
                onConfirm={() => {
                  if (canCut)
                    void commit(
                      async () => {
                        await onApply(requests);
                        onClose();
                      },
                      'Reopen the transcript and review the cuts again.',
                      'apply transcript cuts',
                    );
                }}
              />
            )}
          </View>
        )}
      </GestureHandlerRootView>
    </Modal>
  );
}
const styles = StyleSheet.create({
  sheet: { flex: 1 },
  title: { paddingHorizontal: 16, paddingVertical: 12 },
  content: { paddingHorizontal: 16, paddingBottom: 20, gap: 12 },
  group: { gap: 10, borderRadius: 14, padding: 12 },
  words: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  word: {
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 2,
    justifyContent: 'center',
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  flex: { flex: 1 },
  summary: { textAlign: 'center' },
  cursor: { flex: 1, minHeight: 44, justifyContent: 'center' },
  candidate: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 8 },
  candidateChoice: {
    flex: 1,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
  },
  candidateText: { flex: 1 },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
