import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  AI_EDIT_PROMPT_PRESETS,
  DEFAULT_AI_EDIT_PROMPT,
  MAX_AI_EDIT_PROMPT_LENGTH,
  validateAiEditPrompt,
} from '../../../modules/expo-ai-editor/src/prompt';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { useScreenFocused } from '@/core/navigation/focus';
import { useToast } from '@/features/toast/toast-provider';
import { useTheme } from '@/hooks/use-theme';
import { userMessage } from '@/utils/user-message';

import { isAiEditingEnabled } from './enabled';
import { loadAiEditPrompt, saveAiEditPrompt } from './preferences';
import { initialPromptEditorState, presetForPrompt, promptEditorReducer } from './prompt-editor';
import { AiEditSetupError, runAiEdit } from './run-ai-edit';
import { runProjectCut, type ProjectCutOptions } from './run-project-cut';
import { DEFAULT_CUE_AFTER_MS, DEFAULT_CUE_BEFORE_MS, DEFAULT_CUE_WORD } from './project-plan';

const PROJECT_MODES = [
  {
    id: 'narration',
    label: 'Narration only',
    description:
      'Keep the picture wherever a recorded voiceover plays. Use the narration as the audio.',
  },
  {
    id: 'cue',
    label: 'Spoken cue',
    description:
      'Keep a clip around each cue in the saved captions. Review the timing against the picture.',
  },
] as const;

const SPEECH_HIGHLIGHTS = {
  id: 'speech',
  label: 'Speech highlights',
  description:
    'Use an on-device language model to select spoken passages for a cut under two minutes.',
} as const;

function paddingMs(input: string, label: string): number {
  const ms = Number(input);
  if (!/^\d+$/.test(input.trim()) || !Number.isSafeInteger(ms))
    throw new Error(`Enter the time ${label} the cue in whole milliseconds, such as 500.`);
  return ms;
}

type Props = {
  draftId: string;
  onClose: () => void;
  onResult: (draftId: string) => void;
  onOpenModels: () => void;
};

export function AiEditScreen({ draftId, onClose, onResult, onOpenModels }: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const details = useRef<ScrollView>(null);
  const focused = useScreenFocused();
  const { showToast } = useToast();
  const [projectMode, setProjectMode] = useState<ProjectCutOptions['mode']>('narration');
  const [showHighlights, setShowHighlights] = useState(false);
  const mode = showHighlights ? 'speech' : projectMode;
  const [cue, setCue] = useState<string>(DEFAULT_CUE_WORD);
  const [before, setBefore] = useState(String(DEFAULT_CUE_BEFORE_MS));
  const [after, setAfter] = useState(String(DEFAULT_CUE_AFTER_MS));
  const [typing, setTyping] = useState(false);
  const [editor, dispatch] = useReducer(promptEditorReducer, undefined, initialPromptEditorState);
  const [progress, setProgress] = useState('Preparing your cut…');
  const [error, setError] = useState<{ message: string; models: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const enabled = isAiEditingEnabled();
  const preset = presetForPrompt(editor.text);
  const selectedMode = showHighlights
    ? SPEECH_HIGHLIGHTS
    : PROJECT_MODES.find((option) => option.id === projectMode)!;
  const waitingForPrompt = mode === 'speech' && editor.loading;

  const start = useCallback(async () => {
    if (active.current || waitingForPrompt || !isAiEditingEnabled()) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(null);
    setProgress('Preparing your cut…');
    try {
      const updateProgress = (message: string) => {
        if (!controller.signal.aborted && mounted.current) setProgress(message);
      };
      let result;
      if (mode === 'speech') {
        const editingPrompt = validateAiEditPrompt(editor.text);
        await saveAiEditPrompt(editingPrompt);
        if (controller.signal.aborted) throw new Error('AI edit cancelled.');
        result = await runAiEdit(draftId, updateProgress, controller.signal, { editingPrompt });
      } else {
        const options: ProjectCutOptions =
          mode === 'narration'
            ? { mode }
            : {
                mode,
                cue: cue.trim(),
                beforeMs: paddingMs(before, 'before'),
                afterMs: paddingMs(after, 'after'),
              };
        result = await runProjectCut(draftId, updateProgress, controller.signal, options);
      }
      if (!controller.signal.aborted && mounted.current) {
        showToast({
          kind: 'success',
          title: 'Your AI cut is ready',
          message: `${result.clipCount} ${result.clipCount === 1 ? 'clip' : 'clips'} · ${(result.durationMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`,
        });
        onResult(result.draftId);
      }
    } catch (cause) {
      if (!mounted.current) return;
      const message = controller.signal.aborted
        ? 'AI editing stopped. Keep Pulse open and try again.'
        : userMessage(cause, 'Couldn’t create the AI cut. Please try again.', 'AI edit');
      setError({ message, models: cause instanceof AiEditSetupError && cause.openModels });
      AccessibilityInfo.announceForAccessibility(message);
    } finally {
      if (active.current === controller) active.current = null;
      if (mounted.current) setBusy(false);
    }
  }, [after, before, cue, draftId, editor.text, mode, onResult, showToast, waitingForPrompt]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    if (!enabled || !waitingForPrompt) return;
    void loadAiEditPrompt()
      .then((prompt) => {
        if (!cancelled && mounted.current) dispatch({ type: 'loaded', prompt });
      })
      .catch(() => {
        if (!cancelled && mounted.current) {
          dispatch({ type: 'load-failed' });
          setError({
            message: 'Couldn’t load saved instructions. Choose a style or enter instructions.',
            models: false,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, waitingForPrompt]);
  useEffect(() => {
    if (!focused) active.current?.abort();
  }, [focused]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') active.current?.abort();
    });
    return () => subscription.remove();
  }, []);

  const editPrompt = (prompt: string) => {
    if (active.current) return;
    dispatch({ type: 'edit', prompt });
    setError(null);
  };
  const close = () => {
    active.current?.abort();
    Keyboard.dismiss();
    onClose();
  };

  return (
    <KeyboardAvoidingView
      key={fontScale}
      style={[styles.root, { backgroundColor: theme.background, paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        ref={details}
        style={styles.root}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag">
        <View style={styles.titleRow}>
          <Icon name="sparkles" size={30} tintColor={theme.text} />
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
            AI edit
          </Text>
        </View>
        <View style={styles.options}>
          {!enabled ? (
            <Text testID="ai-edit.status" style={[styles.status, { color: theme.text }]}>
              AI editing is available in developer builds.
            </Text>
          ) : busy ? (
            <View style={styles.working}>
              <ActivityIndicator size="large" color={theme.text} />
              <Text
                accessibilityLiveRegion="polite"
                testID="ai-edit.status"
                style={[styles.status, { color: theme.text }]}>
                {progress}
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.section}>
                <Text accessibilityRole="header" style={[styles.label, { color: theme.text }]}>
                  {selectedMode.label}
                </Text>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.detail, { color: theme.textSecondary }]}>
                  {selectedMode.description}
                </Text>
              </View>
              {mode === 'cue' && (
                <View style={styles.section}>
                  <Text style={[styles.label, { color: theme.text }]}>Cue word</Text>
                  <TextInput
                    testID="ai-edit.cue"
                    accessibilityLabel="Cue word"
                    value={cue}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    onFocus={() => setTyping(true)}
                    onBlur={() => setTyping(false)}
                    onChangeText={(text) => {
                      setCue(text);
                      setError(null);
                    }}
                    style={[
                      styles.field,
                      { color: theme.text, backgroundColor: theme.backgroundElement },
                    ]}
                  />
                  <View style={styles.timingFields}>
                    {(['before', 'after'] as const).map((position) => {
                      const earlier = position === 'before';
                      const label = earlier ? 'Before cue (ms)' : 'After cue (ms)';
                      return (
                        <View key={position} style={styles.timingField}>
                          <Text style={[styles.label, { color: theme.text }]}>{label}</Text>
                          <TextInput
                            testID={`ai-edit.${position}`}
                            accessibilityLabel={`${earlier ? 'Time before' : 'Time after'} cue in milliseconds`}
                            keyboardType="number-pad"
                            selectTextOnFocus
                            value={earlier ? before : after}
                            onFocus={() => setTyping(true)}
                            onBlur={() => setTyping(false)}
                            onChangeText={(text) => {
                              (earlier ? setBefore : setAfter)(text);
                              setError(null);
                            }}
                            style={[
                              styles.field,
                              { color: theme.text, backgroundColor: theme.backgroundElement },
                            ]}
                          />
                        </View>
                      );
                    })}
                  </View>
                </View>
              )}
              {mode === 'speech' && (
                <>
                  <View style={styles.section}>
                    <Text accessibilityRole="header" style={[styles.label, { color: theme.text }]}>
                      Editing style
                    </Text>
                    <View style={styles.presets}>
                      {AI_EDIT_PROMPT_PRESETS.map((option) => {
                        const selected = preset?.id === option.id;
                        return (
                          <Pressable
                            key={option.id}
                            onPress={() => editPrompt(option.prompt)}
                            accessibilityRole="button"
                            accessibilityLabel={`${option.label} editing style`}
                            accessibilityState={{ selected }}
                            testID={`ai-edit.preset.${option.id}`}
                            style={[
                              styles.preset,
                              { backgroundColor: selected ? theme.text : theme.backgroundElement },
                            ]}>
                            <Text
                              style={[
                                styles.presetText,
                                { color: selected ? theme.background : theme.text },
                              ]}>
                              {option.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <Text
                      accessibilityLiveRegion="polite"
                      style={[styles.detail, { color: theme.textSecondary }]}>
                      {preset ? `${preset.label} instructions` : 'Custom instructions'}
                    </Text>
                  </View>
                  <View style={styles.section}>
                    <Text accessibilityRole="header" style={[styles.label, { color: theme.text }]}>
                      Editing instructions
                    </Text>
                    <TextInput
                      value={editor.text}
                      onChangeText={editPrompt}
                      multiline
                      onFocus={() => setTyping(true)}
                      onBlur={() => setTyping(false)}
                      textAlignVertical="top"
                      accessibilityLabel="Editing instructions"
                      accessibilityHint={`Describe what to keep in the cut. Maximum ${MAX_AI_EDIT_PROMPT_LENGTH} characters.`}
                      testID="ai-edit.prompt"
                      placeholder="Describe what to keep in the cut…"
                      placeholderTextColor={theme.textSecondary}
                      selectionColor={theme.text}
                      style={[
                        styles.prompt,
                        { color: theme.text, backgroundColor: theme.backgroundElement },
                      ]}
                    />
                    <Text
                      style={[
                        styles.characterCount,
                        {
                          color:
                            editor.text.trim().length > MAX_AI_EDIT_PROMPT_LENGTH
                              ? theme.destructive
                              : theme.textSecondary,
                        },
                      ]}>
                      {editor.text.trim().length.toLocaleString()} /{' '}
                      {MAX_AI_EDIT_PROMPT_LENGTH.toLocaleString()} characters
                    </Text>
                    <Pressable
                      onPress={() => editPrompt(DEFAULT_AI_EDIT_PROMPT)}
                      accessibilityRole="button"
                      accessibilityLabel="Reset editing instructions to default"
                      testID="ai-edit.reset"
                      style={styles.reset}>
                      <Text style={[styles.buttonText, { color: theme.text }]}>
                        Reset to default
                      </Text>
                    </Pressable>
                  </View>
                </>
              )}
              {error && (
                <View style={styles.section}>
                  <Text
                    accessibilityLiveRegion="polite"
                    testID="ai-edit.status"
                    style={[styles.status, { color: theme.text }]}>
                    {error.message}
                  </Text>
                  {error.models && (
                    <Pressable
                      onPress={onOpenModels}
                      accessibilityRole="button"
                      testID="ai-edit.models"
                      style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
                      <Text style={[styles.buttonText, { color: theme.text }]}>On-device AI</Text>
                    </Pressable>
                  )}
                </View>
              )}
              {waitingForPrompt && (
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.detail, { color: theme.textSecondary }]}>
                  Loading saved instructions…
                </Text>
              )}
            </>
          )}
        </View>
      </ScrollView>
      <View
        style={[
          styles.footer,
          { paddingBottom: Math.max(insets.bottom, 8), borderColor: theme.backgroundElement },
        ]}>
        {enabled && !busy && !typing && !showHighlights && (
          <View style={styles.modes}>
            {PROJECT_MODES.map((option) => {
              const selected = option.id === mode;
              return (
                <Pressable
                  key={option.id}
                  testID={`ai-edit.mode.${option.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${option.label} edit mode`}
                  accessibilityHint={
                    selected && mode === 'cue'
                      ? 'Shows the cue word and clip timing fields.'
                      : undefined
                  }
                  accessibilityState={{ selected }}
                  onPress={() => {
                    if (selected && mode === 'cue') details.current?.scrollToEnd();
                    setProjectMode(option.id);
                    setError(null);
                  }}
                  style={[
                    styles.mode,
                    { backgroundColor: selected ? theme.text : theme.backgroundElement },
                  ]}>
                  <Text
                    style={[
                      styles.presetText,
                      styles.modeLabel,
                      { color: selected ? theme.background : theme.text },
                    ]}>
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {enabled && !busy && (
          <PrimaryButton
            label="Create edited copy"
            testID="ai-edit.create"
            onPress={() => void start()}
            disabled={waitingForPrompt}
          />
        )}
        {enabled && !busy && !typing && (
          <Pressable
            accessibilityRole="button"
            testID={showHighlights ? 'ai-edit.project-modes' : 'ai-edit.mode.speech'}
            style={styles.secondary}
            onPress={() => {
              setShowHighlights(!showHighlights);
              setError(null);
            }}>
            <Text style={[styles.buttonText, { color: theme.text }]}>
              {showHighlights ? 'Back to project edits' : 'Speech highlights…'}
            </Text>
          </Pressable>
        )}
        <View style={styles.backRow}>
          <Pressable
            onPress={close}
            accessibilityRole="button"
            testID="ai-edit.close"
            style={styles.close}>
            <Text style={[styles.buttonText, { color: theme.textSecondary }]}>
              {busy ? 'Cancel' : 'Back to editor'}
            </Text>
          </Pressable>
          {typing && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Dismiss keyboard"
              testID="ai-edit.dismiss-keyboard"
              style={styles.close}
              onPress={Keyboard.dismiss}>
              <Text style={[styles.buttonText, { color: theme.text }]}>Done</Text>
            </Pressable>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  close: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  content: { flexGrow: 1, gap: 24, paddingHorizontal: 24, paddingVertical: 16 },
  options: { flexGrow: 1, justifyContent: 'flex-end', gap: 16 },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 8,
  },
  secondary: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  modes: { gap: 4 },
  mode: {
    alignSelf: 'stretch',
    minHeight: 44,
    paddingHorizontal: 3,
    paddingVertical: 6,
    borderRadius: 12,
    justifyContent: 'center',
  },
  modeLabel: { textAlign: 'center' },
  backRow: { flexDirection: 'row', justifyContent: 'center' },
  field: {
    minHeight: 48,
    fontSize: 18,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  timingFields: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  timingField: { flexGrow: 1, flexBasis: 120, gap: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flexShrink: 1, fontSize: 30, fontWeight: '700' },
  detail: { fontSize: 15, lineHeight: 22 },
  section: { gap: 10 },
  label: { flexShrink: 1, fontSize: 16, fontWeight: '600' },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  preset: {
    maxWidth: '100%',
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 22,
  },
  presetText: { flexShrink: 1, fontSize: 15, fontWeight: '600' },
  prompt: {
    minHeight: 220,
    maxHeight: 360,
    padding: 16,
    borderRadius: 16,
    fontSize: 16,
    lineHeight: 23,
  },
  characterCount: { fontSize: 13, textAlign: 'right' },
  reset: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  working: { flexGrow: 1, minHeight: 200, justifyContent: 'center', alignItems: 'center', gap: 20 },
  status: { fontSize: 16, lineHeight: 23 },
  button: {
    minHeight: 52,
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  buttonText: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
});
